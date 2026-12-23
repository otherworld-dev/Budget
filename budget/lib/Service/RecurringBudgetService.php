<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Bill as BillEntity;
use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\RecurringIncome;

/**
 * Computes the predictable monthly amount each category is committed to through
 * active recurring bills and recurring income (#269).
 *
 * The budget view uses these figures as an automatic fallback: a (sub-)category
 * with no manually-set budget shows its committed recurring total as the limit,
 * so the "fixed" part of a budget is derived from the recurring items while the
 * "variable" part can still be typed in manually (which always wins).
 *
 * Amounts are normalized to a monthly figure regardless of the item's
 * frequency; the frontend converts that to the category's budget period.
 *
 * A bill only budgets what the same budget will count as spent once it is
 * paid: its payments must land in an account the user's spending is
 * measured over, and a transfer must take the money out of that scope.
 * Otherwise the category stays fully "remaining" every month, however
 * faithfully the bill is paid.
 *
 * The user can switch the fallback off (#479), and then a category has a
 * budget only when they set one. Every surface gets its figures from
 * getMonthlyBudgetsByCategory(), so that is the one place the switch is read.
 *
 * Bills on top (#507) is the other way to count them: the amount typed in is
 * for the variable costs and the bills are added to it, so a category's
 * limit is the two together, in past months too. It takes the place of the
 * fallback, whose switch then has no effect. withBills() is how the two
 * amounts combine, for every surface.
 */
class RecurringBudgetService {
	/** 'false' turns the fallback off; anything else, or nothing, leaves it on */
	public const ENABLED_SETTING = 'budget_from_bills';

	/** 'true' adds the bills to the amount typed in (#507) */
	public const ON_TOP_SETTING = 'budget_bills_on_top';

	/** With bills on top: 'average' a month, or 'due' in full in the month they fall due */
	public const COUNTING_SETTING = 'budget_bills_counting';

	private BillService $billService;
	private RecurringIncomeService $recurringIncomeService;
	private Bill\FrequencyCalculator $frequencyCalculator;

	public function __construct(
		BillService $billService,
		RecurringIncomeService $recurringIncomeService,
		Bill\FrequencyCalculator $frequencyCalculator,
		private ?AccountMapper $accountMapper = null,
		private ?GranularShareService $granularShareService = null,
		private ?SettingService $settingService = null,
		private ?UserClock $userClock = null,
		private ?CategoryMapper $categoryMapper = null,
		private ?BudgetSnapshotMapper $budgetSnapshotMapper = null,
	) {
		$this->billService = $billService;
		$this->recurringIncomeService = $recurringIncomeService;
		$this->frequencyCalculator = $frequencyCalculator;
	}

	/**
	 * Monthly-normalized recurring total per category id.
	 *
	 * Bills are summed into their category (split-template bills distribute to
	 * each split's category); recurring income is summed into its category.
	 * A category the user shared also counts the bills the people it is
	 * shared with file into it, since their payments count as its spending.
	 *
	 * @param string $userId
	 * @param string|null $month the budget month (Y-m) being budgeted; the
	 *                           current one when null. A month is budgeted from
	 *                           the bills running in it, not today's: an
	 *                           ending bill no longer counts for the months
	 *                           after it, and its replacement counts from the
	 *                           month it starts in.
	 * @param bool $average the monthly average even when the user counts bills
	 *                      in the month they fall due: for a figure that
	 *                      stands for every month, like the runway's
	 * @return array<int, float> categoryId => monthly amount; empty when the
	 *                           user has switched the fallback off
	 */
	public function getMonthlyBudgetsByCategory(string $userId, ?string $month = null, bool $average = false): array {
		$onTop = $this->isOnTop($userId);
		if (!$onTop && !$this->isEnabled($userId)) {
			return [];
		}
		[$from, $to] = $this->monthRange($userId, $month);
		$totals = $this->averages($userId, $from, $to, $onTop);
		if ($onTop && !$average && $this->settingService?->get($userId, self::COUNTING_SETTING) === 'due') {
			// A quarterly or yearly budget is a limit for its whole period,
			// so it keeps the average: a yearly one would otherwise grow
			// twelve times over in the month its yearly bill falls due
			$long = $this->longPeriodCategories($userId, BudgetPeriod::monthOf($from, $to));
			$totals = array_intersect_key($totals, $long)
				+ array_diff_key($this->dueTotals($userId, $from, $to), $long);
		}

		foreach ($totals as $id => $amount) {
			$totals[$id] = round($amount, 2);
		}

		return $totals;
	}

