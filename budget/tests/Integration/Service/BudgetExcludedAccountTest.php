<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Service\BudgetAlertService;
use OCA\Budget\Service\BudgetCarryoverService;
use OCA\Budget\Service\BudgetStatusService;
use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\RecurringBudgetService;
use OCA\Budget\Service\Report\ReportAggregator;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * An account left out of budgets (#503): what is spent in it never counts
 * towards a budget on any surface, while reports still show it.
 */
class BudgetExcludedAccountTest extends IntegrationTestCase {
	private int $joint;
	private int $personal;
	private int $food;
	private string $month;

	protected function setUp(): void {
		parent::setUp();
		$this->month = date('Y-m');
		$last = date('Y-m', strtotime(date('Y-m-01') . ' -1 month'));
		$this->joint = $this->makeAccount(['name' => 'Joint'])->getId();
		$personal = $this->makeAccount(['name' => 'Personal']);
		$personal->setExcludedFromBudget(true);
		$this->service(AccountMapper::class)->update($personal);
		$this->personal = $personal->getId();
		$this->food = $this->makeCategory([
			'name' => 'Food', 'budget_amount' => '100', 'budget_period' => 'monthly',
			'budget_rollover' => true, 'rollover_start' => $last,
		]);
		$other = $this->makeCategory(['name' => 'Other']);

		foreach ([$last . '-01', $this->month . '-01'] as $date) {
			$this->makeTransaction($this->joint, ['category_id' => $this->food, 'amount' => '60.00', 'date' => $date]);
			$this->makeTransaction($this->personal, ['category_id' => $this->food, 'amount' => '30.00', 'date' => $date]);
			$this->makeSplitTransaction($this->personal, [[$this->food, '7.00'], [$other, '1.00']], ['date' => $date]);
		}
	}

	public function testEveryBudgetSurfaceLeavesItOutAndReportsDoNot(): void {
		[$start, $end] = [$this->month . '-01', date('Y-m-t')];

		$carried = $this->service(BudgetCarryoverService::class)->getCarryovers($this->userId, $this->month);
		$this->assertEqualsWithDelta(40.0, $carried[$this->food], 0.001);

		$categories = $this->service(CategoryService::class);
		$spent = static fn (array $rows): array => array_column($rows, 'spent', 'categoryId');
		$this->assertEqualsWithDelta(60.0, $spent($categories->getAllCategorySpending($this->userId, $start, $end, null, 'debit', true))[$this->food], 0.001);
		$this->assertEqualsWithDelta(97.0, $spent($categories->getAllCategorySpending($this->userId, $start, $end))[$this->food], 0.001);

		$line = $this->only($this->service(BudgetStatusService::class)->forMonth($this->userId, $this->month)['categories'], 'categoryId');
		$this->assertEqualsWithDelta(60.0, (float)$line['spent'], 0.001);
		$this->assertEqualsWithDelta(80.0, (float)$line['remaining'], 0.001);

		$alert = $this->only($this->service(BudgetAlertService::class)->getBudgetStatus($this->userId), 'categoryId');
		$this->assertEqualsWithDelta(60.0, $alert['spent'], 0.001);

		$report = $this->service(ReportAggregator::class)->getBudgetReport($this->userId, $start, $end);
		$this->assertEqualsWithDelta(60.0, $this->only($report['categories'], 'categoryId')['spent'], 0.001);
	}

	public function testBillsPaidFromItBudgetNothing(): void {
		$rent = $this->makeCategory(['name' => 'Rent']);
		$gym = $this->makeCategory(['name' => 'Gym']);
		$this->bill($this->joint, $rent, '500.00');
		$this->bill($this->personal, $gym, '25.00');

		$budgets = $this->service(RecurringBudgetService::class)->getMonthlyBudgetsByCategory($this->userId, $this->month);

		$this->assertEqualsWithDelta(500.0, $budgets[$rent], 0.001);
		$this->assertArrayNotHasKey($gym, $budgets);
	}

	private function bill(int $accountId, int $categoryId, string $amount): void {
		$this->insertRow('budget_bills', [
			'user_id' => $this->userId, 'name' => 'Bill', 'amount' => $amount, 'frequency' => 'monthly', 'due_day' => 1,
			'account_id' => $accountId, 'category_id' => $categoryId, 'is_active' => true, 'created_at' => $this->now(),
		]);
	}

	/** @return array<string, mixed> the row for Food */
	private function only(array $rows, string $key): array {
		foreach ($rows as $row) {
			if ((int)$row[$key] === $this->food) {
				return $row;
			}
		}
		$this->fail('No row for Food');
	}
}
