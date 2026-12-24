<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Bill as BillEntity;
use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\RecurringIncome;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Db\TransactionSplitMapper;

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
 * limit is the two together. It takes the place of the fallback, whose
 * switch then has no effect. withBills() is how the two amounts combine, for
 * every surface.
 *
 * Bills on top are part of past months' limits too, where they are what the
 * bills really took, not what today's bills say they should have: paying off
 * a loan, pausing a bill or a rent rise must not rewrite the months before
 * it, which envelopes carry forward. This month and later use the amounts
 * expected. Recurring income has no link to the money that came in, so a
 * past month's income target still uses the amount expected.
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
		private ?TransactionMapper $transactionMapper = null,
		private ?TransactionSplitMapper $splitMapper = null,
		private ?CurrencyTotals $currencyTotals = null,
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
		$month ??= $this->currentMonth($userId);
		return $this->getMonthlyBudgetsForMonths($userId, [$month], $average)[$month];
	}

	/**
	 * getMonthlyBudgetsByCategory() for several budget months at once. The
	 * bills, income and accounts are read once however many months there are,
	 * and what past months' bills took in one query for them all: an envelope
	 * looks back as far as five years.
	 *
	 * @param string[] $months Y-m
	 * @return array<string, array<int, float>> month => categoryId => monthly amount
	 */
	public function getMonthlyBudgetsForMonths(string $userId, array $months, bool $average = false): array {
		$onTop = $this->isOnTop($userId);
		if ($months === [] || (!$onTop && !$this->isEnabled($userId))) {
			return array_fill_keys($months, []);
		}
		$items = $this->load($userId, $onTop);
		$budgets = [];
		if ($onTop) {
			$budgets = $this->onTop($userId, $items, $months, $average);
		} else {
			foreach ($months as $month) {
				[$from, $to] = $this->monthRange($userId, $month);
				$budgets[$month] = self::plus($this->averageBills($items, $from, $to, false), $this->averageIncome($items, $from, $to));
			}
		}
		return array_map(static fn (array $totals): array => array_map(
			static fn (float $amount): float => round($amount, 2), $totals
		), $budgets);
	}

	/**
	 * The bills on top of each month's budgets (#507). Either the monthly
	 * average or, when the user counts them so, in full in the month due.
	 *
	 *  - An envelope always has them in the month due: it carries forward
	 *    what is left, so an average it hasn't been charged for yet would be
	 *    left over every month, and the month the bill is paid far short.
	 *  - A quarterly or yearly budget is a limit for its whole period, so it
	 *    has its period's average: a yearly one would otherwise grow twelve
	 *    times over in the month its yearly bill falls due.
	 *  - A month that has closed has what the bills took (billsTaken()).
	 *
	 * @param array<string, mixed> $items load()
	 * @param string[] $months
	 * @return array<string, array<int, float>>
	 */
	private function onTop(string $userId, array $items, array $months, bool $average): array {
		$current = $this->currentMonth($userId);
		$inFull = $this->settingService?->get($userId, self::COUNTING_SETTING) === 'due';
		$categories = $this->categoryMapper?->findAll($userId) ?? [];
		$periods = $this->periodsByMonth($userId, $categories, $months);

		// A closed month's average is over its whole quarter or year
		$needed = $months;
		foreach ($months as $month) {
			if ($month < $current && ($average || array_diff($periods[$month], ['weekly', 'monthly']) !== [])) {
				array_push($needed, ...self::monthsOf('yearly', $month));
			}
		}
		$needed = array_values(array_unique($needed));
		sort($needed);
		$closed = array_values(array_filter($needed, static fn (string $month): bool => $month < $current));
		$open = array_values(array_diff($needed, $closed));

		$bills = $this->billsTaken($userId, $closed)
			+ $this->dueIn($userId, $open, fn (string $from, string $to): array => $this->billDates($items, $from, $to));
		$income = $this->dueIn($userId, $months, fn (string $from, string $to): array => $this->incomeOccurrences($items, $from, $to));

		$budgets = [];
		foreach ($months as $month) {
			[$from, $to] = $this->monthRange($userId, $month);
			$averageIncome = $this->averageIncome($items, $from, $to);
			$averageBills = $month < $current ? [] : $this->averageBills($items, $from, $to, true);
			$envelopes = BudgetCarryoverService::envelopeMembers($categories, $month);
			$periodBills = [];
			foreach ($month < $current ? self::monthsOf('yearly', $month) : [] as $other) {
				$periodBills += $bills[$other] ?? [];
			}

			$totals = [];
			foreach (array_keys(($bills[$month] ?? []) + $periodBills + $averageBills + ($income[$month] ?? []) + $averageIncome) as $catId) {
				$period = $periods[$month][$catId] ?? 'monthly';
				$long = $average || $period === 'quarterly' || $period === 'yearly';
				$whenDue = !$long && ($inFull || isset($envelopes[$catId]));
				if ($month >= $current) {
					$billPart = $whenDue ? ($bills[$month][$catId] ?? 0.0) : ($averageBills[$catId] ?? 0.0);
				} elseif ($long) {
					$span = self::monthsOf($average ? 'yearly' : $period, $month);
					$billPart = array_sum(array_map(static fn (string $m): float => $bills[$m][$catId] ?? 0.0, $span)) / count($span);
				} else {
					$billPart = $bills[$month][$catId] ?? 0.0;
				}
				$total = $billPart + (($whenDue ? ($income[$month] ?? []) : $averageIncome)[$catId] ?? 0.0);
				if ($total != 0.0) {
					$totals[$catId] = $total;
				}
			}
			$budgets[$month] = $totals;
		}
		return $budgets;
	}

	/**
	 * What each category's bills took in months that have closed: the
	 * payments linked to a bill, split parts included, measured as the
	 * category's spending is. Changing, pausing or ending a bill afterwards
	 * makes no difference; deleting one does, as its payments lose the link.
	 *
	 * @param string[] $months ascending
	 * @return array<string, array<int, float>> month => categoryId => amount in the base currency
	 */
	public function billsTaken(string $userId, array $months): array {
		if ($months === [] || $this->transactionMapper === null || $this->splitMapper === null) {
			return [];
		}
		$startDay = $this->startDay($userId);
		$byDay = $startDay !== 1;
		[$from] = BudgetPeriod::range($months[0], $startDay);
		[, $to] = BudgetPeriod::range($months[count($months) - 1], $startDay);
		$scope = $this->granularShareService?->getVisibleAccountIds($userId);
		$taken = [];
		foreach ([
			fn (?array $ids): array => $this->transactionMapper->getCategorySpendingByBucketBatch($userId, $from, $to, $byDay, $ids, true),
			fn (?array $ids): array => $this->splitMapper->getCategoryTotalsByBucket($userId, $from, $to, $byDay, $ids, true),
		] as $query) {
			$amounts = $this->currencyTotals !== null ? $this->currencyTotals->amountsInBase($userId, $scope, $query) : $query($scope);
			foreach ($amounts as $catId => $byBucket) {
				foreach ($byBucket as $bucket => $amount) {
					$month = $byDay ? BudgetPeriod::monthContaining((string)$bucket, $startDay) : (string)$bucket;
					$taken[$month][$catId] = MoneyCalculator::toFloat(MoneyCalculator::add($taken[$month][$catId] ?? 0.0, $amount, 8));
				}
			}
		}
		return array_intersect_key($taken, array_flip($months));
	}

	/** Whether budget month $month is over for $userId. */
	public function isClosed(string $userId, string $month): bool {
		return $month < $this->currentMonth($userId);
	}

	/**
	 * What falls due per category in each budget month, in full.
	 *
	 * @param string[] $months
	 * @param callable(string, string): list<array{date: string, parts: list<array{0: int, 1: float}>, ...}> $between
	 * @return array<string, array<int, float>>
	 */
	private function dueIn(string $userId, array $months, callable $between): array {
		if ($months === []) {
			return [];
		}
		$startDay = $this->startDay($userId);
		$totals = array_fill_keys($months, []);
		[$from] = BudgetPeriod::range(min($months), $startDay);
		[, $to] = BudgetPeriod::range(max($months), $startDay);
		foreach ($between($from, $to) as $occurrence) {
			$month = BudgetPeriod::monthContaining($occurrence['date'], $startDay);
			if (!isset($totals[$month])) {
				continue;
			}
			foreach ($occurrence['parts'] as [$catId, $amount]) {
				if ($catId > 0) {
					$totals[$month][$catId] = ($totals[$month][$catId] ?? 0.0) + $amount;
				}
			}
		}
		return $totals;
	}

	/**
	 * The months of the calendar quarter or year $month is in.
	 *
	 * @return string[]
	 */
	private static function monthsOf(string $period, string $month): array {
		$first = $period === 'quarterly' ? intdiv((int)substr($month, 5, 2) - 1, 3) * 3 + 1 : 1;
		return array_map(
			static fn (int $m): string => sprintf('%s-%02d', substr($month, 0, 4), $m),
			range($first, $first + ($period === 'quarterly' ? 2 : 11))
		);
	}

	/**
	 * Each category's budget period in each month, as findEffectiveBatch()
	 * would answer month by month.
	 *
	 * @param \OCA\Budget\Db\Category[] $categories
	 * @param string[] $months
	 * @return array<string, array<int, string>>
	 */
	private function periodsByMonth(string $userId, array $categories, array $months): array {
		$snapshots = $this->budgetSnapshotMapper?->findAll($userId) ?? [];
		usort($snapshots, static fn ($a, $b): int => $a->getEffectiveFrom() <=> $b->getEffectiveFrom());
		$oneMonth = $this->budgetSnapshotMapper?->findOneMonthBudgets($userId) ?? [];
		$own = [];
		foreach ($categories as $category) {
			$own[$category->getId()] = $category->getBudgetPeriod() ?: 'monthly';
		}
		$periods = [];
		foreach ($months as $month) {
			$periods[$month] = $own;
			foreach ($snapshots as $snapshot) {
				if ($snapshot->getEffectiveFrom() <= $month) {
					$periods[$month][$snapshot->getCategoryId()] = $snapshot->getPeriod() ?: 'monthly';
				}
			}
			foreach (array_keys($oneMonth[$month] ?? []) as $catId) {
				$periods[$month][$catId] = 'monthly';
			}
		}
		return $periods;
	}

	/**
	 * @param array<int, float> $a
	 * @param array<int, float> $b
	 * @return array<int, float>
	 */
	private static function plus(array $a, array $b): array {
		foreach ($b as $id => $amount) {
			$a[$id] = ($a[$id] ?? 0.0) + $amount;
		}
		return $a;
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
	 * Every date a bill or recurring income falls on between two dates, with
	 * its amount split over the categories it is filed under (0 for none).
	 * Bills use the Bills Calendar's own schedule, so paid ones, one-time
	 * ones and those that have ended are on the dates they had. Only what
	 * counts towards budgets is here, by the rules the monthly totals use.
	 *
	 * @return list<array{item: BillEntity|RecurringIncome, date: string, parts: list<array{0: int, 1: float}>}>
	 */
	public function occurrencesBetween(string $userId, string $from, string $to): array {
		$items = $this->load($userId, true);
		return array_merge($this->billDates($items, $from, $to), $this->incomeOccurrences($items, $from, $to));
	}

	/**
	 * Everything the figures are worked out from, read once: the bills
	 * whose payments the budgets count as spent, with the categories each
	 * counts in, and the recurring income that counts.
	 *
	 * @param bool $past also the income that has stopped, for the dates it had
	 * @return array{active: list<array{0: BillEntity, 1: array<int, int>|null}>, ended: list<array{0: BillEntity, 1: array<int, int>|null}>, income: RecurringIncome[]}
	 */
	private function load(string $userId, bool $past): array {
		$accounts = $this->visibleAccounts($userId);
		$scope = $this->spendingScope($accounts);
		$items = ['active' => [], 'ended' => [], 'income' => []];
		foreach ($this->billOwners($userId) as [$owner, $allowed]) {
			foreach (['active' => $this->billService->findActive($owner), 'ended' => $this->billService->findByType($owner, null, false)] as $state => $bills) {
				foreach ($bills as $bill) {
					if ($this->paymentsCountAsSpent($bill, $scope)) {
						$items[$state][] = [$bill, $allowed];
					}
				}
			}
		}
		// Income into an account left out of budgets never counts towards the
		// category's budget, so it doesn't raise it either (#503)
		$leftOut = self::leftOutOfBudgets($accounts);
		foreach ($past ? $this->recurringIncomeService->findAll($userId) : $this->recurringIncomeService->findActive($userId) as $income) {
			if ($income instanceof RecurringIncome && !isset($leftOut[(int)$income->getAccountId()])) {
				$items['income'][] = $income;
			}
		}
		return $items;
	}

	/**
	 * @param array<string, mixed> $items load()
	 * @return list<array{item: BillEntity, date: string, parts: list<array{0: int, 1: float}>}>
	 */
	private function billDates(array $items, string $from, string $to): array {
		$found = [];
		foreach (array_merge($items['active'], $items['ended']) as [$bill, $allowed]) {
			if (!$bill->getIsActive() && !$bill->getNextDueDate() && !$bill->getLastPaidDate()) {
				continue;
			}
			$parts = self::billParts($bill, $allowed);
			foreach ($parts === [] ? [] : $this->billService->occurrencesBetween($bill, $from, $to) as $date) {
				$found[] = ['item' => $bill, 'date' => $date, 'parts' => $parts];
			}
		}
		return $found;
	}

	/**
	 * @param array<string, mixed> $items load()
	 * @return list<array{item: RecurringIncome, date: string, parts: list<array{0: int, 1: float}>}>
	 */
	private function incomeOccurrences(array $items, string $from, string $to): array {
		$found = [];
		foreach ($items['income'] as $income) {
			foreach ($this->incomeDates($income, $from, $to) as $date) {
				$found[] = ['item' => $income, 'date' => $date, 'parts' => [[(int)$income->getCategoryId(), self::incomeAmount($income, $date)]]];
			}
		}
		return $found;
	}

	/** What a recurring income is expected to pay on one of its dates, by its month when that has its own amount (#508). */
	public static function incomeAmount(RecurringIncome $income, string $date): float {
		return $income->amountOn($date);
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
	 * The monthly average per category of the bills that run in a month.
	 *
	 * @param array<string, mixed> $items load()
	 * @return array<int, float>
	 */
	private function averageBills(array $items, string $from, string $to, bool $onTop): array {
		$totals = [];
		foreach (self::billsRunningIn($items, $from, $to, $onTop) as [$bill, $allowed]) {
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
		return $totals;
	}

	/**
	 * The monthly average per category of the recurring income.
	 *
	 * @param array<string, mixed> $items load()
	 * @return array<int, float>
	 */
	private function averageIncome(array $items, string $from, string $to): array {
		$totals = [];
		foreach ($items['income'] as $income) {
			if (!$income->getCategoryId() || $income->getIsActive() === false) {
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
			$totals[$catId] = ($totals[$catId] ?? 0.0) + self::incomeInMonth($income, $from, $to) * $factor;
		}
		return $totals;
	}

	/**
	 * What one payment of the income comes to in a budget month: that of the
	 * calendar month its day falls in, as a month with a start day spans two,
	 * or the year's average for income that doesn't pay every month (#508).
	 */
	private static function incomeInMonth(RecurringIncome $income, string $from, string $to): float {
		if (!$income->paysEveryMonth()) {
			return $income->averageAmount();
		}
		$day = (int)($income->getExpectedDay() ?: 1);
		$inFirstPart = substr($from, 0, 7) === substr($to, 0, 7)
			|| (!in_array($income->getFrequency(), ['weekly', 'biweekly'], true) && $day >= (int)substr($from, 8, 2));
		return $income->amountOn($inFirstPart ? $from : $to);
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

	/** The user's budget start day (1-31); 1 means calendar months. */
	private function startDay(string $userId): int {
		return max(1, min(31, (int)($this->settingService?->get($userId, 'budget_start_day') ?? 1)));
	}

	/**
	 * The budget month the user's today is in, not the server's (a Sydney
	 * user's 1st is still the server's last day of the month until
	 * mid-morning).
	 */
	private function currentMonth(string $userId): string {
		return BudgetPeriod::monthContaining($this->userClock?->today($userId) ?? date('Y-m-d'), $this->startDay($userId));
	}

	/**
	 * The first and last day of the budget month, by the user's start day.
	 *
	 * @return array{0: string, 1: string}
	 */
	private function monthRange(string $userId, string $month): array {
		return BudgetPeriod::range($month, $this->startDay($userId));
	}

	/**
	 * The bills that run in the month: active ones whose start and end dates
	 * take in any of it (#268's "end bill A, start replacement B" no longer
	 * doubles up, and a bill starting later this month counts this month),
	 * plus an ended bill whose last payment was made in it - paying the last
	 * occurrence switches a bill off, which took its amount out of the very
	 * month it was paid in. With bills on top that goes for any bill that is
	 * off, such as one whose instalments are all paid.
	 *
	 * @param array<string, mixed> $items load()
	 * @return list<array{0: BillEntity, 1: array<int, int>|null}>
	 */
	private static function billsRunningIn(array $items, string $from, string $to, bool $onTop): array {
		return array_merge(
			array_values(array_filter($items['active'], static fn (array $item): bool => (string)$item[0]->getStartDate() <= $to
				&& ($item[0]->getEndDate() === null || $item[0]->getEndDate() >= $from))),
			array_values(array_filter($items['ended'], static fn (array $item): bool => ($onTop || $item[0]->getEndDate() !== null)
				&& $item[0]->getLastPaidDate() !== null
				&& $item[0]->getLastPaidDate() >= $from && $item[0]->getLastPaidDate() <= $to))
		);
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
