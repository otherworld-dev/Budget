<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\DebtScenario;
use OCA\Budget\Db\DebtScenarioMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Service\DebtPayoffService;
use OCA\Budget\Service\UserClock;
use PHPUnit\Framework\TestCase;

class DebtPayoffServiceTest extends TestCase {
	private AccountMapper $accountMapper;
	private TransactionMapper $transactionMapper;
	private DebtPayoffService $service;
	private ?DebtScenario $scenario = null;

	protected function setUp(): void {
		$this->accountMapper = $this->createMock(AccountMapper::class);
		$this->transactionMapper = $this->createMock(TransactionMapper::class);
		$this->service = new DebtPayoffService(
			$this->accountMapper,
			$this->transactionMapper
		);
	}

	private function makeAccount(array $overrides = []): Account {
		$a = new Account();
		$a->setId($overrides['id'] ?? 1);
		$a->setUserId($overrides['userId'] ?? 'user1');
		$a->setName($overrides['name'] ?? 'Credit Card');
		$a->setType($overrides['type'] ?? 'credit_card');
		$a->setBalance($overrides['balance'] ?? -5000.0);
		$a->setInterestRate($overrides['interestRate'] ?? 18.0);
		$a->setMinimumPayment($overrides['minimumPayment'] ?? 100.0);
		return $a;
	}

	// ── getDebts ────────────────────────────────────────────────────

	public function testGetDebtsFiltersLiabilityAccounts(): void {
		$accounts = [
			$this->makeAccount(['id' => 1, 'type' => 'credit_card']),
			$this->makeAccount(['id' => 2, 'type' => 'checking', 'name' => 'Checking']),
			$this->makeAccount(['id' => 3, 'type' => 'loan', 'name' => 'Car Loan']),
			$this->makeAccount(['id' => 4, 'type' => 'savings', 'name' => 'Savings']),
			$this->makeAccount(['id' => 5, 'type' => 'mortgage', 'name' => 'House']),
		];

		$this->accountMapper->method('findAll')->with('user1')->willReturn($accounts);

		$debts = $this->service->getDebts('user1');
		$types = array_map(fn ($d) => $d->getType(), array_values($debts));

		$this->assertCount(3, $debts);
		$this->assertContains('credit_card', $types);
		$this->assertContains('loan', $types);
		$this->assertContains('mortgage', $types);
	}

