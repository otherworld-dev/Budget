<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\RecurringIncome;
use OCP\IL10N;

/**
 * The year plan (#507): what a year's budget months are expected to bring in
 * and cost, month by month, and what that leaves.
 *
 * Bills and recurring income are in the month they fall due, from the Bills
 * Calendar's own schedule (RecurringBudgetService::occurrencesBetween()).
 * Budgets are for the rest: a budget the user set covers the bills of its
 * whole branch, as on the Budget page, so only what the year's bills leave of
 * it is added, spread over the year as the budget is. A bill is therefore
 * never counted both as itself and inside its category's budget: a budget of
 * 100 a month with a yearly bill of 240 costs 1,200 in the year, 80 every
 * month and 240 more in the month the bill is due. With bills on top of the
 * budgets, a budget has no bills in it and is added as it is, and a month
 * that has closed has what its bills took, as on the Budget page.
 *
 * It is a plan, so nothing else here looks at what was spent, and nothing at
 * what was carried over.
 * Everything is in the base currency.
 */
class YearPlanService {
	private const SCALE = 8;

	public function __construct(
		private RecurringBudgetService $recurring,
		private CategoryMapper $categoryMapper,
		private BudgetSnapshotMapper $snapshotMapper,
		private AccountMapper $accountMapper,
		private CurrencyConversionService $currencyConversion,
		private BudgetCarryoverService $carryover,
		private IL10N $l,
	) {
	}

	/**
	 * Each section's rows are categories, with twelve amounts and what they
	 * are made of: the bills or income due, and the budget for the rest.
	 *
	 * @return array{
	 *     year: int, currency: string, months: list<string>,
	 *     income: array{rows: list<array<string, mixed>>, totals: list<float>, total: float},
	 *     costs: array{rows: list<array<string, mixed>>, totals: list<float>, total: float},
	 *     result: list<float>, resultTotal: float
	 * }
	 */
	public function forYear(string $userId, int $year): array {
		$months = array_map(static fn (int $m): string => sprintf('%04d-%02d', $year, $m), range(1, 12));
		$categories = [];
		foreach ($this->categoryMapper->findAll($userId) as $category) {
			$categories[$category->getId()] = $category;
		}

		$due = $this->dueByCategory($userId, $months, $categories);
		$budgets = $this->budgetsByCategory($userId, $months, $categories, $due);

		$income = $this->section('income', $categories, $due['income'], $budgets);
		$costs = $this->section('expense', $categories, $due['expense'], $budgets);
		$result = [];
		foreach (array_keys($months) as $i) {
			$result[$i] = self::money(MoneyCalculator::subtract($income['totals'][$i], $costs['totals'][$i], self::SCALE));
		}

		return [
			'year' => $year,
			'currency' => $this->currencyConversion->getBaseCurrency($userId),
			'months' => $months,
			'income' => $income,
			'costs' => $costs,
			'result' => $result,
			'resultTotal' => self::money(MoneyCalculator::sum($result, self::SCALE)),
		];
	}

	/**
	 * What falls due in each budget month, by category (0 for none).
	 *
	 * @param list<string> $months
	 * @param array<int, Category> $categories
	 * @return array{income: array<int, array<int, string>>, expense: array<int, array<int, string>>} categoryId => month index => amount
	 */
	private function dueByCategory(string $userId, array $months, array $categories): array {
		$startDay = $this->carryover->budgetStartDay($userId);
		[$from] = BudgetPeriod::range($months[0], $startDay);
		[, $to] = BudgetPeriod::range($months[11], $startDay);
		$occurrences = $this->recurring->occurrencesBetween($userId, $from, $to);

		$accountIds = [];
		foreach ($occurrences as $occurrence) {
			$accountIds[(int)$occurrence['item']->getAccountId()] = true;
		}
		unset($accountIds[0]);
		$currencies = [];
		foreach ($accountIds === [] ? [] : $this->accountMapper->findByIds(array_keys($accountIds)) as $account) {
			$currencies[$account->getId()] = (string)$account->getCurrency();
		}

		$taken = [];
		if ($this->recurring->isOnTop($userId)) {
			$closed = array_values(array_filter($months, fn (string $month): bool => $this->recurring->isClosed($userId, $month)));
			$taken = $this->recurring->billsTaken($userId, $closed) + array_fill_keys($closed, []);
		}
		$monthIndex = array_flip($months);
		$outOfReports = BudgetScope::reportExcludedIds(array_values($categories));
		$due = ['income' => [], 'expense' => []];
		foreach ($occurrences as $occurrence) {
			$month = BudgetPeriod::monthContaining($occurrence['date'], $startDay);
			$i = $monthIndex[$month] ?? null;
			if ($i === null) {
				continue;
			}
			$section = $occurrence['item'] instanceof RecurringIncome ? 'income' : 'expense';
			$currency = $currencies[(int)$occurrence['item']->getAccountId()] ?? '';
			foreach ($occurrence['parts'] as [$catId, $amount]) {
				if (isset($outOfReports[$catId]) || ($section === 'expense' && isset($taken[$month], $categories[$catId]))) {
					continue;
				}
				// A category shared with the user is budgeted by its owner,
				// but a bill of this user's in it is still theirs to pay
				$key = isset($categories[$catId]) ? $catId : 0;
				$inBase = $currency === '' ? $amount : $this->currencyConversion->convertToBaseFloat($amount, $currency, $userId);
				$due[$section][$key][$i] = MoneyCalculator::add($due[$section][$key][$i] ?? '0', $inBase, self::SCALE);
			}
		}
		foreach ($taken as $month => $amounts) {
			foreach (array_diff_key(array_intersect_key($amounts, $categories), $outOfReports) as $catId => $amount) {
				$due['expense'][$catId][$monthIndex[$month]] = MoneyCalculator::add($amount, '0', self::SCALE);
			}
		}
		return $due;
	}

