<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Service\Report\ReportAggregator;
use OCA\Budget\Service\Report\ReportCalculator;
use OCA\Budget\Service\Report\ReportExporter;
use OCA\Budget\Service\Report\TagReportService;

/**
 * Orchestrates report generation by delegating to specialized services.
 */
class ReportService {
	private ReportCalculator $calculator;
	private ReportAggregator $aggregator;
	private ReportExporter $exporter;
	private TagReportService $tagReportService;
	private AmountColours $amountColours;

	public function __construct(
		ReportCalculator $calculator,
		ReportAggregator $aggregator,
		ReportExporter $exporter,
		TagReportService $tagReportService,
		AmountColours $amountColours,
		private ?BudgetCarryoverService $carryoverService = null,
		private ?CurrencyTotals $currencyTotals = null,
	) {
		$this->calculator = $calculator;
		$this->aggregator = $aggregator;
		$this->exporter = $exporter;
		$this->tagReportService = $tagReportService;
		$this->amountColours = $amountColours;
	}

	/**
	 * The day the months of the month-by-month figures start on: 1 for
	 * calendar months, or the budget start day when the user chose budget
	 * months for the charts and reports (#457).
	 */
	private function monthStartDay(string $userId): int {
		return $this->carryoverService?->reportMonthStartDay($userId) ?? 1;
	}

	/**
	 * The report with the currency its money is in, for the page to label it
	 * with: a report on a euro account is in euros, not the base currency.
	 * Left out when that can't be told.
	 *
	 * @param int[]|null $visibleAccountIds
	 */
	private function withCurrency(array $report, string $userId, ?int $accountId, ?array $visibleAccountIds): array {
		$currency = $this->currencyTotals?->reportCurrency($userId, $accountId, $visibleAccountIds);
		return $currency === null ? $report : $report + ['currency' => $currency];
	}

