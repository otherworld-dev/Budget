<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Service\AmountColours;
use OCA\Budget\Service\BudgetCarryoverService;
use OCA\Budget\Service\Report\ReportAggregator;
use OCA\Budget\Service\Report\ReportCalculator;
use OCA\Budget\Service\Report\ReportExporter;
use OCA\Budget\Service\Report\TagReportService;
use OCA\Budget\Service\ReportService;
use PHPUnit\Framework\TestCase;

class ReportServiceTest extends TestCase {
	private ReportService $service;
	private ReportCalculator $calculator;
	private ReportAggregator $aggregator;
	private ReportExporter $exporter;
	private TagReportService $tagReportService;
	private AmountColours $amountColours;
	/** @var array<string, array{0: int, 1: int, 2: int}> negative colour by user; others get the default red */
	private array $negativeColours = [];

	protected function setUp(): void {
		$this->calculator = $this->createMock(ReportCalculator::class);
		$this->aggregator = $this->createMock(ReportAggregator::class);
		$this->exporter = $this->createMock(ReportExporter::class);
		$this->tagReportService = $this->createMock(TagReportService::class);
		$this->amountColours = $this->createMock(AmountColours::class);
		$this->amountColours->method('pdfNegativeRgbForUser')
			->willReturnCallback(fn (string $userId) => $this->negativeColours[$userId] ?? [200, 0, 0]);

		$this->service = new ReportService(
			$this->calculator,
			$this->aggregator,
			$this->exporter,
			$this->tagReportService,
			$this->amountColours
		);
	}

	// ===== one report scope for every grouping (#219) =====