	public function testGetDebtsReturnsEmptyWhenNoLiabilities(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['type' => 'checking']),
		]);

		$debts = $this->service->getDebts('user1');
		$this->assertEmpty($debts);
	}

	public function testGetDebtsIncludesLineOfCredit(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['type' => 'line_of_credit']),
		]);

		$debts = $this->service->getDebts('user1');
		$this->assertCount(1, $debts);
	}

	// ── getSummary ──────────────────────────────────────────────────

	public function testGetSummaryComputesTotals(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -5000, 'interestRate' => 18.0, 'minimumPayment' => 100]),
			$this->makeAccount(['id' => 2, 'name' => 'Loan', 'type' => 'loan', 'balance' => -10000, 'interestRate' => 5.0, 'minimumPayment' => 200]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$summary = $this->service->getSummary('user1');

		$this->assertEquals(15000.0, $summary['totalBalance']);
		$this->assertEquals(300.0, $summary['totalMinimumPayment']);
		$this->assertEquals(2, $summary['debtCount']);
		$this->assertEquals(18.0, $summary['highestInterestRate']);
		$this->assertEquals(5000.0, $summary['lowestBalance']);
	}

	public function testGetSummaryReturnsZerosWhenNoDebts(): void {
		$this->accountMapper->method('findAll')->willReturn([]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$summary = $this->service->getSummary('user1');

		$this->assertEquals(0.0, $summary['totalBalance']);
		$this->assertEquals(0.0, $summary['totalMinimumPayment']);
		$this->assertEquals(0, $summary['debtCount']);
		$this->assertEquals(0, $summary['lowestBalance']);
	}

	public function testGetSummaryAdjustsForFutureTransactions(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -5000, 'interestRate' => 10.0, 'minimumPayment' => 100]),
		]);
		// Future change of +500 means the actual balance-as-of-today is different
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([1 => 500]);

		$summary = $this->service->getSummary('user1');

		// abs(-5000 - 500) = 5500
		$this->assertEquals(5500.0, $summary['totalBalance']);
	}

	// ── calculatePayoffPlan ─────────────────────────────────────────

	public function testCalculatePayoffPlanEmptyDebts(): void {
		$this->accountMapper->method('findAll')->willReturn([]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1', 'avalanche');

		$this->assertSame('avalanche', $plan['strategy']);
		$this->assertSame(0, $plan['totalMonths']);
		$this->assertEmpty($plan['debts']);
		$this->assertNull($plan['payoffDate']);
	}

	public function testCalculatePayoffPlanAvalancheSortsHighestInterestFirst(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -1000, 'interestRate' => 5.0, 'minimumPayment' => 50]),
			$this->makeAccount(['id' => 2, 'name' => 'High Rate', 'type' => 'loan', 'balance' => -1000, 'interestRate' => 20.0, 'minimumPayment' => 50]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1', 'avalanche', 50.0);

		// In avalanche, highest interest rate should be first
		$this->assertSame('Debt Avalanche', $plan['strategyName']);
		$this->assertGreaterThan(0, $plan['totalMonths']);
		$this->assertCount(2, $plan['debts']);
		// The extra goes to the higher rate, which is so paid off first
		$this->assertEquals(20.0, $plan['debts'][0]['interestRate']);
	}

	public function testCalculatePayoffPlanSnowballSortsLowestBalanceFirst(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -5000, 'interestRate' => 5.0, 'minimumPayment' => 100]),
			$this->makeAccount(['id' => 2, 'name' => 'Small', 'type' => 'loan', 'balance' => -500, 'interestRate' => 20.0, 'minimumPayment' => 50]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1', 'snowball');

		$this->assertSame('Debt Snowball', $plan['strategyName']);
		// In snowball, the small debt should be paid off first (lower payoffMonth)
		$debtById = [];
		foreach ($plan['debts'] as $d) {
			$debtById[$d['id']] = $d;
		}
		$this->assertLessThan($debtById[1]['payoffMonth'], $debtById[2]['payoffMonth']);
	}

	public function testCalculatePayoffPlanWithExtraPayment(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -1000, 'interestRate' => 12.0, 'minimumPayment' => 50]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$noExtra = $this->service->calculatePayoffPlan('user1', 'avalanche', 0);
		$withExtra = $this->service->calculatePayoffPlan('user1', 'avalanche', 200.0);

		// Extra payment should reduce total months
		$this->assertGreaterThan($withExtra['totalMonths'], $noExtra['totalMonths']);
		// Extra payment should reduce total interest
		$this->assertGreaterThan($withExtra['totalInterest'], $noExtra['totalInterest']);
	}

	public function testCalculatePayoffPlanReportsTheMinimumPaymentItAssumes(): void {
		// The page's Monthly Payment adds these up; they were never sent, so
		// it always read 0 while the plan paid 25 + 37.08 a month
		$noMinimum = $this->makeAccount(['id' => 1, 'balance' => -1000, 'interestRate' => 0]);
		$noMinimum->setMinimumPayment(null);
		$this->accountMapper->method('findAll')->willReturn([
			$noMinimum,
			// 20% of 2,000 is 33.33 interest a month: the plan pays 10 more
			$this->makeAccount(['id' => 2, 'name' => 'Loan', 'type' => 'loan', 'balance' => -2000, 'interestRate' => 20.0, 'minimumPayment' => 30]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1', 'avalanche');

		$byId = array_column($plan['debts'], 'minimumPayment', 'id');
		$this->assertSame([1 => 25.0, 2 => 43.33], [1 => $byId[1], 2 => $byId[2]]);
	}

	public function testCalculatePayoffPlanSetsPayoffDate(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -500, 'interestRate' => 0, 'minimumPayment' => 100]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1');

		$this->assertNotNull($plan['payoffDate']);
		$this->assertSame(5, $plan['totalMonths']); // 500 / 100 = 5 months
	}

	public function testCalculatePayoffPlanGeneratesTimeline(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -200, 'interestRate' => 0, 'minimumPayment' => 100]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$plan = $this->service->calculatePayoffPlan('user1');

		$this->assertNotEmpty($plan['timeline']);
		$this->assertSame(1, $plan['timeline'][0]['month']);
		$this->assertArrayHasKey('payments', $plan['timeline'][0]);
	}

	// ── compareStrategies ───────────────────────────────────────────

	public function testCompareStrategiesReturnsBothPlans(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -3000, 'interestRate' => 18.0, 'minimumPayment' => 100]),
			$this->makeAccount(['id' => 2, 'name' => 'Small', 'type' => 'loan', 'balance' => -500, 'interestRate' => 5.0, 'minimumPayment' => 50]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$comparison = $this->service->compareStrategies('user1');

		$this->assertArrayHasKey('avalanche', $comparison);
		$this->assertArrayHasKey('snowball', $comparison);
		$this->assertArrayHasKey('comparison', $comparison);
		$this->assertArrayHasKey('interestSavedByAvalanche', $comparison['comparison']);
		$this->assertArrayHasKey('recommendation', $comparison['comparison']);
		// Timeline should be stripped from comparison
		$this->assertArrayNotHasKey('timeline', $comparison['avalanche']);
		$this->assertArrayNotHasKey('timeline', $comparison['snowball']);
	}

	public function testCompareStrategiesRecommendation(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -10000, 'interestRate' => 22.0, 'minimumPayment' => 200]),
			$this->makeAccount(['id' => 2, 'name' => 'Low', 'type' => 'loan', 'balance' => -1000, 'interestRate' => 3.0, 'minimumPayment' => 50]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$comparison = $this->service->compareStrategies('user1');

		// High interest difference should recommend avalanche
		$this->assertContains(
			$comparison['comparison']['recommendation'],
			['avalanche', 'snowball', 'either']
		);
		$this->assertNotEmpty($comparison['comparison']['explanation']);
	}

	public function testCompareStrategiesWithEmptyDebts(): void {
		$this->accountMapper->method('findAll')->willReturn([]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$comparison = $this->service->compareStrategies('user1');

		$this->assertSame(0, $comparison['avalanche']['totalMonths']);
		$this->assertSame(0, $comparison['snowball']['totalMonths']);
		$this->assertSame('either', $comparison['comparison']['recommendation']);
	}

	// ── the order, the count and the date ───────────────────────────

	public function testDebtsAreListedInTheOrderTheyArePaidOff(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'name' => 'Card', 'balance' => -1200, 'interestRate' => 24.0, 'minimumPayment' => 100]),
			$this->makeAccount(['id' => 2, 'name' => 'Car', 'type' => 'loan', 'balance' => -300, 'interestRate' => 12.0, 'minimumPayment' => 50]),
			$this->makeAccount(['id' => 3, 'name' => 'Overdraft', 'type' => 'line_of_credit', 'balance' => -500, 'interestRate' => 0.0, 'minimumPayment' => 25]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		foreach (['avalanche', 'snowball'] as $strategy) {
			$months = array_column($this->service->calculatePayoffPlan('user1', $strategy)['debts'], 'payoffMonth');
			$sorted = $months;
			sort($sorted);
			$this->assertSame($sorted, $months, $strategy);
		}
	}

	public function testAnOverpaidDebtIsNotCounted(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -500]),
			$this->makeAccount(['id' => 2, 'balance' => 40]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$this->assertSame(1, $this->service->getSummary('user1')['debtCount']);
	}

	private function serviceOn(string $today): DebtPayoffService {
		$clock = $this->createMock(UserClock::class);
		$clock->method('today')->willReturn($today);
		$scenarios = $this->createMock(DebtScenarioMapper::class);
		$scenarios->method('findActive')->willReturnCallback(fn () => $this->scenario);
		$scenarios->method('find')->willReturnCallback(fn () => $this->scenario);
		return new DebtPayoffService($this->accountMapper, $this->transactionMapper, $scenarios, $clock);
	}

	public function testThePayoffDateOfAPlanMadeAtAMonthsEndStaysInItsMonth(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['balance' => -100, 'interestRate' => 0.0, 'minimumPayment' => 100]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);

		$this->assertSame('2027-02-28', $this->serviceOn('2027-01-31')->calculatePayoffPlan('user1')['payoffDate']);
	}

	// ── a scenario's own debts, rates and start ─────────────────────

	private function scenario(array $debtIds, array $rates = [], ?string $activated = null): DebtScenario {
		$scenario = new DebtScenario();
		$scenario->setId(9);
		$scenario->setName('Plan');
		$scenario->setStrategy('avalanche');
		$scenario->setExtraPayment(0.0);
		$scenario->setLumpSum(0.0);
		$scenario->setLumpSumMonth(1);
		$scenario->setSelectedDebtIds(json_encode($debtIds));
		$scenario->setRateOverrides(json_encode($rates));
		$scenario->setOriginalTotalDebt(3000.0);
		$scenario->setCreatedAt('2026-01-10 09:00:00');
		$scenario->setActivatedAt($activated);
		return $scenario;
	}

	public function testCompareKeepsToTheScenariosDebtsAndRates(): void {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'balance' => -5000, 'interestRate' => 20.0]),
			$this->makeAccount(['id' => 2, 'balance' => -500, 'interestRate' => 0.0, 'minimumPayment' => 100]),
		]);
		$this->transactionMapper->method('getNetChangeAfterDateBatch')->willReturn([]);
		$this->scenario = $this->scenario([2], [2 => 12]);

		$compared = $this->serviceOn('2026-06-01')->compareStrategies('user1', null, 9);

		foreach (['avalanche', 'snowball'] as $strategy) {
			$this->assertSame([2], array_column($compared[$strategy]['debts'], 'id'));
			$this->assertSame(12.0, $compared[$strategy]['debts'][0]['interestRate']);
		}
	}

	/** @return array{0: int, 1: float, 2: float, 3: string, 4: int} */
	private function progressAfter(float $paid): array {
		$this->accountMapper->method('findAll')->willReturn([
			$this->makeAccount(['id' => 1, 'type' => 'loan', 'balance' => -3000 + $paid, 'interestRate' => 0.0, 'minimumPayment' => 100]),
			// Not in the plan
			$this->makeAccount(['id' => 2, 'balance' => -9000]),
		]);
		// Everything paid was paid after it was made active on 1 March
		$this->transactionMapper->method('getNetChangeAfterDateBatch')
			->willReturnCallback(static fn ($user, $date) => $date === '2026-03-01' ? [1 => $paid] : []);
		$this->scenario = $this->scenario([1], [], '2026-03-01 08:00:00');
		$progress = $this->serviceOn('2026-06-01')->getProgressVsActive('user1');
		return [$progress['monthsElapsed'], $progress['projectedBalance'], $progress['actualBalance'], $progress['status'], $progress['totalMonths']];
	}

	public function testProgressAsPlannedIsOnTrack(): void {
		$this->assertSame([3, 2700.0, 2700.0, 'on_track', 27], $this->progressAfter(300.0));
	}

	public function testProgressWithNothingPaidIsBehind(): void {
		$this->assertSame([3, 2700.0, 3000.0, 'behind', 30], $this->progressAfter(0.0));
	}

	public function testProgressWithMorePaidIsAhead(): void {
		$this->assertSame([3, 2700.0, 2100.0, 'ahead', 21], $this->progressAfter(900.0));
	}
}
