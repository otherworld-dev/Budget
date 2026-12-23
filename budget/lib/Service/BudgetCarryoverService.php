<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\EnvelopeMoveMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Db\TransactionSplitMapper;

/**
 * Envelope-budget carryover: how much unspent (or overspent) budget a
 * category carries INTO a given month.
 *
 * The carried amount is always derived at read time from budgets and
 * spending — never stored or incremented (#274 lesson): editing a
 * transaction in a past month changes every downstream month's carryover
 * automatically, with nothing to invalidate.
 *
 * An envelope covers a whole BRANCH: the category plus every descendant,
 * because the Budget view has always shown a parent row as its own figures
 * plus its children's. Keyed on the category's own id alone, the chain saw
 * none of the spending filed under subcategories — budget the parent, file
 * under the children, and the untouched base carried forward every month
 * while the same row read "spent 30 of 100" (#341). Descending stops at a
 * descendant running its own envelope that month: it keeps its own chain, and
 * counting it twice would inflate the parent's.
 *
 * Chain recurrence, month by month from the category's anchor
 * (rollover_start, set when the flag was enabled), over the branch it owns:
 *
 *   carry(m+1) = base(m) + carry(m) − spent(m)   if base(m) > 0 or carry(m) ≠ 0
 *                                                or money was moved in m
 *   carry(m+1) = 0                               otherwise (inactive month)
 *
 * Money moved between envelopes (#495, EnvelopeMoveMapper) joins carry(m) in
 * the month it was moved: what a month's envelope holds besides its own
 * budget is what came over from before plus what was moved in, less what was
 * moved out. Every surface adds the carryover to the budget already, so they
 * all see a move without knowing about it.
 *
 * Past months use the manual/snapshot base only — matching what those
 * months displayed (#269: the auto-derived fallback never applies to
 * history). Current and future months include the recurring fallback, so
 * a future month's carry is a projection. With bills on top (#507) every
 * month has its bills: what they took in a past one, what is due in others. Negative carry (overspend)
 * flows through unclamped.
 *
 * v1 scope: monthly-period expense categories only.
 */
class BudgetCarryoverService {

	/** 'calendar' (the default) or 'budget': how the charts and reports cut months */
	public const REPORT_MONTHS_SETTING = 'report_month_grouping';

	/** Hard cap on chain length — keeps multi-year anchors bounded */
	private const MAX_CHAIN_MONTHS = 60;

	/** Guard against a parent cycle in corrupt data, as in BudgetScope */
	private const MAX_DEPTH = 64;

	public function __construct(
		private CategoryMapper $categoryMapper,
		private BudgetSnapshotMapper $budgetSnapshotMapper,
		private TransactionMapper $transactionMapper,
		private TransactionSplitMapper $splitMapper,
		private RecurringBudgetService $recurringBudgetService,
		private SettingService $settingService,
		private ?UserClock $userClock = null,
		private ?CurrencyTotals $currencyTotals = null,
		private ?EnvelopeMoveMapper $moveMapper = null,
	) {
	}

	/**
	 * Carryover into $targetMonth (YYYY-MM) per rollover-enabled category,
	 * with the money moved in and out of its envelope during that month.
	 * Categories without rollover (or out of v1 scope) are simply absent —
	 * callers treat missing keys as 0.
	 *
	 * @param Category[]|null $categories pass when already loaded (saves a query)
	 * @param int[]|null $visibleAccountIds accounts in scope (own + shared);
	 *                                      null falls back to the user's own accounts only
	 * @return array<int, float> categoryId => carried amount
	 */
	public function getCarryovers(string $userId, string $targetMonth, ?array $categories = null, ?array $visibleAccountIds = null): array {
		$categories ??= $this->categoryMapper->findAll($userId);
		$moved = $this->movedByMonth($userId, $targetMonth);

		$carryovers = $this->carryInto($userId, $targetMonth, $categories, $visibleAccountIds, $moved);

		// An envelope in its first month carries nothing yet, but money can
		// be moved in or out of it already
		$movedNow = $moved[$targetMonth] ?? [];
		if ($movedNow !== []) {
			foreach (array_keys($this->runningEnvelopes($categories, $targetMonth)) as $catId) {
				if (isset($movedNow[$catId])) {
					$carryovers[$catId] = MoneyCalculator::toFloat(MoneyCalculator::add($carryovers[$catId] ?? 0.0, $movedNow[$catId]));
				}
			}
		}
		return $carryovers;
	}