	/**
	 * The budget typed in and the recurring total, both for the same period,
	 * as the one amount a category is budgeted: the two together with bills
	 * on top, otherwise the typed amount when there is one, else the
	 * recurring total.
	 */
	public static function withBills(float $typed, float $recurring, bool $onTop): float {
		if ($onTop) {
			return max($typed, 0.0) + $recurring;
		}
		return $typed > 0 ? $typed : $recurring;
	}

	/**
	 * Whether $userId's bills are added to the amounts they type in (#507).
	 * Like isEnabled(), a shared category follows its owner's choice.
	 */
	public function isOnTop(string $userId): bool {
		return $this->settingService?->get($userId, self::ON_TOP_SETTING) === 'true';
	}

	/**
	 * What falls due per category between two dates, in full.
	 *
	 * @return array<int, float>
	 */
	private function dueTotals(string $userId, string $from, string $to): array {
		$totals = [];
		foreach ($this->occurrencesBetween($userId, $from, $to) as $occurrence) {
			foreach ($occurrence['parts'] as [$catId, $amount]) {
				if ($catId > 0) {
					$totals[$catId] = ($totals[$catId] ?? 0.0) + $amount;
				}
			}
		}
		return $totals;
	}

	/**
	 * Categories budgeted by the quarter or year in $month.
	 *
	 * @return array<int, true>
	 */
	private function longPeriodCategories(string $userId, string $month): array {
		$overrides = $this->budgetSnapshotMapper?->findEffectiveBatch($userId, $month) ?? [];
		$long = [];
		foreach ($this->categoryMapper?->findAll($userId) ?? [] as $category) {
			$period = $overrides[$category->getId()]['period'] ?? $category->getBudgetPeriod();
			if ($period === 'quarterly' || $period === 'yearly') {
				$long[$category->getId()] = true;
			}
		}
		return $long;
	}

	/**
	 * Every date a bill or recurring income falls on between two dates, with
	 * its amount split over the categories it is filed under (0 for none).
	 * Bills use the Bills Calendar's own schedule, so paid ones, one-time
	 * ones and those that have ended are on the dates they had. Only what
	 * counts towards budgets is here, by the rules the monthly totals use.
	 *
	 * @return list<array{item: BillEntity|RecurringIncome, date: string, parts: list<array{0: int, 1: float}>}>
	 */
	public function occurrencesBetween(string $userId, string $from, string $to): array {
		$found = [];
		$accounts = $this->visibleAccounts($userId);
		$scope = $this->spendingScope($accounts);
		foreach ($this->billOwners($userId) as [$owner, $allowed]) {
			foreach ($this->billService->findByType($owner) as $bill) {
				if (!$this->paymentsCountAsSpent($bill, $scope)
					|| (!$bill->getIsActive() && !$bill->getNextDueDate() && !$bill->getLastPaidDate())) {
					continue;
				}
				$parts = self::billParts($bill, $allowed);
				if ($parts === []) {
					continue;
				}
				foreach ($this->billService->occurrencesBetween($bill, $from, $to) as $date) {
					$found[] = ['item' => $bill, 'date' => $date, 'parts' => $parts];
				}
			}
		}
		$leftOut = self::leftOutOfBudgets($accounts);
		foreach ($this->recurringIncomeService->findAll($userId) as $income) {
			if (!$income instanceof RecurringIncome || isset($leftOut[(int)$income->getAccountId()])) {
				continue;
			}
			foreach ($this->incomeDates($income, $from, $to) as $date) {
				$found[] = ['item' => $income, 'date' => $date, 'parts' => [[(int)$income->getCategoryId(), self::incomeAmount($income, $date)]]];
			}
		}
		return $found;
	}