	/**
	 * What each budget adds to each month beside the bills it covers.
	 *
	 * @param list<string> $months
	 * @param array<int, Category> $categories
	 * @param array{income: array<int, array<int, string>>, expense: array<int, array<int, string>>} $due
	 * @return array<int, array<int, string>> categoryId => month index => amount
	 */
	private function budgetsByCategory(string $userId, array $months, array $categories, array $due): array {
		$list = array_values($categories);
		$left = BudgetScope::excludedCategoryIds($list) + BudgetScope::reportExcludedIds($list);

		$shares = [];
		foreach ($months as $i => $month) {
			$overrides = $this->snapshotMapper->findEffectiveBatch($userId, $month);
			foreach ($categories as $id => $category) {
				if (isset($left[$id])) {
					continue;
				}
				$amount = (float)(isset($overrides[$id]) ? $overrides[$id]['amount'] : $category->getBudgetAmount());
				if ($amount > 0) {
					$period = ($overrides[$id]['period'] ?? $category->getBudgetPeriod()) ?: 'monthly';
					$shares[$id][$i] = BudgetPeriod::shareOf($amount, $period, '1');
				}
			}
		}
		if ($this->recurring->isOnTop($userId)) {
			return $shares;
		}

		$branches = BudgetScope::spendingBranches($list, array_fill_keys(array_keys($shares), true));
		$rest = [];
		foreach ($shares as $id => $byMonth) {
			$section = $categories[$id]->getType() === 'income' ? 'income' : 'expense';
			$covered = [];
			foreach ($branches[$id] ?? [$id] as $memberId) {
				array_push($covered, ...array_values($due[$section][$memberId] ?? []));
			}
			$total = MoneyCalculator::sum($byMonth, self::SCALE);
			$remaining = MoneyCalculator::subtract($total, MoneyCalculator::sum($covered, self::SCALE), self::SCALE);
			if (MoneyCalculator::compare($remaining, '0', self::SCALE) <= 0) {
				continue; // the bills take all of it
			}
			foreach ($byMonth as $i => $share) {
				$rest[$id][$i] = MoneyCalculator::divide(MoneyCalculator::multiply($share, $remaining, self::SCALE), $total, self::SCALE);
			}
		}
		return $rest;
	}

	/**
	 * @param array<int, Category> $categories
	 * @param array<int, array<int, string>> $due
	 * @param array<int, array<int, string>> $budgets
	 * @return array{rows: list<array<string, mixed>>, totals: list<float>, total: float}
	 */
	private function section(string $type, array $categories, array $due, array $budgets): array {
		$budgets = array_filter(
			$budgets,
			static fn (int $id): bool => ($categories[$id]->getType() === 'income') === ($type === 'income'),
			ARRAY_FILTER_USE_KEY
		);
		$rows = [];
		foreach (array_keys($due + $budgets) as $id) {
			$row = ['categoryId' => $id ?: null, 'name' => $id === 0 ? $this->l->t('Other') : $this->nameOf($categories, $id)];
			foreach (range(0, 11) as $i) {
				$row['due'][] = self::money($due[$id][$i] ?? '0');
				$row['budget'][] = self::money($budgets[$id][$i] ?? '0');
				$row['amounts'][] = self::money(MoneyCalculator::add($row['due'][$i], $row['budget'][$i], self::SCALE));
			}
			$row['total'] = self::money(MoneyCalculator::sum($row['amounts'], self::SCALE));
			$rows[] = $row;
		}
		usort($rows, static fn (array $a, array $b): int => [$a['categoryId'] === null, mb_strtolower($a['name'])] <=> [$b['categoryId'] === null, mb_strtolower($b['name'])]);

		$totals = [];
		foreach (range(0, 11) as $i) {
			$totals[] = self::money(MoneyCalculator::sum(array_map(static fn (array $row): float => $row['amounts'][$i], $rows), self::SCALE));
		}
		return ['rows' => $rows, 'totals' => $totals, 'total' => self::money(MoneyCalculator::sum($totals, self::SCALE))];
	}

	/**
	 * A subcategory under its parent's name, so the two sort together.
	 *
	 * @param array<int, Category> $categories
	 */
	private function nameOf(array $categories, int $id): string {
		$name = (string)$categories[$id]->getName();
		$parent = $categories[$categories[$id]->getParentId() ?? 0] ?? null;
		return $parent === null ? $name : $parent->getName() . ' / ' . $name;
	}

	/** Pennies, so the rows, the totals and the result add up as shown. */
	private static function money(string|float $amount): float {
		return round((float)$amount, 2);
	}
}