	/**
	 * What each envelope running in $month has left in it: its budget and
	 * whatever it carried or was moved into it, less what the whole branch
	 * has spent so far. That is the carry into the month after.
	 *
	 * @param Category[] $categories the user's full category list
	 * @param int[]|null $visibleAccountIds
	 * @return array<int, float> categoryId => left in the envelope
	 */
	public function envelopeBalances(string $userId, string $month, array $categories, ?array $visibleAccountIds = null): array {
		$running = $this->runningEnvelopes($categories, $month);
		if ($running === []) {
			return [];
		}
		$next = \DateTime::createFromFormat('!Y-m-d', $month . '-01')->modify('first day of next month')->format('Y-m');
		$carry = $this->carryInto($userId, $next, $categories, $visibleAccountIds, $this->movedByMonth($userId, $month));

		return array_intersect_key($carry, $running) + array_fill_keys(array_keys($running), 0.0);
	}

	/**
	 * The categories running an envelope of their own in $month. A category
	 * without one sits in the envelope of the nearest parent that has.
	 *
	 * @param Category[] $categories the user's full category list
	 * @return array<int, true> categoryId => true
	 */
	public function runningEnvelopes(array $categories, string $month): array {
		$outOfScope = BudgetScope::excludedCategoryIds($categories) + BudgetScope::reportExcludedIds($categories);
		$running = [];
		foreach ($categories as $category) {
			if (!isset($outOfScope[$category->getId()]) && self::envelopeRunsIn($category, $month)) {
				$running[$category->getId()] = true;
			}
		}
		return $running;
	}

	/**
	 * Net money moved in and out of each envelope during $month; already
	 * part of getCarryovers(), listed so a page can say what it is made of.
	 *
	 * @return array<int, float> categoryId => net amount
	 */
	public function movedIn(string $userId, string $month): array {
		return array_map(MoneyCalculator::toFloat(...), $this->movedByMonth($userId, $month)[$month] ?? []);
	}

	/**
	 * Net money moved per month and category, up to and including $lastMonth:
	 * in is positive, out negative.
	 *
	 * @return array<string, array<int, string>> month => categoryId => amount
	 */
	private function movedByMonth(string $userId, string $lastMonth): array {
		$moved = [];
		foreach ($this->moveMapper?->findAll($userId) ?? [] as $move) {
			$month = $move->getMonth();
			if ($month > $lastMonth) {
				continue;
			}
			$amount = (string)$move->getAmount();
			foreach ([[$move->getFromCategoryId(), MoneyCalculator::negate($amount, 8)], [$move->getToCategoryId(), $amount]] as [$catId, $change]) {
				if ($catId !== null) {
					$moved[$month][$catId] = MoneyCalculator::add($moved[$month][$catId] ?? '0', $change, 8);
				}
			}
		}
		return $moved;
	}

