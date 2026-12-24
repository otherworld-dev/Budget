<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Db\MonthBudgetMapper;
use OCA\Budget\Service\Bill\BudgetCalendarEstimates;
use OCA\Budget\Service\BudgetAlertService;
use OCA\Budget\Service\BudgetStatusService;
use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\Report\ReportAggregator;
use OCA\Budget\Tests\Integration\IntegrationTestCase;
use OCP\AppFramework\Db\DoesNotExistException;

/**
 * A budget for one month only (#507): every surface uses it for that month,
 * and the normal budget applies again after it.
 */
class OneMonthBudgetTest extends IntegrationTestCase {
	private int $food;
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
		$account = $this->makeAccount(['name' => 'Joint'])->getId();
		$this->food = $this->makeCategory([
			'name' => 'Food', 'budget_amount' => '100', 'budget_period' => 'monthly',
			'budget_rollover' => true, 'rollover_start' => $this->last,
		]);
		$this->car = $this->makeCategory(['name' => 'Car', 'budget_amount' => '1200', 'budget_period' => 'yearly', 'show_in_calendar' => true]);
		$this->makeTransaction($account, ['category_id' => $this->food, 'amount' => '60.00', 'date' => $this->last . '-01']);
		$this->makeTransaction($account, ['category_id' => $this->car, 'amount' => '150.00', 'date' => $this->month . '-01']);
	}

	private function set(int $category, string $month, ?float $amount): void {
		$this->service(CategoryService::class)->setOneMonthBudget($this->userId, $category, $month, $amount);
	}

	private function entry(int $category, string $month): array {
		return $this->service(CategoryService::class)->resolveEffectiveBudgets($this->userId, $month)[$category];
	}

	private function row(array $rows, int $category): ?array {
		return array_column($rows, null, 'categoryId')[$category] ?? null;
	}

	public function testEverySurfaceUsesItForThatMonthOnly(): void {
		$this->assertArrayNotHasKey('oneMonth', $this->entry($this->car, $this->month));
		$this->set($this->car, $this->month, 140.0);
		$this->set($this->car, $this->month, 140.0); // the same again is no error

		$entry = $this->entry($this->car, $this->month);
		$this->assertTrue($entry['oneMonth']);
		$this->assertSame(['monthly', 140.0, 'yearly'], [$entry['period'], $entry['available'], $entry['normal']['period']]);
		$this->assertEqualsWithDelta(1200.0, (float)$entry['normal']['amount'], 0.001);
		$this->assertEqualsWithDelta(1200.0, $this->entry($this->car, $this->next)['available'], 0.001);

		$status = $this->service(BudgetStatusService::class);
		$this->assertEqualsWithDelta(140.0, (float)$this->row($status->forMonth($this->userId, $this->month)['categories'], $this->car)['budgeted'], 0.001);
		$this->assertEqualsWithDelta(100.0, (float)$status->monthlyBaseBudgets($this->userId)[$this->car], 0.001);

		$alert = $this->row($this->service(BudgetAlertService::class)->getAlerts($this->userId), $this->car);
		$this->assertSame(['danger', 140.0], [$alert['severity'], $alert['budgetAmount']]);

		$report = $this->service(ReportAggregator::class);
		$figure = fn (string $from, string $to): float => $this->row($report->getBudgetReport($this->userId, $from, $to)['categories'], $this->car)['budgeted'];
		$this->assertEqualsWithDelta(140.0, $figure($this->month . '-01', date('Y-m-t')), 0.001);
		// Two months: the normal 100 and this one's 140
		$this->assertEqualsWithDelta(240.0, $figure($this->last . '-01', date('Y-m-t')), 0.001);

		$calendar = $this->service(BudgetCalendarEstimates::class)->forMonths($this->userId, [$this->month, $this->next]);
		$this->assertEqualsWithDelta(140.0, (float)$calendar['rows'][0]['amounts'][$this->month], 0.001);
		$this->assertEqualsWithDelta(100.0, (float)$calendar['rows'][0]['amounts'][$this->next], 0.001);
	}

	public function testAnEnvelopeCarriesFromIt(): void {
		$this->assertEqualsWithDelta(40.0, $this->entry($this->food, $this->month)['carried'], 0.001);
		$this->set($this->food, $this->last, 200.0);
		$this->assertEqualsWithDelta(140.0, $this->entry($this->food, $this->month)['carried'], 0.001);
	}

	public function testAnAdjustmentFromTheMonthDoesNotKeepIt(): void {
		$this->set($this->food, $this->month, 500.0);
		$this->service(CategoryService::class)->createBudgetSnapshot($this->userId, $this->month);
		$this->assertEqualsWithDelta(500.0, (float)$this->entry($this->food, $this->month)['amount'], 0.001);
		$this->assertEqualsWithDelta(100.0, (float)$this->entry($this->food, $this->next)['amount'], 0.001);
	}

	public function testItCanBeRemovedAndGoesWithItsCategory(): void {
		$this->set($this->food, $this->month, 500.0);
		$this->set($this->food, $this->month, null);
		$this->assertArrayNotHasKey('oneMonth', $this->entry($this->food, $this->month));

		$spare = $this->makeCategory(['name' => 'Spare']);
		$this->set($spare, $this->month, 5.0);
		$this->service(CategoryService::class)->delete($spare, $this->userId);
		$this->assertSame([], $this->service(MonthBudgetMapper::class)->findAll($this->userId));
	}

	public function testAnotherUsersCategoryIsRefused(): void {
		$this->expectException(DoesNotExistException::class);
		$this->service(CategoryService::class)->setOneMonthBudget('someone-else', $this->food, $this->month, 5.0);
	}
}
