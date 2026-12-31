<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\Bill;
use OCA\Budget\Db\RecurringIncome;
use OCA\Budget\Service\Bill\FrequencyCalculator;
use OCA\Budget\Service\BillService;
use OCA\Budget\Service\RecurringBudgetService;
use OCA\Budget\Service\RecurringIncomeService;
use OCA\Budget\Service\SettingService;
use PHPUnit\Framework\TestCase;

class RecurringBudgetServiceTest extends TestCase {
	private RecurringBudgetService $service;
	private BillService $billService;
	private RecurringIncomeService $recurringIncomeService;

	protected function setUp(): void {
		$this->billService = $this->createMock(BillService::class);
		$this->recurringIncomeService = $this->createMock(RecurringIncomeService::class);
		// Real instance: pure math, and the point is shared frequency handling
		$this->service = new RecurringBudgetService(
			$this->billService,
			$this->recurringIncomeService,
			new FrequencyCalculator()
		);
	}

	private function makeBill(float $amount, string $frequency, ?int $categoryId, ?array $split = null, ?string $customPattern = null): Bill {
		$bill = new Bill();
		$bill->setAmount($amount);
		$bill->setFrequency($frequency);
		$bill->setCategoryId($categoryId);
		$bill->setCustomRecurrencePattern($customPattern);
		if ($split !== null) {
			$bill->setSplitTemplateArray($split);
		}
		return $bill;
	}

	private function makeIncome(float $amount, string $frequency, ?int $categoryId): RecurringIncome {
		$income = new RecurringIncome();
		$income->setAmount($amount);
		$income->setFrequency($frequency);
		$income->setCategoryId($categoryId);
		return $income;
	}

	public function testMonthlyBillSummedIntoCategory(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(100.0, 'monthly', 5),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(100.0, $result[5]);
	}

	public function testYearlyAndWeeklyNormalizedToMonthly(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(1200.0, 'yearly', 5),  // 1200/12 = 100/mo
			$this->makeBill(10.0, 'weekly', 6),    // 10 * 52/12 ≈ 43.33/mo
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(100.0, $result[5]);
		$this->assertSame(round(10.0 * 52 / 12, 2), $result[6]);
	}

