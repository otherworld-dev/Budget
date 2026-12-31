<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\CombinedBudgetMapper;
use OCA\Budget\Service\BudgetAlertService;
use OCA\Budget\Service\BudgetStatusService;
use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\CombinedBudgetService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;
use OCP\AppFramework\Db\DoesNotExistException;

/**
 * Combined budgets (#503): one limit over several categories and accounts,
 * counting each category once and split parts by their own category.
 */
class CombinedBudgetTest extends IntegrationTestCase {
	private int $joint;
	private int $personal;
	private int $food;
	private int $snacks;
	private int $fun;
	private string $month;

	protected function setUp(): void {
		parent::setUp();
		$this->month = date('Y-m');
		$this->joint = $this->makeAccount(['name' => 'Joint'])->getId();
		$this->personal = $this->makeAccount(['name' => 'Personal'])->getId();
		$this->food = $this->makeCategory(['name' => 'Food', 'budget_amount' => '200', 'budget_period' => 'monthly']);
		$this->snacks = $this->makeCategory(['name' => 'Snacks', 'parent_id' => $this->food]);
		$this->fun = $this->makeCategory(['name' => 'Fun']);
		$other = $this->makeCategory(['name' => 'Other']);
		$date = $this->month . '-01';
		$this->makeTransaction($this->joint, ['category_id' => $this->food, 'amount' => '40.00', 'date' => $date]);
		$this->makeTransaction($this->joint, ['category_id' => $this->snacks, 'amount' => '5.00', 'date' => $date]);
		$this->makeTransaction($this->personal, ['category_id' => $this->fun, 'amount' => '20.00', 'date' => $date]);
		$this->makeSplitTransaction($this->joint, [[$this->fun, '7.00'], [$other, '100.00']], ['date' => $date]);
	}

	private function budgets(): CombinedBudgetService {
		return $this->service(CombinedBudgetService::class);
	}

	private function row(): array {
		$rows = $this->budgets()->forMonth($this->userId, $this->month);
		$this->assertCount(1, $rows);
		return $rows[0];
	}

	public function testEachCategoryCountsOnceAndSplitPartsByTheirOwn(): void {
		// Snacks is chosen on its own and through Food
		$this->budgets()->create($this->userId, 'Going out', 100.0, 'monthly', [$this->food, $this->snacks, $this->fun], null);
		$row = $this->row();
		$this->assertEqualsWithDelta(72.0, $row['spent'], 0.001);
		$this->assertEqualsWithDelta(28.0, $row['remaining'], 0.001);
		$this->assertSame(3, $row['categoryCount']);
		$this->assertNull($row['toDate']);
	}

	public function testOnlyTheChosenAccountsCount(): void {
		$id = $this->budgets()->create($this->userId, 'Joint only', 1200.0, 'yearly', [$this->food, $this->fun], [$this->joint])->getId();
		$row = $this->row();
		$this->assertEqualsWithDelta(52.0, $row['spent'], 0.001);
		$this->assertEqualsWithDelta(100.0, $row['budgeted'], 0.001);
		$this->assertEqualsWithDelta(52.0, $row['toDate']['spent'], 0.001);

		// Left out of budgets: gone from an "every account" budget, still in one that names it
		$account = $this->service(AccountMapper::class)->find($this->joint, $this->userId);
		$account->setExcludedFromBudget(true);
		$this->service(AccountMapper::class)->update($account);
		$this->assertEqualsWithDelta(52.0, $this->row()['spent'], 0.001);
		$this->budgets()->update($this->userId, $id, 'All', 100.0, 'monthly', [$this->food, $this->fun], null);
		$this->assertEqualsWithDelta(20.0, $this->row()['spent'], 0.001);
	}

