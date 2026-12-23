<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\CombinedBudget;
use OCA\Budget\Db\CombinedBudgetMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Enum\Currency;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;

/**
 * Combined budgets (#503): one limit over any chosen expense categories,
 * each with its subcategories and counted once, and optionally only over
 * chosen accounts.
 *
 * They are an extra limit, so they add to no other budget total: Total
 * Budgeted, Ready to Assign, the budget report and the API's budget status
 * know nothing of them. Spending is measured by the query the category
 * budgets use, so a combined budget over one category spends what that
 * category's row spends.
 *
 * A combined budget is its owner's alone. Categories and accounts that are
 * deleted, or no longer shared with them, simply stop counting; a budget
 * whose chosen accounts are all gone counts nothing rather than everything.
 */
class CombinedBudgetService {
	public const PERIODS = ['weekly', 'monthly', 'quarterly', 'yearly'];

	public function __construct(
		private CombinedBudgetMapper $mapper,
		private CategoryMapper $categoryMapper,
		private TransactionMapper $transactionMapper,
		private GranularShareService $shareService,
		private BudgetCarryoverService $carryoverService,
		private CurrencyTotals $currencyTotals,
		private CurrencyConversionService $currencyConversion,
		private AccountMapper $accountMapper,
		private IL10N $l,
	) {
	}

	/**
	 * Every combined budget with its figures for budget month $month: its
	 * share of the month against the month's spending, as a category row,
	 * and for a quarterly or yearly one its period so far.
	 *
	 * @return list<array<string, mixed>>
	 */
	public function forMonth(string $userId, string $month): array {
		$budgets = $this->mapper->findAll($userId);
		if ($budgets === []) {
			return [];
		}
		$startDay = $this->carryoverService->budgetStartDay($userId);
		[$start, $end] = BudgetPeriod::range($month, $startDay);
		$categories = $this->visibleCategories($userId);
		$accountIds = $this->shareService->getVisibleAccountIds($userId);

		$rows = [];
		foreach ($budgets as $budget) {
			$members = self::members($budget, $categories);
			$period = (string)$budget->getPeriod();
			$amount = (string)$budget->getAmount();
			$budgeted = round((float)BudgetPeriod::totalFor([[$amount, $period]], 'monthly'), 2);
			$spent = $this->spent($userId, $budget, $members, $accountIds, $start, $end);

			$toDate = BudgetPeriod::toDateRange($period, $month, $startDay);
			$rows[] = [
				'id' => $budget->getId(),
				'name' => $budget->getName(),
				'amount' => MoneyCalculator::toFloat($amount),
				'period' => $period,
				'categoryIds' => array_values(array_intersect($budget->categoryIds(), array_keys($categories))),
				'accountIds' => self::accountsOf($budget, $accountIds),
				'categoryCount' => count($members),
				'budgeted' => $budgeted,
				'spent' => $spent,
				'remaining' => MoneyCalculator::toFloat(MoneyCalculator::subtract($budgeted, $spent)),
				'toDate' => $toDate === null ? null : [
					'startDate' => $toDate[0],
					'endDate' => $toDate[1],
					'spent' => $this->spent($userId, $budget, $members, $accountIds, $toDate[0], $toDate[1]),
				],
			];
		}
		return $rows;
	}

	/**
	 * What each combined budget has spent over its own current period, for
	 * the alerts.
	 *
	 * @param array<string, array{start: string, end: string}> $periodRanges
	 * @param int[]|null $visibleAccountIds
	 * @return list<array{id: int, name: string, amount: float, period: string, spent: float}>
	 */
	public function spentThisPeriod(string $userId, array $periodRanges, ?array $visibleAccountIds): array {
		$budgets = $this->mapper->findAll($userId);
		if ($budgets === []) {
			return [];
		}
		$categories = $this->visibleCategories($userId);
		$visibleAccountIds ??= $this->shareService->getVisibleAccountIds($userId);
		$rows = [];
		foreach ($budgets as $budget) {
			$range = $periodRanges[$budget->getPeriod()] ?? null;
			if ($range === null) {
				continue;
			}
			$rows[] = [
				'id' => $budget->getId(),
				'name' => $budget->getName(),
				'amount' => MoneyCalculator::toFloat((string)$budget->getAmount()),
				'period' => $budget->getPeriod(),
				'spent' => $this->spent($userId, $budget, self::members($budget, $categories), $visibleAccountIds, $range['start'], $range['end']),
			];
		}
		return $rows;
	}

	/**
	 * @param array<int|string> $categoryIds
	 * @param array<int|string>|null $accountIds
	 * @throws \InvalidArgumentException
	 */
	public function create(string $userId, string $name, float $amount, string $period, array $categoryIds, ?array $accountIds): CombinedBudget {
		$budget = new CombinedBudget();
		$budget->setUserId($userId);
		$budget->setCreatedAt(date('Y-m-d H:i:s'));
		$this->fill($budget, $userId, $name, $amount, $period, $categoryIds, $accountIds);
		return $this->mapper->insert($budget);
	}

	/**
	 * @param array<int|string> $categoryIds
	 * @param array<int|string>|null $accountIds
	 * @throws \InvalidArgumentException|DoesNotExistException
	 */
	public function update(string $userId, int $id, string $name, float $amount, string $period, array $categoryIds, ?array $accountIds): CombinedBudget {
		$budget = $this->mapper->find($id, $userId);
		$this->fill($budget, $userId, $name, $amount, $period, $categoryIds, $accountIds);
		return $this->mapper->update($budget);
	}

	/** @throws DoesNotExistException */
	public function delete(string $userId, int $id): void {
		$this->mapper->delete($this->mapper->find($id, $userId));
	}