	/**
	 * What a recurring income is expected to pay on one of its dates. The
	 * one place the budgets and the year plan read it, so an income whose
	 * amount changes from month to month only needs to be answered here.
	 */
	public static function incomeAmount(RecurringIncome $income, string $date): float {
		return (float)$income->getAmount();
	}

	/** @return string[] the dates a recurring income falls on, received or not */
	private function incomeDates(RecurringIncome $income, string $from, string $to): array {
		$next = $income->getNextExpectedDate() ?: null;
		$frequency = (string)$income->getFrequency();
		$start = $income->getStartDate() ?: null;
		if ($start === null && $income->getCreatedAt()) {
			$from = max($from, substr((string)$income->getCreatedAt(), 0, 10));
		}
		if (!$income->getIsActive()) {
			// It went through what was received, and nothing after
			$to = min($to, (string)$income->getLastReceivedDate());
		}
		$month = $income->getExpectedMonth();
		if ($month === null && $next !== null && in_array($frequency, ['quarterly', 'semi-annually', 'yearly'], true)) {
			$month = (int)substr($next, 5, 2);
		}
		if ($from > $to) {
			return [];
		}
		return $this->frequencyCalculator->occurrencesBetween(
			$frequency, $income->getExpectedDay(), $month, $from, $to, null,
			$start ?? ($frequency === 'one-time' ? $next : null)
		);
	}

	/**
	 * The monthly average per category of what runs in a month.
	 *
	 * @param bool $asItWas for a past month, bills that have ended or been
	 *                      added since are counted as they ran then
	 * @return array<int, float>
	 */
	private function averages(string $userId, string $from, string $to, bool $asItWas): array {
		$totals = [];
		$accounts = $this->visibleAccounts($userId);
		$scope = $this->spendingScope($accounts);

		foreach ($this->billOwners($userId) as [$owner, $allowed]) {
			foreach ($this->billsRunningIn($owner, $from, $to, $asItWas) as $bill) {
				if (!$this->paymentsCountAsSpent($bill, $scope)) {
					continue;
				}
				$factor = $this->monthlyFactor($bill->getFrequency(), $bill->getCustomRecurrencePattern());
				if ($factor == 0.0) {
					continue; // e.g. one-time bills: not a recurring commitment
				}
				foreach (self::billParts($bill, $allowed) as [$catId, $amount]) {
					if ($catId > 0) {
						$totals[$catId] = ($totals[$catId] ?? 0.0) + $amount * $factor;
					}
				}
			}
		}

		// Income into an account left out of budgets never counts towards the
		// category's budget, so it doesn't raise it either (#503)
		$leftOut = self::leftOutOfBudgets($accounts);
		foreach ($this->recurringIncomeService->findActive($userId) as $income) {
			if (!$income->getCategoryId() || isset($leftOut[(int)$income->getAccountId()])) {
				continue;
			}
			if ($income->getStartDate() !== null && $income->getStartDate() > $to) {
				continue; // starts after the month
			}
			$factor = $this->monthlyFactor($income->getFrequency());
			if ($factor == 0.0) {
				continue;
			}
			$catId = (int)$income->getCategoryId();
			$totals[$catId] = ($totals[$catId] ?? 0.0) + self::incomeAmount($income, $from) * $factor;
		}

		return $totals;
	}

	/**
	 * Whose bills count: the user's own in whatever category they file into,
	 * another user's only in the categories this user shared with them.
	 *
	 * @return list<array{0: string, 1: array<int, int>|null}> [owner, category ids or null for all]
	 */
	private function billOwners(string $userId): array {
		$owners = [[$userId, null]];
		foreach ($this->granularShareService?->getCategoryShareRecipients($userId) ?? [] as $recipient => $categoryIds) {
			$owners[] = [(string)$recipient, array_flip($categoryIds)];
		}
		return $owners;
	}