	/** Nothing in an account left out of reports is spending, so the budget could only ever show 0. */
	public function testAnAccountLeftOutOfReportsIsRefusedUnlessItWasChosenBefore(): void {
		$id = $this->budgets()->create($this->userId, 'Both', 100.0, 'monthly', [$this->food], [$this->joint])->getId();
		$mapper = $this->service(AccountMapper::class);
		foreach ([$this->joint, $this->personal] as $accountId) {
			$account = $mapper->find($accountId, $this->userId);
			$account->setExcludedFromReports(true);
			$mapper->update($account);
		}
		$this->budgets()->update($this->userId, $id, 'Renamed', 100.0, 'monthly', [$this->food], [$this->joint]);
		$this->assertSame([$this->joint], $this->row()['accountIds']);
		$this->expectExceptionMessage('Personal is left out of reports');
		$this->budgets()->update($this->userId, $id, 'Both', 100.0, 'monthly', [$this->food], [$this->joint, $this->personal]);
	}

	public function testABudgetWhoseAccountsAreGoneCountsNothing(): void {
		$budget = $this->budgets()->create($this->userId, 'Personal', 100.0, 'monthly', [$this->food, $this->fun], [$this->personal]);
		$budget->setIds($budget->categoryIds(), [999999]); // as after the account is deleted
		$this->service(CombinedBudgetMapper::class)->update($budget);
		$row = $this->row();
		$this->assertSame([], $row['accountIds']);
		$this->assertEqualsWithDelta(0.0, $row['spent'], 0.001);
	}

	public function testItAlertsAndLeavesTheCategoryBudgetsAlone(): void {
		$before = $this->service(BudgetStatusService::class)->forMonth($this->userId, $this->month);
		$summary = $this->service(BudgetAlertService::class)->getSummary($this->userId);
		$id = $this->budgets()->create($this->userId, 'Tight', 50.0, 'monthly', [$this->food, $this->fun], null)->getId();

		$alerts = $this->service(BudgetAlertService::class)->getAlerts($this->userId);
		$this->assertCount(1, $alerts);
		$alert = $alerts[0];
		$this->assertSame($id, $alert['combinedBudgetId']);
		$this->assertNull($alert['categoryId']);
		$this->assertSame('danger', $alert['severity']);
		$this->assertEqualsWithDelta(72.0, $alert['spent'], 0.001);
		$this->assertSame($before, $this->service(BudgetStatusService::class)->forMonth($this->userId, $this->month));
		$this->assertSame($summary, $this->service(BudgetAlertService::class)->getSummary($this->userId));
	}

	public function testOnlyWhatTheUserCanSeeIsAccepted(): void {
		$income = $this->makeCategory(['name' => 'Pay', 'type' => 'income']);
		foreach ([[[$income], null], [[999999], null], [[$this->food], [999999]], [[$this->food], []]] as [$categories, $accounts]) {
			try {
				$this->budgets()->create($this->userId, 'x', 10.0, 'monthly', $categories, $accounts);
				$this->fail('Expected a refusal');
			} catch (\InvalidArgumentException) {
				$this->addToAssertionCount(1);
			}
		}
		$id = $this->budgets()->create($this->userId, 'Mine', 10.0, 'monthly', [$this->food, 999999], null)->getId();
		$this->assertSame([$this->food], $this->row()['categoryIds']);
		$this->expectException(DoesNotExistException::class);
		$this->budgets()->delete('someone-else', $id);
	}

	public function testADeletedCategoryStopsCounting(): void {
		$this->budgets()->create($this->userId, 'Both', 100.0, 'monthly', [$this->food, $this->fun], null);
		$empty = $this->makeCategory(['name' => 'Empty']);
		$this->budgets()->update($this->userId, $this->row()['id'], 'Both', 100.0, 'monthly', [$empty, $this->fun], null);
		$this->service(CategoryService::class)->delete($empty, $this->userId);
		$this->assertSame([$this->fun], $this->row()['categoryIds']);
		$this->assertEqualsWithDelta(27.0, $this->row()['spent'], 0.001);
	}
}