	private function fill(CombinedBudget $budget, string $userId, string $name, float $amount, string $period, array $categoryIds, ?array $accountIds): void {
		$name = trim($name);
		if ($name === '' || mb_strlen($name) > 255) {
			throw new \InvalidArgumentException($this->l->t('Enter a name for the budget'));
		}
		$decimals = Currency::decimalsFor($this->currencyConversion->getBaseCurrency($userId));
		$rounded = is_finite($amount) ? MoneyCalculator::add('0', round($amount, $decimals), 8) : '0';
		if (MoneyCalculator::compare($rounded, '0', 8) <= 0 || MoneyCalculator::compare($rounded, '999999999999', 8) > 0) {
			throw new \InvalidArgumentException($this->l->t('Enter an amount above zero'));
		}
		if (!in_array($period, self::PERIODS, true)) {
			throw new \InvalidArgumentException($this->l->t('Choose how often the budget starts again'));
		}

		// Only what the user can see, and only spending
		$categories = $this->visibleCategories($userId);
		$categoryIds = array_values(array_filter(
			self::ints($categoryIds),
			static fn (int $id): bool => isset($categories[$id]) && $categories[$id]->getType() !== 'income'
		));
		if ($categoryIds === []) {
			throw new \InvalidArgumentException($this->l->t('Choose at least one expense category'));
		}
		if ($accountIds !== null) {
			$accountIds = array_values(array_intersect(self::ints($accountIds), $this->shareService->getVisibleAccountIds($userId)));
			if ($accountIds === []) {
				throw new \InvalidArgumentException($this->l->t('Choose at least one account, or count all of them'));
			}
			// Nothing in an account left out of reports is ever spending. One
			// chosen before it was left out may stay: it counts nothing.
			foreach ($this->accountMapper->findByIds(array_values(array_diff($accountIds, $budget->accountIds() ?? []))) as $account) {
				if ($account->getExcludedFromReports()) {
					throw new \InvalidArgumentException($this->l->t('%s is left out of reports, so its spending can\'t be counted. Choose another account.', [$account->getName()]));
				}
			}
		}

		$budget->setName($name);
		$budget->setAmount($rounded);
		$budget->setPeriod($period);
		$budget->setIds($categoryIds, $accountIds);
		$budget->setUpdatedAt(date('Y-m-d H:i:s'));
	}

	/** @return int[] */
	private static function ints(array $ids): array {
		return array_values(array_unique(array_map('intval', array_filter($ids, 'is_numeric'))));
	}

	/** @return array<int, Category> own categories and those shared with the user */
	private function visibleCategories(string $userId): array {
		$ids = $this->shareService->getVisibleCategoryIds($userId);
		$categories = [];
		foreach ($ids === [] ? [] : $this->categoryMapper->findByIdsUnscoped($ids) as $category) {
			$categories[$category->getId()] = $category;
		}
		return $categories;
	}

	/**
	 * The chosen categories with everything under them, each once. What the
	 * Budget page hides doesn't count here either: branches kept out of
	 * budgeting or reports, and income.
	 *
	 * @param array<int, Category> $categories
	 * @return int[]
	 */
	private static function members(CombinedBudget $budget, array $categories): array {
		$list = array_values($categories);
		$outOfScope = BudgetScope::excludedCategoryIds($list) + BudgetScope::reportExcludedIds($list);
		$children = [];
		foreach ($list as $category) {
			if ($category->getParentId() !== null) {
				$children[$category->getParentId()][] = $category->getId();
			}
		}
		$members = [];
		$stack = $budget->categoryIds();
		while ($stack !== []) {
			$id = array_pop($stack);
			if (isset($members[$id]) || isset($outOfScope[$id]) || !isset($categories[$id]) || $categories[$id]->getType() === 'income') {
				continue;
			}
			$members[$id] = true;
			array_push($stack, ...($children[$id] ?? []));
		}
		return array_keys($members);
	}

	/**
	 * @param int[] $visible
	 * @return int[]|null
	 */
	private static function accountsOf(CombinedBudget $budget, array $visible): ?array {
		$chosen = $budget->accountIds();
		return $chosen === null ? null : array_values(array_intersect($chosen, $visible));
	}

	/**
	 * Net spending over the budget's categories and accounts, in the base
	 * currency when the user's accounts hold more than one (all of them, not
	 * just the chosen ones: the amount was typed in that currency). An
	 * account chosen by name counts even when it is left out of the category
	 * budgets.
	 *
	 * @param int[] $members
	 * @param int[] $visibleAccountIds
	 */
	private function spent(string $userId, CombinedBudget $budget, array $members, array $visibleAccountIds, string $start, string $end): float {
		$chosen = self::accountsOf($budget, $visibleAccountIds);
		if ($members === [] || $chosen === [] || $visibleAccountIds === []) {
			return 0.0;
		}
		$query = function (?array $accountIds) use ($userId, $members, $start, $end, $chosen, $visibleAccountIds): array {
			$accountIds ??= $visibleAccountIds;
			if ($chosen !== null) {
				$accountIds = array_values(array_intersect($accountIds, $chosen));
				if ($accountIds === []) {
					return []; // an empty list would mean every account
				}
			}
			return $this->transactionMapper->getCategorySpendingBatch(
				$members, $start, $end, 'debit', userId: $userId, visibleAccountIds: $accountIds, forBudget: $chosen === null
			);
		};
		return MoneyCalculator::toFloat(MoneyCalculator::sum(
			array_values($this->currencyTotals->amountsInBase($userId, $visibleAccountIds, $query)), 8
		));
	}
}