	/**
	 * A bill's amount by category, from its split template when it has one.
	 *
	 * @param array<int, int>|null $allowed
	 * @return list<array{0: int, 1: float}> [categoryId or 0, amount]
	 */
	private static function billParts(BillEntity $bill, ?array $allowed): array {
		$splits = $bill->getSplitTemplateArray();
		$parts = !empty($splits)
			? array_map(static fn (array $split) => [
				isset($split['categoryId']) ? (int)$split['categoryId'] : 0,
				isset($split['amount']) ? (float)$split['amount'] : 0.0,
			], $splits)
			: [[(int)($bill->getCategoryId() ?? 0), (float)$bill->getAmount()]];
		return array_values(array_filter(
			$parts,
			static fn (array $part): bool => $part[1] != 0.0 && ($allowed === null || isset($allowed[$part[0]]))
		));
	}

	/**
	 * @param Account[]|null $accounts
	 * @return array<int, true>
	 */
	private static function leftOutOfBudgets(?array $accounts): array {
		$leftOut = [];
		foreach ($accounts ?? [] as $account) {
			if ($account->getExcludedFromBudget()) {
				$leftOut[(int)$account->getId()] = true;
			}
		}
		return $leftOut;
	}

	/**
	 * getMonthlyBudgetsByCategory() as $userId's Budget page shows it: a
	 * category shared with them carries its OWNER's figure, the one its
	 * available amount and Remaining are worked out from. The page showed
	 * the viewer's own bills in it as "auto" beside a Remaining measured
	 * against the owner's, so the row contradicted itself.
	 *
	 * @return array<int, float> categoryId => monthly amount
	 */
	public function getMonthlyBudgetsForViewer(string $userId, ?string $month = null, bool $average = false): array {
		$budgets = $this->getMonthlyBudgetsByCategory($userId, $month, $average);

		$idsByOwner = [];
		foreach ($this->granularShareService?->getSharedCategories($userId) ?? [] as $category) {
			$idsByOwner[$category['userId']][] = (int)$category['id'];
		}
		foreach ($idsByOwner as $owner => $ids) {
			$ownerBudgets = $this->getMonthlyBudgetsByCategory((string)$owner, $month, $average);
			foreach ($ids as $id) {
				unset($budgets[$id]);
				if (isset($ownerBudgets[$id])) {
					$budgets[$id] = $ownerBudgets[$id];
				}
			}
		}

		return $budgets;
	}

	/**
	 * Whether $userId's categories take their bills as a budget. A category
	 * shared with someone follows its owner's choice, as it is the owner's
	 * figure the Budget page shows them.
	 */
	public function isEnabled(string $userId): bool {
		return $this->settingService?->get($userId, self::ENABLED_SETTING) !== 'false';
	}

	/**
	 * The first and last day of the budget month, by the user's start day.
	 *
	 * @return array{0: string, 1: string}
	 */
	private function monthRange(string $userId, ?string $month): array {
		$startDay = max(1, min(31, (int)($this->settingService?->get($userId, 'budget_start_day') ?? 1)));
		// The user's today, not the server's (a Sydney user's 1st is still
		// the server's last day of the month until mid-morning)
		$month ??= BudgetPeriod::monthContaining($this->userClock?->today($userId) ?? date('Y-m-d'), $startDay);
		return BudgetPeriod::range($month, $startDay);
	}