	/**
	 * The chain itself: what each envelope brings into $targetMonth from the
	 * months before it, without the money moved during $targetMonth.
	 *
	 * @param Category[] $categories
	 * @param int[]|null $visibleAccountIds
	 * @param array<string, array<int, string>> $moved movedByMonth()
	 * @return array<int, float>
	 */
	private function carryInto(string $userId, string $targetMonth, array $categories, ?array $visibleAccountIds, array $moved): array {

		// A branch the user doesn't budget against has no envelope to carry
		$notBudgeted = BudgetScope::excludedCategoryIds($categories);

		$eligible = [];
		$parents = [];
		$byId = [];
		foreach ($categories as $category) {
			$catId = $category->getId();
			$byId[$catId] = $category;
			$parents[$catId] = $category->getParentId();
			if (isset($notBudgeted[$catId])) {
				continue;
			}
			if ($this->isRolloverEligible($category, $targetMonth)) {
				$eligible[$catId] = $category;
			}
		}
		if (empty($eligible)) {
			return [];
		}

		// What may join a branch's envelope. Type and period are the chain's
		// own v1 scope, applied to members as well as owners: a quarterly or
		// yearly subcategory budget is an amount measured over a different
		// span, and folding it into a monthly chain would add it again every
		// month; an income subcategory holds a target, not a budget to spend
		// against. The reports flag is handled on the way up in
		// envelopeOwner() so it takes a whole subtree with it.
		$contributors = [];
		foreach ($categories as $category) {
			$catId = $category->getId();
			if (isset($notBudgeted[$catId])) {
				continue;
			}
			if ($category->getType() !== 'expense') {
				continue;
			}
			if (($category->getBudgetPeriod() ?? 'monthly') !== 'monthly') {
				continue;
			}
			$contributors[$catId] = $category;
		}

		// Chain start: earliest anchor across eligible categories, capped
		$chainStart = null;
		foreach ($eligible as $category) {
			$anchor = $category->getRolloverStart();
			if ($chainStart === null || $anchor < $chainStart) {
				$chainStart = $anchor;
			}
		}
		$months = $this->monthList($chainStart, $targetMonth);
		if (empty($months)) {
			return array_fill_keys(array_keys($eligible), 0.0);
		}

		$currentMonth = $this->currentBudgetMonth($userId);
		$startDay = $this->budgetStartDay($userId);

		// Spending per category per chain month (direct + splits), batched.
		// Every contributor, not just the envelope categories: a branch's
		// spending usually sits on its subcategories (#341).
		$spentByMonth = $this->loadSpending($userId, array_keys($contributors), $months, $startDay, $visibleAccountIds);

		// Snapshot bases: all snapshots up to the last chain month, folded
		// per category into a sorted (effectiveFrom => [amount, period]) list
		$snapshotsByCategory = $this->loadSnapshots($userId, end($months));
		$oneMonth = $this->budgetSnapshotMapper->findOneMonthBudgets($userId);

		// Recurring fallback applies to current/future chain months only
		// — unless the bills come on top of what is typed in (#507), which is
		// every month's limit. For all the months at once, and only when one
		// needs it: most chains are entirely in the past
		$recurring = null;
		$billsOnTop = $this->recurringBudgetService->isOnTop($userId);

		// Month-major, because which envelope owns a branch member can change
		// from month to month — a subcategory that switches its own envelope on
		// stops counting towards its parent's from that month.
		$carryovers = array_fill_keys(array_keys($eligible), 0.0);

		foreach ($months as $month) {
			$branchBase = [];
			$branchSpent = [];

			foreach ($contributors as $catId => $category) {
				$ownerId = self::envelopeOwner($catId, $month, $byId, $parents);
				if ($ownerId === null || !isset($eligible[$ownerId])) {
					continue;
				}

				$base = $oneMonth[$month][$catId]
					?? $this->resolveBase($category, $snapshotsByCategory[$catId] ?? [], $month);
				if ($billsOnTop || ($base <= 0 && $month >= $currentMonth)) {
					// The bills running in that month, not today's
					$recurring ??= $this->recurringBudgetService->getMonthlyBudgetsForMonths($userId, $billsOnTop
						? $months
						: array_values(array_filter($months, static fn (string $m): bool => $m >= $currentMonth)));
					$base = RecurringBudgetService::withBills($base, (float)($recurring[$month][$catId] ?? 0), $billsOnTop);
				}

				$branchBase[$ownerId] = ($branchBase[$ownerId] ?? 0.0) + $base;
				$branchSpent[$ownerId] = ($branchSpent[$ownerId] ?? 0.0) + ($spentByMonth[$catId][$month] ?? 0.0);
			}

			foreach ($eligible as $catId => $category) {
				if ($month < $category->getRolloverStart()) {
					continue;
				}

				$base = $branchBase[$catId] ?? 0.0;
				$held = $carryovers[$catId] + (float)($moved[$month][$catId] ?? 0);
				// A move counts as activity even when it empties the envelope:
				// 50 carried in, 30 spent and 50 moved out leaves 30 owed
				if ($base > 0 || abs($carryovers[$catId]) >= 0.005 || abs($held) >= 0.005 || isset($moved[$month][$catId])) {
					$carryovers[$catId] = round(
						$base + $held - ($branchSpent[$catId] ?? 0.0),
						2
					);
				} else {
					$carryovers[$catId] = 0.0;
				}
			}
		}

		return $carryovers;
	}