	/**
	 * Generate a comprehensive financial summary.
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions
	 */
	public function generateSummary(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		array $tagIds = [],
		bool $includeUntagged = true,
		array $visibleAccountIds = [],
	): array {
		return $this->withCurrency($this->aggregator->generateSummary(
			$userId,
			$accountId,
			$startDate,
			$endDate,
			$tagIds,
			$includeUntagged,
			$visibleAccountIds,
			$this->monthStartDay($userId)
		), $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Generate summary with comparison to previous period.
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions
	 */
	public function generateSummaryWithComparison(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		array $tagIds = [],
		bool $includeUntagged = true,
		array $visibleAccountIds = [],
	): array {
		return $this->withCurrency($this->aggregator->generateSummaryWithComparison(
			$userId,
			$accountId,
			$startDate,
			$endDate,
			$tagIds,
			$includeUntagged,
			$visibleAccountIds,
			$this->monthStartDay($userId)
		), $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Generate a spending report grouped by the specified dimension.
	 *
	 * Every grouping reads the same rows — excluded-from-reports and muted
	 * categories are dropped in SQL by the mapper's report scope, split parts
	 * included (#219) — so the groupings that cover every transaction
	 * (category, month, account) total the same for one period. Vendor lists
	 * the largest named vendors and tag only tagged transactions, so those
	 * two can total less.
	 *
	 * @param int|null $tagSetId Tag set ID when groupBy='tag'
	 * @param int|null $categoryId Category filter when groupBy='tag'
	 * @param int[] $tagIds Tag filter (OR logic) for the category and vendor groupings
	 * @param bool $includeUntagged Include untagged transactions
	 */
	public function getSpendingReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		string $groupBy = 'category',
		?int $tagSetId = null,
		?int $categoryId = null,
		?array $visibleAccountIds = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		$report = [
			'period' => [
				'startDate' => $startDate,
				'endDate' => $endDate
			],
			'groupBy' => $groupBy,
			'data' => [],
			'totals' => [
				'amount' => 0,
				'transactions' => 0
			]
		];

		$report['data'] = match ($groupBy) {
			'category' => $this->calculator->getSpendingByCategory($userId, $accountId, $startDate, $endDate, $visibleAccountIds, $tagIds, $includeUntagged),
			'month' => $this->calculator->getSpendingByMonth($userId, $accountId, $startDate, $endDate, $visibleAccountIds),
			'vendor' => $this->calculator->getSpendingByVendor($userId, $accountId, $startDate, $endDate, $visibleAccountIds, $tagIds, $includeUntagged),
			'account' => $this->calculator->getSpendingByAccount($userId, $startDate, $endDate, $visibleAccountIds, $accountId),
			'tag' => $tagSetId !== null
				? $this->calculator->getSpendingByTag($userId, $tagSetId, $startDate, $endDate, $accountId, $categoryId, $visibleAccountIds)
				: [],
			default => [],
		};

		if ($groupBy === 'tag' && $tagSetId !== null) {
			$report['tagSetId'] = $tagSetId;
		}

		$report['totals'] = $this->calculator->calculateTotals($report['data']);

		return $this->withCurrency($report, $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Generate an income report grouped by the specified dimension.
	 * @param int|null $tagSetId Tag set ID when groupBy='tag'
	 * @param int|null $categoryId Category filter when groupBy='tag'
	 * @param int[] $tagIds Tag filter (OR logic) for the category grouping
	 * @param bool $includeUntagged Include untagged transactions
	 */
	public function getIncomeReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		string $groupBy = 'month',
		?int $tagSetId = null,
		?int $categoryId = null,
		?array $visibleAccountIds = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		$report = [
			'period' => [
				'startDate' => $startDate,
				'endDate' => $endDate
			],
			'groupBy' => $groupBy,
			'data' => [],
			'totals' => [
				'amount' => 0,
				'transactions' => 0
			]
		];

		$report['data'] = match ($groupBy) {
			'category' => $this->calculator->getIncomeByCategory($userId, $accountId, $startDate, $endDate, $visibleAccountIds, $tagIds, $includeUntagged),
			'month' => $this->calculator->getIncomeByMonth($userId, $accountId, $startDate, $endDate, $visibleAccountIds),
			'source' => $this->calculator->getIncomeBySource($userId, $accountId, $startDate, $endDate, $visibleAccountIds),
			'tag' => $tagSetId !== null
				? $this->calculator->getIncomeByTag($userId, $tagSetId, $startDate, $endDate, $accountId, $categoryId, $visibleAccountIds)
				: [],
			default => [],
		};

		if ($groupBy === 'tag' && $tagSetId !== null) {
			$report['tagSetId'] = $tagSetId;
		}

		$report['totals'] = $this->calculator->calculateTotals($report['data']);

		return $this->withCurrency($report, $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Income and expenses side by side, each broken down by category, for the
	 * year-end job of showing what came in and what went out (#344).
	 *
	 * Both halves come from the category reports, so the report scope they
	 * share (excluded and muted categories, transfers in the all-accounts
	 * view) holds here too.
	 *
	 * @param int[]|null $visibleAccountIds
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @return array{period: array{startDate: string, endDate: string}, currency?: string, income: array, expenses: array, totals: array{income: float, expenses: float, net: float}}
	 */
	public function getIncomeExpenseReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?array $visibleAccountIds = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		$income = $this->getIncomeReport($userId, $startDate, $endDate, $accountId, 'category', null, null, $visibleAccountIds, $tagIds, $includeUntagged);
		$expenses = $this->getSpendingReport($userId, $startDate, $endDate, $accountId, 'category', null, null, $visibleAccountIds, $tagIds, $includeUntagged);

		$totalIncome = (float)($income['totals']['amount'] ?? 0);
		$totalExpenses = (float)($expenses['totals']['amount'] ?? 0);
		// Through MoneyCalculator, never a float subtraction (#274)
		$net = MoneyCalculator::toFloat(MoneyCalculator::subtract($totalIncome, $totalExpenses, 8));

		return $this->withCurrency([
			'period' => [
				'startDate' => $startDate,
				'endDate' => $endDate,
			],
			'income' => $income,
			'expenses' => $expenses,
			'totals' => [
				'income' => $totalIncome,
				'expenses' => $totalExpenses,
				'net' => $net,
			],
		], $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Generate a budget report with category-by-category breakdown.
	 */
	public function getBudgetReport(string $userId, string $startDate, string $endDate, ?int $accountId = null, ?array $visibleAccountIds = null, ?string $snapshotMonth = null): array {
		return $this->aggregator->getBudgetReport($userId, $startDate, $endDate, $accountId, $visibleAccountIds, $snapshotMonth);
	}

	/**
	 * Generate a cash flow report by month.
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions
	 */
	public function getCashFlowReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		array $tagIds = [],
		bool $includeUntagged = true,
		?array $visibleAccountIds = null,
	): array {
		return $this->withCurrency($this->aggregator->getCashFlowReport(
			$userId,
			$accountId,
			$startDate,
			$endDate,
			$tagIds,
			$includeUntagged,
			$visibleAccountIds,
			$this->monthStartDay($userId)
		), $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Get tag dimensions for spending across categories.
	 */
	public function getTagDimensions(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?int $categoryId = null,
		?array $visibleAccountIds = null,
	): array {
		return $this->aggregator->getTagDimensions(
			$userId,
			$startDate,
			$endDate,
			$accountId,
			$categoryId,
			$visibleAccountIds
		);
	}

	/**
	 * Get tag combination report.
	 */
	public function getTagCombinationReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?int $categoryId = null,
		int $minCombinationSize = 2,
		int $limit = 50,
		?array $visibleAccountIds = null,
	): array {
		return $this->tagReportService->getTagCombinationReport(
			$userId,
			$startDate,
			$endDate,
			$accountId,
			$categoryId,
			$minCombinationSize,
			$limit,
			$visibleAccountIds
		);
	}

	/**
	 * Get cross-tabulation (pivot table) of two tag sets.
	 */
	public function getTagCrossTabulation(
		string $userId,
		int $tagSetId1,
		int $tagSetId2,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?int $categoryId = null,
		?array $visibleAccountIds = null,
	): array {
		return $this->tagReportService->getCrossTabulation(
			$userId,
			$tagSetId1,
			$tagSetId2,
			$startDate,
			$endDate,
			$accountId,
			$categoryId,
			$visibleAccountIds
		);
	}

	/**
	 * Get monthly trend for specific tags.
	 */
	public function getTagTrendReport(
		string $userId,
		array $tagIds,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?array $visibleAccountIds = null,
	): array {
		return $this->tagReportService->getTagTrendReport(
			$userId,
			$tagIds,
			$startDate,
			$endDate,
			$accountId,
			$visibleAccountIds
		);
	}

	/**
	 * Get spending breakdown by a specific tag set.
	 */
	public function getTagSetBreakdown(
		string $userId,
		int $tagSetId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?int $categoryId = null,
		?array $visibleAccountIds = null,
	): array {
		return $this->tagReportService->getTagSetBreakdown(
			$userId,
			$tagSetId,
			$startDate,
			$endDate,
			$accountId,
			$categoryId,
			$visibleAccountIds
		);
	}

	/**
	 * Category-by-month matrix report (#288): one signed-net row per category
	 * (alphabetical or by total, parents summing their children) with a column
	 * per month and an overall total.
	 *
	 * @param string $sort 'alpha' or 'total'
	 * @param int[]|null $visibleAccountIds
	 */
	public function getCategoryMonthlyReport(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		string $sort = 'alpha',
		?array $visibleAccountIds = null,
	): array {
		return $this->withCurrency($this->aggregator->getCategoryMonthlyReport(
			$userId,
			$startDate,
			$endDate,
			$accountId,
			$sort,
			$visibleAccountIds ?? [],
			$this->monthStartDay($userId)
		), $userId, $accountId, $visibleAccountIds);
	}

	/**
	 * Export a report to the specified format.
	 *
	 * @param string $userId User ID
	 * @param string $type Report type (summary, spending, income, cashflow, budget)
	 * @param string $format Export format (csv, json, pdf)
	 * @param int|null $accountId Optional account filter
	 * @param string $startDate Start date
	 * @param string $endDate End date
	 * @param string|null $lang Language for the labels; null resolves to the
	 *                          session user's. A background job has no session
	 *                          and names the recipient's instead (#377).
	 * @param int[] $tagIds Tag filter (OR logic), for the reports that take one
	 * @param bool $includeUntagged Include untagged transactions
	 * @return array{stream: string, contentType: string, filename: string}
	 */
	public function exportReport(
		string $userId,
		string $type,
		string $format,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?array $visibleAccountIds = null,
		?string $lang = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		// Generate the report data
		$data = match ($type) {
			'summary' => $this->generateSummaryWithComparison($userId, $startDate, $endDate, $accountId, $tagIds, $includeUntagged, $visibleAccountIds ?? []),
			'spending' => $this->getSpendingReport($userId, $startDate, $endDate, $accountId, visibleAccountIds: $visibleAccountIds, tagIds: $tagIds, includeUntagged: $includeUntagged),
			'income' => $this->getIncomeReport($userId, $startDate, $endDate, $accountId, visibleAccountIds: $visibleAccountIds),
			'cashflow' => $this->getCashFlowReport($userId, $startDate, $endDate, $accountId, $tagIds, $includeUntagged, $visibleAccountIds),
			'budget' => $this->getBudgetReport($userId, $startDate, $endDate, $accountId, $visibleAccountIds),
			'category-monthly' => $this->getCategoryMonthlyReport($userId, $startDate, $endDate, $accountId, 'alpha', $visibleAccountIds),
			'income-expense' => $this->getIncomeExpenseReport($userId, $startDate, $endDate, $accountId, $visibleAccountIds, $tagIds, $includeUntagged),
			default => throw new \InvalidArgumentException('Unknown report type: ' . $type),
		};

		// The PDF draws negative amounts in the user's own colour (#432). Every
		// export, interactive or scheduled, comes through here.
		return $this->exporter->export($data, $type, $format, $lang, $this->amountColours->pdfNegativeRgbForUser($userId));
	}
}