	/**
	 * The bills of $owner's that run in the month: active ones whose start
	 * and end dates take in any of it (#268's "end bill A, start replacement
	 * B" no longer doubles up, and a bill starting later this month counts
	 * this month), plus an ended bill whose last payment was made in it -
	 * paying the last occurrence switches a bill off, which took its amount
	 * out of the very month it was paid in.
	 *
	 * $asItWas is for bills on top, which past months count too: a bill
	 * with no start date runs from when it was added, and one that has since
	 * ended still counts in the months before its last payment.
	 *
	 * @return BillEntity[]
	 */
	private function billsRunningIn(string $owner, string $from, string $to, bool $asItWas): array {
		$started = static fn (BillEntity $bill): string => (string)($bill->getStartDate()
			?? ($asItWas ? substr((string)$bill->getCreatedAt(), 0, 10) : ''));
		$running = array_filter(
			$this->billService->findActive($owner),
			static fn (BillEntity $bill) => $started($bill) <= $to
				&& ($bill->getEndDate() === null || $bill->getEndDate() >= $from)
		);
		$finished = array_filter(
			$this->billService->findByType($owner, null, false),
			static fn (BillEntity $bill) => $bill->getEndDate() !== null
				&& $bill->getLastPaidDate() !== null
				&& $bill->getLastPaidDate() >= $from
				&& ($bill->getLastPaidDate() <= $to || ($asItWas && $started($bill) <= $to))
		);
		return array_merge(array_values($running), array_values($finished));
	}

	/**
	 * The accounts whose payments count as the user's spending: the ones
	 * the Budget page and alerts measure (own and shared with them), less
	 * any left out of reports or of budgets (#503). Null when that can't be known, which counts
	 * every bill as before.
	 *
	 * @param Account[]|null $accounts visibleAccounts()
	 * @return array<int, true>|null
	 */
	private function spendingScope(?array $accounts): ?array {
		if ($accounts === null) {
			return null;
		}
		$scope = [];
		foreach ($accounts as $account) {
			if (!$account->getExcludedFromReports() && !$account->getExcludedFromBudget()) {
				$scope[(int)$account->getId()] = true;
			}
		}
		return $scope;
	}

	/** @return Account[]|null own accounts and those shared with the user; null when unknown */
	private function visibleAccounts(string $userId): ?array {
		if ($this->accountMapper === null) {
			return null;
		}
		return $this->granularShareService !== null
			? $this->accountMapper->findByIds($this->granularShareService->getVisibleAccountIds($userId))
			: $this->accountMapper->findAll($userId);
	}

	/**
	 * Whether paying the bill shows up as spending in its category. A bill
	 * paid from an account outside the scope never does. Both legs of a
	 * transfer carry its category, so between two accounts in scope they
	 * net to nothing; only a transfer out of the scope is spent. A bill with
	 * no account is paid by hand, wherever the user records it.
	 *
	 * @param array<int, true>|null $scope
	 */
	private function paymentsCountAsSpent(BillEntity $bill, ?array $scope): bool {
		if ($scope === null) {
			return true;
		}
		$source = $bill->getAccountId();
		if ($bill->getIsTransfer()) {
			$destination = $bill->getDestinationAccountId();
			return $source !== null && isset($scope[$source])
				&& ($destination === null || !isset($scope[$destination]));
		}
		return $source === null || isset($scope[$source]);
	}

	/**
	 * Convert a monthly amount into the equivalent for a budget period.
	 * Mirrors the Budget view's conversion so every surface that applies the
	 * recurring fallback (alerts, budget report, frontend) agrees.
	 */
	public function convertMonthlyToPeriod(float $monthly, string $period): float {
		return match ($period) {
			'weekly' => $monthly * 12 / 52,
			'quarterly' => $monthly * 3,
			'yearly' => $monthly * 12,
			default => $monthly,
		};
	}

	/**
	 * Factor converting an amount at the given frequency into a monthly amount.
	 * Delegates to FrequencyCalculator so every frequency the app supports
	 * (incl. semi-monthly, semi-annually, daily, custom patterns) is handled
	 * by one shared implementation.
	 */
	private function monthlyFactor(string $frequency, ?string $customPattern = null): float {
		if ($frequency === 'one-time') {
			// A one-off is not a recurring monthly commitment: counting it
			// every month until it's marked paid would inflate the budget.
			return 0.0;
		}
		if ($frequency === 'custom') {
			return $this->frequencyCalculator->getCustomOccurrencesPerYear($customPattern) / 12.0;
		}
		return $this->frequencyCalculator->getMonthlyEquivalentFromValues(1.0, $frequency);
	}
}