	public function testSplitBillDistributesToSplitCategories(): void {
		$bill = $this->makeBill(0.0, 'monthly', null, [
			['categoryId' => 7, 'amount' => 30.0],
			['categoryId' => 8, 'amount' => 20.0],
		]);
		$this->billService->method('findActive')->willReturn([$bill]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(30.0, $result[7]);
		$this->assertSame(20.0, $result[8]);
	}

	public function testIncomeSummedAndCombinedWithBills(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(50.0, 'monthly', 5),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([
			$this->makeIncome(2000.0, 'monthly', 9),
			$this->makeIncome(50.0, 'monthly', 5), // same category as the bill -> combined
		]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(100.0, $result[5]);
		$this->assertSame(2000.0, $result[9]);
	}

	public function testSemiAnnualAndSemiMonthlyNormalized(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(600.0, 'semi-annually', 5),  // 600/6 = 100/mo
			$this->makeBill(50.0, 'semi-monthly', 6),    // 50*2 = 100/mo
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(100.0, $result[5]);
		$this->assertSame(100.0, $result[6]);
	}

	public function testOneTimeBillsExcluded(): void {
		// A one-off is not a recurring commitment — counting it monthly until
		// marked paid would inflate the derived budget.
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(3000.0, 'one-time', 5),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertArrayNotHasKey(5, $result);
	}

	public function testCustomPatternUsesOccurrencesPerYear(): void {
		// Custom bill due in 2 specific months: 300 * 2 / 12 = 50/mo
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(300.0, 'custom', 5, null, json_encode(['months' => [3, 9]])),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame(50.0, $result[5]);
	}

	public function testFutureStartAndEndedBillsExcluded(): void {
		$future = $this->makeBill(100.0, 'monthly', 5);
		$future->setStartDate(date('Y-m-d', strtotime('+2 months')));
		$ended = $this->makeBill(100.0, 'monthly', 6);
		// Before this month began, however long this month is
		$ended->setEndDate(date('Y-m-d', strtotime('first day of -2 months')));
		$current = $this->makeBill(100.0, 'monthly', 7);

		$this->billService->method('findActive')->willReturn([$future, $ended, $current]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertArrayNotHasKey(5, $result);
		$this->assertArrayNotHasKey(6, $result);
		$this->assertSame(100.0, $result[7]);
	}

	public function testConvertMonthlyToPeriod(): void {
		$this->assertSame(100.0, $this->service->convertMonthlyToPeriod(100.0, 'monthly'));
		$this->assertEqualsWithDelta(23.08, $this->service->convertMonthlyToPeriod(100.0, 'weekly'), 0.01);
		$this->assertSame(300.0, $this->service->convertMonthlyToPeriod(100.0, 'quarterly'));
		$this->assertSame(1200.0, $this->service->convertMonthlyToPeriod(100.0, 'yearly'));
	}

	public function testBillWithoutCategoryIgnored(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(100.0, 'monthly', null),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		$result = $this->service->getMonthlyBudgetsByCategory('user1');

		$this->assertSame([], $result);
	}

	private function serviceWithSetting(?string $value): RecurringBudgetService {
		$settings = $this->createMock(SettingService::class);
		$settings->method('get')->willReturnCallback(
			static fn (string $userId, string $key) => $key === RecurringBudgetService::ENABLED_SETTING ? $value : null
		);
		return new RecurringBudgetService(
			$this->billService,
			$this->recurringIncomeService,
			new FrequencyCalculator(),
			null,
			null,
			$settings
		);
	}

	public function testSwitchedOffBudgetsNothingFromBillsOrIncome(): void {
		// #479: a parent budgeted by hand, its children's bills shouldn't
		// add budgets of their own on top
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(100.0, 'monthly', 5),
			$this->makeBill(120.0, 'yearly', 6),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([
			$this->makeIncome(2000.0, 'monthly', 10),
		]);

		$service = $this->serviceWithSetting('false');

		$this->assertFalse($service->isEnabled('user1'));
		$this->assertSame([], $service->getMonthlyBudgetsByCategory('user1'));
		$this->assertSame([], $service->getMonthlyBudgetsForViewer('user1'));
	}

	public function testOnUnlessSwitchedOff(): void {
		$this->billService->method('findActive')->willReturn([
			$this->makeBill(100.0, 'monthly', 5),
		]);
		$this->recurringIncomeService->method('findActive')->willReturn([]);

		foreach ([null, 'true'] as $value) {
			$service = $this->serviceWithSetting($value);
			$this->assertTrue($service->isEnabled('user1'));
			$this->assertSame([5 => 100.0], $service->getMonthlyBudgetsByCategory('user1'));
		}
	}

	// ===== Income amounts by month (#508) =====

	public function testIncomeIsBudgetedAtTheMonthsOwnAmount(): void {
		$income = $this->makeIncome(100.0, 'monthly', 9);
		$income->setExpectedDay(15);
		$income->setMonthAmounts('{"3":250}');
		$this->billService->method('findActive')->willReturn([]);
		$this->recurringIncomeService->method('findActive')->willReturn([$income]);

		$this->assertSame(250.0, $this->service->getMonthlyBudgetsByCategory('user1', '2027-03')[9]);
		$this->assertSame(100.0, $this->service->getMonthlyBudgetsByCategory('user1', '2027-04')[9]);
	}

	public function testQuarterlyIncomeIsBudgetedAtItsAverage(): void {
		$income = $this->makeIncome(300.0, 'quarterly', 9);
		$income->setExpectedMonth(3);
		$income->setMonthAmounts('{"12":700}');
		$this->billService->method('findActive')->willReturn([]);
		$this->recurringIncomeService->method('findActive')->willReturn([$income]);

		// (300 x 3 + 700) / 12
		$this->assertSame(133.33, $this->service->getMonthlyBudgetsByCategory('user1', '2027-03')[9]);
	}
}