	/**
	 * The categories whose budget sits in an envelope in $month, their own or
	 * a parent's.
	 *
	 * @param Category[] $categories the user's full category list
	 * @return array<int, true> categoryId => true
	 */
	public static function envelopeMembers(array $categories, string $month): array {
		$byId = [];
		$parents = [];
		foreach ($categories as $category) {
			$byId[$category->getId()] = $category;
			$parents[$category->getId()] = $category->getParentId();
		}
		$notBudgeted = BudgetScope::excludedCategoryIds($categories);
		$members = [];
		foreach (array_keys($byId) as $catId) {
			if (!isset($notBudgeted[$catId]) && self::envelopeOwner($catId, $month, $byId, $parents) !== null) {
				$members[$catId] = true;
			}
		}
		return $members;
	}

	/**
	 * The envelope a category's budget and spending belong to in $month: the
	 * nearest ancestor-or-self running one. Null when nothing in the ancestry
	 * does, so the row simply belongs to no envelope.
	 *
	 * @param array<int, Category> $byId
	 * @param array<int, int|null> $parents
	 */
	private static function envelopeOwner(int $catId, string $month, array $byId, array $parents): ?int {
		$cursor = $catId;
		for ($depth = 0; $cursor !== null && $depth < self::MAX_DEPTH; $depth++) {
			if (!isset($byId[$cursor])) {
				return null; // parent outside this list (e.g. shared)
			}

			// Tested on every ancestor, so a branch hidden from reports takes
			// its descendants with it — the Budget view drops an excluded node
			// and everything under it, and excluded_from_reports has no
			// cascade of its own the way BudgetScope gives the budget flag.
			if ($byId[$cursor]->getExcludedFromReports() ?? false) {
				return null;
			}

			if (self::envelopeRunsIn($byId[$cursor], $month)) {
				return $cursor;
			}
			$cursor = $parents[$cursor] ?? null;
		}
		return null;
	}

	/**
	 * Whether this category's own envelope is accruing in $month.
	 *
	 * Same conditions as isRolloverEligible(), except the anchor is compared
	 * against a chain month it may equal: an envelope starts accruing IN its
	 * anchor month, while eligibility is judged against a target month it has
	 * to precede.
	 */
	private static function envelopeRunsIn(Category $category, string $month): bool {
		$anchor = $category->getRolloverStart();

		return ($category->getBudgetRollover() ?? false)
			&& $anchor !== null
			&& $anchor <= $month
			&& ($category->getBudgetPeriod() ?? 'monthly') === 'monthly'
			&& $category->getType() === 'expense'
			&& !($category->getExcludedFromReports() ?? false)
			&& !($category->getExcludedFromBudget() ?? false);
	}

	/**
	 * Whether rollover applies to this category at all (v1: monthly-period
	 * expense categories with the flag and an anchor before the target).
	 *
	 * Checks the category's own flags only; getCarryovers() additionally drops
	 * the descendants of a category excluded from budgeting.
	 */
	public function isRolloverEligible(Category $category, string $targetMonth): bool {
		return ($category->getBudgetRollover() ?? false)
			&& $category->getRolloverStart() !== null
			&& $category->getRolloverStart() < $targetMonth
			&& ($category->getBudgetPeriod() ?? 'monthly') === 'monthly'
			&& $category->getType() === 'expense'
			&& !($category->getExcludedFromReports() ?? false)
			&& !($category->getExcludedFromBudget() ?? false);
	}

