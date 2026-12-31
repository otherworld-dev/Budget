<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\RecurringBudgetService;
use OCA\Budget\Service\RecurringIncomeService;
use OCA\Budget\Service\SettingService;
use OCA\Budget\Service\YearPlanService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * The year plan (#507): bills and income in the month due, budgets for the
 * rest, and no bill counted twice.
 */
class YearPlanTest extends IntegrationTestCase {
	private int $account;
	private int $year;

	protected function setUp(): void {
		parent::setUp();
		$this->year = (int)date('Y') + 1;
		$this->account = $this->makeAccount(['name' => 'Joint'])->getId();
	}

	private function bill(int $category, string $amount, string $frequency, array $more = []): void {
		$this->insertRow('budget_bills', $more + [
			'user_id' => $this->userId, 'name' => 'Bill', 'amount' => $amount, 'frequency' => $frequency, 'due_day' => 5,
			'account_id' => $this->account, 'category_id' => $category ?: null, 'is_active' => true, 'is_transfer' => false,
			'start_date' => '2020-01-05', 'created_at' => date('Y-m-d H:i:s'),
		]);
	}

	private function plan(): array {
		return $this->service(YearPlanService::class)->forYear($this->userId, $this->year);
	}

	private function row(array $section, string $name): array {
		$row = array_column($section['rows'], null, 'name')[$name] ?? null;
		$this->assertNotNull($row, "No row for $name");
		return $row;
	}

	public function testABillIsPartOfItsCategorysBudget(): void {
		$car = $this->makeCategory(['name' => 'Car', 'budget_amount' => '100', 'budget_period' => 'monthly']);
		$fuel = $this->makeCategory(['name' => 'Fuel', 'parent_id' => $car]);
		$this->bill($car, '180.00', 'yearly', ['due_month' => 3]);
		$this->bill($fuel, '60.00', 'yearly', ['due_month' => 6]); // no budget of its own: the parent's covers it

		$plan = $this->plan();
		$row = $this->row($plan['costs'], 'Car');
		$this->assertEqualsWithDelta(80.0, $row['amounts'][0], 0.001);
		$this->assertEqualsWithDelta(260.0, $row['amounts'][2], 0.001);
		$this->assertEqualsWithDelta(60.0, $this->row($plan['costs'], 'Car / Fuel')['amounts'][5], 0.001);
		$this->assertEqualsWithDelta(1200.0, $plan['costs']['total'], 0.001);
	}

	public function testBillsOnTopLeaveTheBudgetWhole(): void {
		$this->service(SettingService::class)->set($this->userId, RecurringBudgetService::ON_TOP_SETTING, 'true');
		$car = $this->makeCategory(['name' => 'Car', 'budget_amount' => '100', 'budget_period' => 'monthly']);
		$this->bill($car, '180.00', 'yearly', ['due_month' => 3]);
		$plan = $this->plan();
		$this->assertEqualsWithDelta(100.0, $plan['costs']['totals'][0], 0.001);
		$this->assertEqualsWithDelta(1380.0, $plan['costs']['total'], 0.001);
	}

	public function testBillsBeyondTheirBudgetAndWithoutACategoryCountInFull(): void {
		$rent = $this->makeCategory(['name' => 'Rent', 'budget_amount' => '100', 'budget_period' => 'monthly']);
		$this->bill($rent, '900.00', 'monthly');
		$this->bill(0, '10.00', 'monthly', ['name' => 'Loose', 'end_date' => $this->year . '-06-30']);
		$plan = $this->plan();
		$this->assertEqualsWithDelta(910.0, $plan['costs']['totals'][5], 0.001);
		$this->assertEqualsWithDelta(900.0, $plan['costs']['totals'][6], 0.001);
	}

	public function testIncomeAndTheResult(): void {
		$pay = $this->makeCategory(['name' => 'Pay', 'type' => 'income', 'budget_amount' => '2500', 'budget_period' => 'monthly']);
		$food = $this->makeCategory(['name' => 'Food', 'budget_amount' => '400', 'budget_period' => 'monthly']);
		$this->service(RecurringIncomeService::class)->create($this->userId, 'Salary', 2000.0, 'monthly', 3, null, $pay, $this->account, startDate: '2020-01-03');
		$this->service(CategoryService::class)->setOneMonthBudget($this->userId, $food, $this->year . '-12', 700.0);

		$plan = $this->plan();
		$row = $this->row($plan['income'], 'Pay');
		$this->assertEqualsWithDelta(2000.0, $row['due'][0], 0.001);
		$this->assertEqualsWithDelta(500.0, $row['budget'][0], 0.001);
		$this->assertEqualsWithDelta(2100.0, $plan['result'][0], 0.001);
		$this->assertEqualsWithDelta(1800.0, $plan['result'][11], 0.001);
		$this->assertEqualsWithDelta(24900.0, $plan['resultTotal'], 0.001);
	}

	public function testIncomeWithAmountsByMonthPaysEachMonthsOwn(): void {
		$interest = $this->makeCategory(['name' => 'Interest', 'type' => 'income']);
		$this->service(RecurringIncomeService::class)->create($this->userId, 'Savings', 10.0, 'monthly', 3, null, $interest, $this->account, startDate: '2020-01-03', monthAmounts: [6 => 45.5]);

		$row = $this->row($this->plan()['income'], 'Interest');
		$this->assertEqualsWithDelta(10.0, $row['due'][4], 0.001);
		$this->assertEqualsWithDelta(45.5, $row['due'][5], 0.001);
	}

	public function testAnAccountLeftOutOfBudgetsAndAHiddenCategoryAreNotInIt(): void {
		$hidden = $this->makeCategory(['name' => 'Hidden', 'excluded_from_reports' => true, 'budget_amount' => '50', 'budget_period' => 'monthly']);
		$this->bill($hidden, '20.00', 'monthly');
		$this->bill(0, '30.00', 'monthly', ['account_id' => $this->makeAccount(['name' => 'Mine', 'excludedFromBudget' => true])->getId()]);
		$this->assertSame([], $this->plan()['costs']['rows']);
	}
}