	/**
	 * Excluded categories are dropped by the mapper's SQL choke point for
	 * every grouping; the service must pass the category rows through as
	 * they come rather than filter them again in PHP (per-consumer filtering
	 * is what drifted in #219).
	 */
	public function testSpendingByCategoryPassesTheMapperRowsThrough(): void {
		$rows = [
			['id' => 3, 'name' => 'Food', 'total' => 60.0, 'count' => 2],
			['id' => 4, 'name' => 'Rent', 'total' => 800.0, 'count' => 1],
		];
		$this->calculator->method('getSpendingByCategory')->willReturn($rows);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 860.0, 'transactions' => 3]);

		$report = $this->service->getSpendingReport('user1', '2026-01-01', '2026-01-31');

		$this->assertSame($rows, $report['data']);
	}

	public function testSpendingByAccountHonoursTheSelectedAccount(): void {
		$this->calculator->expects($this->once())->method('getSpendingByAccount')
			->with('user1', '2026-01-01', '2026-01-31', [5, 6], 5)
			->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0.0, 'transactions' => 0]);

		$this->service->getSpendingReport('user1', '2026-01-01', '2026-01-31', 5, 'account', null, null, [5, 6]);
	}

	// ===== generateSummary =====

	public function testGenerateSummaryDelegatesToAggregator(): void {
		$expected = ['totals' => ['totalIncome' => 5000.0]];
		$this->aggregator->expects($this->once())->method('generateSummary')
			->with('user1', null, '2025-01-01', '2025-12-31', [], true)
			->willReturn($expected);

		$result = $this->service->generateSummary('user1', '2025-01-01', '2025-12-31');
		$this->assertSame($expected, $result);
	}

	public function testGenerateSummaryWithFilters(): void {
		$this->aggregator->expects($this->once())->method('generateSummary')
			->with('user1', 5, '2025-01-01', '2025-06-30', [1, 2], false);

		$this->service->generateSummary('user1', '2025-01-01', '2025-06-30', 5, [1, 2], false);
	}

	// ===== generateSummaryWithComparison =====

	public function testGenerateSummaryWithComparisonDelegates(): void {
		$this->aggregator->expects($this->once())->method('generateSummaryWithComparison')
			->with('user1', null, '2025-01-01', '2025-12-31', [], true);

		$this->service->generateSummaryWithComparison('user1', '2025-01-01', '2025-12-31');
	}

	// ===== getSpendingReport =====

	public function testGetSpendingReportByCategory(): void {
		$data = [['name' => 'Food', 'total' => 500.0, 'count' => 20]];
		$this->calculator->expects($this->once())->method('getSpendingByCategory')
			->with('user1', null, '2025-01-01', '2025-12-31')
			->willReturn($data);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 500.0, 'transactions' => 20]);

		$result = $this->service->getSpendingReport('user1', '2025-01-01', '2025-12-31');

		$this->assertEquals('category', $result['groupBy']);
		$this->assertCount(1, $result['data']);
		$this->assertEquals(500.0, $result['totals']['amount']);
	}

	public function testGetSpendingReportByMonth(): void {
		$this->calculator->expects($this->once())->method('getSpendingByMonth')
			->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$result = $this->service->getSpendingReport('user1', '2025-01-01', '2025-12-31', null, 'month');
		$this->assertEquals('month', $result['groupBy']);
	}

	public function testGetSpendingReportByVendor(): void {
		$this->calculator->expects($this->once())->method('getSpendingByVendor')->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$this->service->getSpendingReport('user1', '2025-01-01', '2025-12-31', null, 'vendor');
	}

	public function testGetSpendingReportByTag(): void {
		$this->calculator->expects($this->once())->method('getSpendingByTag')
			->with('user1', 5, '2025-01-01', '2025-12-31', null, null)
			->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$result = $this->service->getSpendingReport('user1', '2025-01-01', '2025-12-31', null, 'tag', 5);
		$this->assertEquals(5, $result['tagSetId']);
	}

	public function testGetSpendingReportByTagWithoutTagSetReturnsEmpty(): void {
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$result = $this->service->getSpendingReport('user1', '2025-01-01', '2025-12-31', null, 'tag', null);
		$this->assertEmpty($result['data']);
	}

	// ===== getIncomeReport =====

	public function testGetIncomeReportByMonth(): void {
		$this->calculator->expects($this->once())->method('getIncomeByMonth')->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$result = $this->service->getIncomeReport('user1', '2025-01-01', '2025-12-31');
		$this->assertEquals('month', $result['groupBy']);
	}

	public function testGetIncomeReportBySource(): void {
		$this->calculator->expects($this->once())->method('getIncomeBySource')->willReturn([]);
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0, 'transactions' => 0]);

		$this->service->getIncomeReport('user1', '2025-01-01', '2025-12-31', null, 'source');
	}

	// ===== getBudgetReport =====

	public function testGetBudgetReportDelegatesToAggregator(): void {
		$expected = ['categories' => []];
		$this->aggregator->expects($this->once())->method('getBudgetReport')
			->with('user1', '2025-01-01', '2025-12-31', null, null, '2025-12')
			->willReturn($expected);

		$result = $this->service->getBudgetReport('user1', '2025-01-01', '2025-12-31', null, null, '2025-12');
		$this->assertSame($expected, $result);
	}

	// ===== getCashFlowReport =====

	public function testGetCashFlowReportDelegates(): void {
		$this->aggregator->expects($this->once())->method('getCashFlowReport')
			->with('user1', 3, '2025-01-01', '2025-12-31', [], true);

		$this->service->getCashFlowReport('user1', '2025-01-01', '2025-12-31', 3);
	}

	// ===== Month grouping (#457) =====

	private function serviceWithMonthStartDay(int $day): ReportService {
		$carryover = $this->createMock(BudgetCarryoverService::class);
		$carryover->method('reportMonthStartDay')->with('user1')->willReturn($day);
		return new ReportService($this->calculator, $this->aggregator, $this->exporter, $this->tagReportService, $this->amountColours, $carryover);
	}

	public function testMonthByMonthReportsUseTheUsersMonthStartDay(): void {
		$service = $this->serviceWithMonthStartDay(26);
		$this->aggregator->expects($this->once())->method('generateSummary')
			->with('user1', null, '2026-01-01', '2026-12-31', [], true, [], 26);
		$this->aggregator->expects($this->once())->method('generateSummaryWithComparison')
			->with('user1', null, '2026-01-01', '2026-12-31', [], true, [], 26);
		$this->aggregator->expects($this->once())->method('getCashFlowReport')
			->with('user1', null, '2026-01-01', '2026-12-31', [], true, null, 26);
		$this->aggregator->expects($this->once())->method('getCategoryMonthlyReport')
			->with('user1', '2026-01-01', '2026-12-31', null, 'alpha', [], 26);

		$service->generateSummary('user1', '2026-01-01', '2026-12-31');
		$service->generateSummaryWithComparison('user1', '2026-01-01', '2026-12-31');
		$service->getCashFlowReport('user1', '2026-01-01', '2026-12-31');
		$service->getCategoryMonthlyReport('user1', '2026-01-01', '2026-12-31');
	}

	public function testMonthByMonthReportsUseCalendarMonthsWithoutTheSetting(): void {
		$this->aggregator->expects($this->once())->method('getCashFlowReport')
			->with('user1', null, '2026-01-01', '2026-12-31', [], true, null, 1);

		$this->service->getCashFlowReport('user1', '2026-01-01', '2026-12-31');
	}

	// ===== Tag report delegation =====

	public function testGetTagCombinationReportDelegates(): void {
		$this->tagReportService->expects($this->once())->method('getTagCombinationReport')
			->with('user1', '2025-01-01', '2025-12-31', null, null, 2, 50);

		$this->service->getTagCombinationReport('user1', '2025-01-01', '2025-12-31');
	}

	public function testGetTagCrossTabDelegates(): void {
		$this->tagReportService->expects($this->once())->method('getCrossTabulation')
			->with('user1', 1, 2, '2025-01-01', '2025-12-31', null, null);

		$this->service->getTagCrossTabulation('user1', 1, 2, '2025-01-01', '2025-12-31');
	}

	public function testGetTagTrendReportDelegates(): void {
		$this->tagReportService->expects($this->once())->method('getTagTrendReport')
			->with('user1', [1, 2], '2025-01-01', '2025-12-31', null);

		$this->service->getTagTrendReport('user1', [1, 2], '2025-01-01', '2025-12-31');
	}

	public function testGetTagSetBreakdownDelegates(): void {
		$this->tagReportService->expects($this->once())->method('getTagSetBreakdown')
			->with('user1', 5, '2025-01-01', '2025-12-31', null, null);

		$this->service->getTagSetBreakdown('user1', 5, '2025-01-01', '2025-12-31');
	}

	// ===== exportReport =====

	public function testExportReportGeneratesDataThenExports(): void {
		$summaryData = ['totals' => ['totalIncome' => 5000.0]];
		$this->aggregator->method('generateSummaryWithComparison')->willReturn($summaryData);

		$this->exporter->expects($this->once())->method('export')
			->with($summaryData, 'summary', 'csv', null, [200, 0, 0])
			->willReturn(['stream' => 'csv data', 'contentType' => 'text/csv', 'filename' => 'summary_report.csv']);

		$result = $this->service->exportReport('user1', 'summary', 'csv', '2025-01-01', '2025-12-31');
		$this->assertEquals('text/csv', $result['contentType']);
	}

	public function testExportReportPassesTheLanguageToTheExporter(): void {
		$summaryData = ['totals' => ['totalIncome' => 5000.0]];
		$this->aggregator->method('generateSummaryWithComparison')->willReturn($summaryData);

		$this->exporter->expects($this->once())->method('export')
			->with($summaryData, 'summary', 'pdf', 'de', [200, 0, 0])
			->willReturn(['stream' => '%PDF', 'contentType' => 'application/pdf', 'filename' => 'summary_report.pdf']);

		$this->service->exportReport('user1', 'summary', 'pdf', '2025-01-01', '2025-12-31', lang: 'de');
	}

	public function testExportReportPassesUsersNegativeColour(): void {
		$summaryData = ['totals' => ['totalIncome' => 5000.0]];
		$this->aggregator->method('generateSummaryWithComparison')->willReturn($summaryData);
		$this->negativeColours['user1'] = [168, 72, 0];

		$this->exporter->expects($this->once())->method('export')
			->with($summaryData, 'summary', 'pdf', null, [168, 72, 0])
			->willReturn(['stream' => '%PDF', 'contentType' => 'application/pdf', 'filename' => 'summary_report.pdf']);

		$this->service->exportReport('user1', 'summary', 'pdf', '2025-01-01', '2025-12-31');
	}

	public function testExportKeepsToTheTagsChosen(): void {
		$this->exporter->method('export')->willReturn(['stream' => '', 'contentType' => 'text/csv', 'filename' => 'a.csv']);
		$this->aggregator->expects($this->once())->method('generateSummaryWithComparison')
			->with('user1', null, '2025-01-01', '2025-12-31', [7], false)->willReturn([]);
		$this->aggregator->expects($this->once())->method('getCashFlowReport')
			->with('user1', null, '2025-01-01', '2025-12-31', [7], false)->willReturn([]);
		$this->calculator->expects($this->exactly(2))->method('getSpendingByCategory')
			->with('user1', null, '2025-01-01', '2025-12-31', null, [7], false)->willReturn([]);
		$this->calculator->expects($this->once())->method('getIncomeByCategory')
			->with('user1', null, '2025-01-01', '2025-12-31', null, [7], false)->willReturn([]);

		foreach (['summary', 'cashflow', 'spending', 'income-expense'] as $type) {
			$this->service->exportReport('user1', $type, 'csv', '2025-01-01', '2025-12-31', tagIds: [7], includeUntagged: false);
		}
	}

	public function testExportReportUnknownTypeThrows(): void {
		$this->expectException(\InvalidArgumentException::class);
		$this->service->exportReport('user1', 'invalid', 'csv', '2025-01-01', '2025-12-31');
	}

	/** @return array<string, array{callable(ReportService): array}> */
	public static function reportsWithMoney(): array {
		$from = '2026-01-01';
		$to = '2026-01-31';
		return [
			'summary' => [static fn (ReportService $s) => $s->generateSummary('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
			'summary with comparison' => [static fn (ReportService $s) => $s->generateSummaryWithComparison('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
			'spending' => [static fn (ReportService $s) => $s->getSpendingReport('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
			'income' => [static fn (ReportService $s) => $s->getIncomeReport('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
			'income and expenses' => [static fn (ReportService $s) => $s->getIncomeExpenseReport('user1', $from, $to, 5, [5, 6])],
			'cash flow' => [static fn (ReportService $s) => $s->getCashFlowReport('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
			'category by month' => [static fn (ReportService $s) => $s->getCategoryMonthlyReport('user1', $from, $to, 5, visibleAccountIds: [5, 6])],
		];
	}

	/** A report on a euro account was labelled with the base currency. */
	#[\PHPUnit\Framework\Attributes\DataProvider('reportsWithMoney')]
	public function testAReportSaysWhichCurrencyItsMoneyIsIn(callable $report): void {
		$this->calculator->method('calculateTotals')->willReturn(['amount' => 0.0, 'transactions' => 0]);
		$currencies = $this->createMock(\OCA\Budget\Service\CurrencyTotals::class);
		$currencies->method('reportCurrency')->with('user1', 5, [5, 6])->willReturn('EUR');
		$service = new ReportService(
			$this->calculator, $this->aggregator, $this->exporter, $this->tagReportService, $this->amountColours, null, $currencies
		);

		$this->assertSame('EUR', $report($service)['currency']);
	}
}