	/**
	 * Chain months: from $from (inclusive) through the month BEFORE $target,
	 * capped at MAX_CHAIN_MONTHS counting back from the target.
	 *
	 * @return string[] YYYY-MM ascending
	 */
	private function monthList(string $from, string $target): array {
		$start = \DateTime::createFromFormat('Y-m-d', $from . '-01');
		$end = \DateTime::createFromFormat('Y-m-d', $target . '-01');
		if ($start === false || $end === false || $start >= $end) {
			return [];
		}

		$floor = (clone $end)->modify('-' . self::MAX_CHAIN_MONTHS . ' months');
		if ($start < $floor) {
			$start = $floor;
		}

		$months = [];
		$cursor = clone $start;
		while ($cursor < $end) {
			$months[] = $cursor->format('Y-m');
			$cursor->modify('first day of next month');
		}
		return $months;
	}

	/**
	 * Manual/snapshot base budget for a chain month. A snapshot or category
	 * period other than monthly puts the month out of scope (base 0).
	 */
	private function resolveBase(Category $category, array $snapshots, string $month): float {
		// Most recent snapshot with effectiveFrom <= month
		$picked = null;
		foreach ($snapshots as $effectiveFrom => $snapshot) {
			if ($effectiveFrom > $month) {
				break;
			}
			$picked = $snapshot;
		}

		if ($picked !== null) {
			if (($picked['period'] ?? 'monthly') !== 'monthly') {
				return 0.0;
			}
			return (float)($picked['amount'] ?? 0);
		}

		return (float)($category->getBudgetAmount() ?? 0);
	}

	/**
	 * @return array<int, array<string, array{amount: float|null, period: string}>>
	 *                                                                              categoryId => effectiveFrom => snapshot, ascending by effectiveFrom
	 */
	private function loadSnapshots(string $userId, string $lastMonth): array {
		$byCategory = [];
		foreach ($this->budgetSnapshotMapper->findAll($userId) as $snapshot) {
			if ($snapshot->getEffectiveFrom() > $lastMonth) {
				continue;
			}
			$byCategory[$snapshot->getCategoryId()][$snapshot->getEffectiveFrom()] = [
				'amount' => $snapshot->getAmount(),
				'period' => $snapshot->getPeriod() ?? 'monthly',
			];
		}
		foreach ($byCategory as &$snapshots) {
			ksort($snapshots);
		}
		return $byCategory;
	}

	/**
	 * Spending (direct + split allocations) per category per chain month,
	 * net of refunds and of the other leg of a transfer filed under the same
	 * category, as the Budget page counts Spent: the envelope carries what
	 * the page showed as left. With the default start day this is two
	 * month-grouped queries; with a custom start day the rows come back
	 * per-day and are folded into the shifted period of each chain month.
	 *
	 * @param string[] $months ascending chain months
	 * @param int[]|null $visibleAccountIds accounts in scope (own + shared)
	 * @return array<int, array<string, float>> categoryId => month => spent
	 */
	private function loadSpending(string $userId, array $categoryIds, array $months, int $startDay, ?array $visibleAccountIds = null): array {
		$firstMonth = $months[0];
		$lastMonth = end($months);

		if ($startDay === 1) {
			$startDate = $firstMonth . '-01';
			$endDate = date('Y-m-t', strtotime($lastMonth . '-01'));

			[$direct, $splits] = $this->bucketSpending($userId, $startDate, $endDate, false, $visibleAccountIds);

			return $this->mergeSpending($categoryIds, $direct, $splits);
		}

		// Custom start day: budget month m spans [startDay of m, startDay of m+1)
		$ranges = [];
		foreach ($months as $month) {
			$ranges[$month] = BudgetPeriod::range($month, $startDay);
		}
		$startDate = $ranges[$firstMonth][0];
		$endDate = $ranges[$lastMonth][1];

		[$direct, $splits] = $this->bucketSpending($userId, $startDate, $endDate, true, $visibleAccountIds);

		$spent = [];
		foreach ([$direct, $splits] as $source) {
			foreach ($source as $catId => $byDay) {
				if (!in_array($catId, $categoryIds, true)) {
					continue;
				}
				foreach ($byDay as $day => $amount) {
					foreach ($ranges as $month => [$rangeStart, $rangeEnd]) {
						if ($day >= $rangeStart && $day <= $rangeEnd) {
							$spent[$catId][$month] = round(($spent[$catId][$month] ?? 0) + $amount, 2);
							break;
						}
					}
				}
			}
		}
		return $spent;
	}

