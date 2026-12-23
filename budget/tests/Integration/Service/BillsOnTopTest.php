<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Service\BudgetAlertService;
use OCA\Budget\Service\BudgetCarryoverService;
use OCA\Budget\Service\BudgetStatusService;
use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\RecurringBudgetService;
use OCA\Budget\Service\RecurringIncomeService;
use OCA\Budget\Service\Report\ReportAggregator;
use OCA\Budget\Service\SettingService;
use OCA\Budget\Service\YearPlanService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * Bills in a column of their own (#507): a category's limit is the amount
 * typed in plus its bills, by their monthly average or in the month due,
 * and every surface agrees on it.
 */
class BillsOnTopTest extends IntegrationTestCase {
	private int $account;
	private int $car;
	private string $month;
	private string $last;
	private string $next;

	protected function setUp(): void {
		parent::setUp();
		$this->month = date('Y-m');
		$first = strtotime($this->month . '-01');
		$this->last = date('Y-m', strtotime('-1 month', $first));
		$this->next = date('Y-m', strtotime('+1 month', $first));
		$this->account = $this->makeAccount(['name' => 'Joint'])->getId();
		$this->car = $this->makeCategory([
			'name' => 'Car', 'budget_amount' => '80', 'budget_period' => 'monthly',
			'budget_rollover' => true, 'rollover_start' => $this->last,
		]);
		// 120 a year, due this month: 10 a month on average
		$this->bill(['name' => 'Insurance', 'amount' => '120.00', 'frequency' => 'yearly',
			'due_month' => (int)date('n'), 'next_due_date' => $this->month . '-05', 'category_id' => $this->car]);
		$this->makeTransaction($this->account, ['category_id' => $this->car, 'amount' => '85.00', 'date' => $this->month . '-01']);
	}

	private function bill(array $values): int {
		return $this->insertRow('budget_bills', $values + [
			'user_id' => $this->userId, 'due_day' => 5, 'account_id' => $this->account, 'is_active' => true, 'is_transfer' => false,
			'start_date' => date('Y-m-d', strtotime('-3 years', strtotime($this->month . '-05'))), 'created_at' => date('Y-m-d H:i:s'),
		]);
	}

	private function turnOn(string $counting = 'average'): void {
		$this->service(SettingService::class)->set($this->userId, RecurringBudgetService::ON_TOP_SETTING, 'true');
		$this->service(SettingService::class)->set($this->userId, RecurringBudgetService::COUNTING_SETTING, $counting);
	}

	private function entry(string $month): array {
		return $this->service(CategoryService::class)->resolveEffectiveBudgets($this->userId, $month)[$this->car];
	}

	private function reported(string $from, string $to): float {
		$rows = $this->service(ReportAggregator::class)->getBudgetReport($this->userId, $from, $to)['categories'];
		return array_column($rows, 'baseBudget', 'categoryId')[$this->car];
	}

	private function assertEverySurfaceSays(float $limit): void {
		$entry = $this->entry($this->month);
		$carried = $this->service(BudgetCarryoverService::class)->getCarryovers($this->userId, $this->month)[$this->car] ?? 0.0;
		$this->assertEqualsWithDelta($carried, $entry['carried'], 0.001);
		$this->assertEqualsWithDelta($limit + $carried, $entry['available'], 0.001);
		$this->assertEqualsWithDelta(80.0, (float)$entry['amount'], 0.001);

		$status = $this->service(BudgetStatusService::class)->forMonth($this->userId, $this->month)['categories'];
		$this->assertEqualsWithDelta($limit + $carried, (float)array_column($status, 'budgeted', 'categoryId')[$this->car], 0.001);

		$alerts = $this->service(BudgetAlertService::class)->getBudgetStatus($this->userId);
		$this->assertEqualsWithDelta($limit + $carried, (float)array_column($alerts, 'budgetAmount', 'categoryId')[$this->car], 0.001);

		$this->assertEqualsWithDelta($limit, $this->reported($this->month . '-01', date('Y-m-t')), 0.001);
	}

	public function testOffNothingChanges(): void {
		$this->assertArrayNotHasKey('bills', $this->entry($this->month));
		$this->assertEverySurfaceSays(80.0);
	}

	private function set(string $table, int $id, string $column, mixed $value): void {
		$this->db()->executeStatement("UPDATE *PREFIX*$table SET $column = ? WHERE id = ?", [$value, $id]);
	}

	private function monthsBack(int $back): string {
		return date('Y-m', strtotime("-$back month", strtotime($this->month . '-01')));
	}

	public function testAveragedBillsAreAddedAndPastMonthsHaveWhatWasPaid(): void {
		$this->turnOn();
		$this->set('budget_categories', $this->car, 'budget_rollover', 0);
		$this->assertSame(10.0, $this->entry($this->month)['bills']);
		$this->assertEverySurfaceSays(90.0);
		$this->assertSame(0.0, $this->entry($this->last)['bills']); // nothing was
		$this->assertEqualsWithDelta(170.0, $this->reported($this->last . '-01', date('Y-m-t')), 0.001);
	}

	public function testAnEnvelopeHasItsBillsInTheMonthDueWhateverTheSetting(): void {
		$this->turnOn();
		$sub = $this->makeCategory(['name' => 'Tyres', 'parent_id' => $this->car]);
		$this->bill(['name' => 'Tyres', 'amount' => '240.00', 'frequency' => 'yearly',
			'due_month' => (int)date('n', strtotime($this->next . '-05')), 'next_due_date' => $this->next . '-05', 'category_id' => $sub]);
		$this->assertEverySurfaceSays(200.0);
		$budgets = $this->service(CategoryService::class)->resolveEffectiveBudgets($this->userId, $this->next);
		$this->assertSame([0.0, 240.0], [$budgets[$this->car]['bills'], $budgets[$sub]['bills']]);
	}

	/**
	 * Paying off, pausing or re-pricing a bill leaves the months it was paid
	 * in as they were: they have what it took, not what it costs today.
	 */
	public function testChangingABillLeavesClosedMonthsAlone(): void {
		$this->turnOn();
		$this->set('budget_categories', $this->car, 'rollover_start', $this->monthsBack(3));
		$loan = $this->bill(['name' => 'Loan', 'amount' => '100.00', 'frequency' => 'monthly', 'remaining_payments' => 1,
			'next_due_date' => $this->month . '-05', 'category_id' => $this->car]);
		foreach ([3, 2] as $back) {
			$this->makeTransaction($this->account, ['category_id' => $this->car, 'bill_id' => $loan, 'amount' => '100.00', 'date' => $this->monthsBack($back) . '-05']);
		}
		$this->makeSplitTransaction($this->account, [[$this->car, '100.00'], [null, '9.00']], ['bill_id' => $loan, 'date' => $this->last . '-05']);

		$this->assertEqualsWithDelta(240.0, $this->entry($this->month)['carried'], 0.001);
		$this->assertSame(100.0, $this->entry($this->last)['bills']);
		$this->assertSame(220.0, $this->entry($this->month)['bills']); // with the insurance

		$this->set('budget_bills', $loan, 'amount', '130.00');
		$this->assertSame([240.0, 250.0], [$this->entry($this->month)['carried'], $this->entry($this->month)['bills']]);
		$this->set('budget_bills', $loan, 'is_active', 0);
		$this->set('budget_bills', $loan, 'next_due_date', null);
		$this->set('budget_bills', $loan, 'last_paid_date', $this->last . '-05');
		$this->assertSame([240.0, 120.0], [$this->entry($this->month)['carried'], $this->entry($this->month)['bills']]);
		$this->assertSame(100.0, $this->entry($this->last)['bills']);
		$this->assertEqualsWithDelta(180.0 + 200.0, $this->reported($this->last . '-01', date('Y-m-t')), 0.001);

		$year = (int)substr($this->last, 0, 4);
		$plan = $this->service(YearPlanService::class)->forYear($this->userId, $year);
		$due = array_column($plan['costs']['rows'], 'due', 'categoryId')[$this->car];
		$this->assertEqualsWithDelta(100.0, $due[(int)substr($this->last, 5) - 1], 0.001);
	}

	/** A yearly parent's "of X this year" has its child's month once. */
	public function testAYearCountsAMonthsExtrasOnce(): void {
		$this->turnOn('due');
		$home = $this->makeCategory(['name' => 'Home', 'budget_amount' => '600', 'budget_period' => 'yearly']);
		$repairs = $this->makeCategory(['name' => 'Repairs', 'parent_id' => $home, 'budget_amount' => '100', 'budget_period' => 'monthly']);
		$this->bill(['name' => 'Boiler', 'amount' => '1200.00', 'frequency' => 'yearly',
			'due_month' => (int)date('n'), 'next_due_date' => $this->month . '-05', 'category_id' => $repairs]);
		$ofTheYear = fn (): float => (float)array_column(
			$this->service(BudgetStatusService::class)->forMonth($this->userId, $this->month)['categories'], 'periodToDate', 'categoryId'
		)[$home]['budgeted'];
		$this->assertEqualsWithDelta(600.0 + 1200.0 + 1200.0, $ofTheYear(), 0.001);
		$this->service(CategoryService::class)->setOneMonthBudget($this->userId, $repairs, $this->month, 150.0);
		$this->assertEqualsWithDelta(3050.0, $ofTheYear(), 0.001);
	}

	public function testDueBillsCountInFullInTheirMonthOnly(): void {
		$this->turnOn('due');
		$this->assertEverySurfaceSays(200.0);
		$this->assertEqualsWithDelta(80.0, $this->entry($this->month)['carried'], 0.001);
		$this->assertSame(0.0, $this->entry($this->next)['bills']);
		$this->assertEqualsWithDelta(280.0, $this->reported($this->last . '-01', date('Y-m-t')), 0.001);
		// The runway swaps the budget in for every month, so by the average
		$this->assertEqualsWithDelta(90.0, (float)$this->service(BudgetStatusService::class)->monthlyBaseBudgets($this->userId)[$this->car], 0.001);
	}

	public function testAYearlyBudgetKeepsTheAverage(): void {
		$this->turnOn('due');
		$home = $this->makeCategory(['name' => 'Home', 'budget_amount' => '600', 'budget_period' => 'yearly']);
		$this->bill(['name' => 'Boiler', 'amount' => '240.00', 'frequency' => 'yearly',
			'due_month' => (int)date('n'), 'next_due_date' => $this->month . '-05', 'category_id' => $home]);
		$entry = $this->service(CategoryService::class)->resolveEffectiveBudgets($this->userId, $this->month)[$home];
		$this->assertEqualsWithDelta(840.0, $entry['available'], 0.001);
	}

	public function testRecurringIncomeRaisesAnIncomeTarget(): void {
		$this->turnOn('due');
		$pay = $this->makeCategory(['name' => 'Pay', 'type' => 'income', 'budget_amount' => '50', 'budget_period' => 'monthly']);
		$this->service(RecurringIncomeService::class)->create($this->userId, 'Salary', 2000.0, 'monthly', 3, null, $pay, $this->account, startDate: $this->last . '-03');
		$entry = $this->service(CategoryService::class)->resolveEffectiveBudgets($this->userId, $this->month)[$pay];
		$this->assertEqualsWithDelta(2050.0, $entry['available'], 0.001);
	}
}