	/**
	 * Both halves of the chain's spending (direct rows, split parts) per
	 * category per bucket, in the base currency when the accounts in view
	 * hold more than one, as the Budget page's Spent is
	 * (CategoryService::getAllCategorySpending()).
	 *
	 * @param int[]|null $visibleAccountIds
	 * @return array{0: array<int, array<string, float>>, 1: array<int, array<string, float>>}
	 */
	private function bucketSpending(string $userId, string $startDate, string $endDate, bool $byDay, ?array $visibleAccountIds): array {
		$direct = fn (?array $accountIds): array => $this->transactionMapper->getCategorySpendingByBucketBatch($userId, $startDate, $endDate, $byDay, $accountIds);
		$splits = fn (?array $accountIds): array => $this->splitMapper->getCategoryTotalsByBucket($userId, $startDate, $endDate, $byDay, $accountIds);
		if ($this->currencyTotals === null) {
			return [$direct($visibleAccountIds), $splits($visibleAccountIds)];
		}
		return [
			$this->currencyTotals->amountsInBase($userId, $visibleAccountIds, $direct),
			$this->currencyTotals->amountsInBase($userId, $visibleAccountIds, $splits),
		];
	}

	/**
	 * @return array<int, array<string, float>>
	 */
	private function mergeSpending(array $categoryIds, array $direct, array $splits): array {
		$spent = [];
		foreach ([$direct, $splits] as $source) {
			foreach ($source as $catId => $byMonth) {
				if (!in_array($catId, $categoryIds, true)) {
					continue;
				}
				foreach ($byMonth as $month => $amount) {
					$spent[$catId][$month] = round(($spent[$catId][$month] ?? 0) + $amount, 2);
				}
			}
		}
		return $spent;
	}

	/**
	 * The dates [start, end] (Y-m-d) budget month $month covers for this
	 * user: the calendar month, or with a custom start day the period
	 * containing $month's 15th (see BudgetPeriod).
	 *
	 * @return array{0: string, 1: string}
	 */
	public function budgetMonthRange(string $userId, string $month): array {
		return BudgetPeriod::range($month, $this->budgetStartDay($userId));
	}

	/**
	 * The budget month (Y-m) today falls in for this user. With a custom
	 * start day that can be the calendar month before or after this one.
	 */
	public function currentBudgetMonth(string $userId): string {
		return BudgetPeriod::monthContaining($this->getToday($userId), $this->budgetStartDay($userId));
	}

	/**
	 * Today (Y-m-d) on the user's calendar.
	 */
	public function today(string $userId): string {
		return $this->getToday($userId);
	}

	/**
	 * The user's budget start day (1-31); 1 means calendar months.
	 */
	public function budgetStartDay(string $userId): int {
		$value = $this->settingService->get($userId, 'budget_start_day');
		$startDay = $value !== null ? (int)$value : 1;
		return max(1, min(31, $startDay));
	}

	/**
	 * The day the months of the dashboard charts and the month-by-month
	 * reports start on: the budget start day when the user chose budget
	 * months for them in Settings, otherwise 1, calendar months (#457).
	 */
	public function reportMonthStartDay(string $userId): int {
		return $this->settingService->get($userId, self::REPORT_MONTHS_SETTING) === 'budget'
			? $this->budgetStartDay($userId)
			: 1;
	}

	/**
	 * Today (Y-m-d) on the user's calendar, not the server's: in Sydney the
	 * server is still on last month until mid-morning on the 1st, and the
	 * budget tile, alerts and budget status showed that month. Overridable
	 * in tests.
	 */
	protected function getToday(?string $userId = null): string {
		return $this->userClock?->today($userId) ?? date('Y-m-d');
	}
}
