<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\ReconciliationSession;
use OCA\Budget\Db\ReconciliationSessionMapper;
use OCA\Budget\Db\TransactionReconciliationQueries;
use OCA\Budget\Service\AuditService;
use OCA\Budget\Service\ReconciliationConflictException;
use OCA\Budget\Service\ReconciliationService;
use OCP\IL10N;
use PHPUnit\Framework\TestCase;

class ReconciliationServiceTest extends TestCase {
	private ReconciliationService $service;
	private ReconciliationSessionMapper $sessionMapper;
	private TransactionReconciliationQueries $reconciliationQueries;
	private AccountMapper $accountMapper;
	private AuditService $auditService;
	private Account $account;

	private const USER = 'alice';
	private const ACCOUNT = 7;

	protected function setUp(): void {
		$this->sessionMapper = $this->createMock(ReconciliationSessionMapper::class);
		$this->reconciliationQueries = $this->createMock(TransactionReconciliationQueries::class);
		$this->accountMapper = $this->createMock(AccountMapper::class);
		$this->auditService = $this->createMock(AuditService::class);
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnCallback(fn (string $text, array $params = []) => vsprintf(str_replace('%1$s', '%s', $text), $params));

		$account = new Account();
		$account->setId(self::ACCOUNT);
		$account->setOpeningBalance(1000.0);
		$this->account = $account;
		$this->accountMapper->method('find')->with(self::ACCOUNT, self::USER)->willReturn($account);
		$this->accountMapper->method('update')->willReturnArgument(0);

		$this->service = new ReconciliationService(
			$this->sessionMapper,
			$this->reconciliationQueries,
			$this->accountMapper,
			$this->auditService,
			$l
		);
	}

	private function makeSession(array $overrides = []): ReconciliationSession {
		$session = new ReconciliationSession();
		$defaults = [
			'id' => 11,
			'accountId' => self::ACCOUNT,
			'userId' => self::USER,
			'statementDate' => '2026-06-30',
			'statementBalance' => '1500.00',
			'startingBalance' => '1000.00',
			'status' => ReconciliationSession::STATUS_IN_PROGRESS,
			'reconciledCount' => 0,
			'createdAt' => '2026-06-12 10:00:00',
		];
		foreach (array_merge($defaults, $overrides) as $key => $value) {
			$session->{'set' . ucfirst($key)}($value);
		}
		return $session;
	}

	// ── ticking a whole statement at once (#374) ────────────────────

	// A first reconciliation anchors on the opening balance, so everything in
	// the ledger has to be ticked to reach a zero difference. On a real
	// account that was 860 rows at 25 to a page.
	public function testTickAllUpToStatementDateTicksEverythingOnOrBeforeIt(): void {
		$session = $this->makeSession();
		$this->sessionMapper->method('findInProgress')->willReturn($session);
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(500.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1, 2, 3]);

		$this->reconciliationQueries->expects($this->once())
			->method('tickAllUpTo')
			->with(self::ACCOUNT, '2026-06-30', 11)
			->willReturn(3);

		$state = $this->service->tickAllUpToStatementDate(self::ACCOUNT, self::USER);

		$this->assertSame(3, $state['tickedCount']);
		$this->assertSame(1500.0, $state['clearedBalance']);
		$this->assertTrue($state['isBalanced']);
	}

	public function testTickAllUpToStatementDateNeedsASession(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->reconciliationQueries->expects($this->never())->method('tickAllUpTo');

		$this->expectException(\InvalidArgumentException::class);
		$this->service->tickAllUpToStatementDate(self::ACCOUNT, self::USER);
	}

	// The bar offers the button only when there is something left to tick, so
	// the count has to travel with the session state.
	public function testSessionStateCarriesTheUntickedCountUpToTheStatementDate(): void {
		$session = $this->makeSession();
		$this->sessionMapper->method('findInProgress')->willReturn($session);
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([]);
		$this->reconciliationQueries->method('countUntickedBefore')
			->with(self::ACCOUNT, '2026-06-30')
			->willReturn(860);

		$state = $this->service->getActiveSession(self::ACCOUNT, self::USER);

		$this->assertSame(860, $state['untickedCount']);
	}

	public function testFirstSessionAnchorIsOpeningPlusReconciledNet(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->sessionMapper->method('findLastCompleted')->willReturn(null);
		// Only what the statement covers: a row reconciled with a later date
		// belongs to a later statement (#473)
		$this->reconciliationQueries->method('getReconciledNetChange')->with(self::ACCOUNT, '2026-06-30')->willReturn(250.0);
		$this->sessionMapper->method('insert')->willReturnCallback(function (ReconciliationSession $s) {
			$s->setId(11);
			return $s;
		});
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([]);

		$state = $this->service->startSession(self::ACCOUNT, self::USER, 1500.0, '2026-06-30');

		$this->assertSame(1250.0, $state['session']['startingBalance']);
		// difference = 1500 − (1250 + 0)
		$this->assertSame(250.0, $state['difference']);
		$this->assertFalse($state['isBalanced']);
	}

	public function testNextSessionAnchorsOnLastStatementBalance(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->sessionMapper->method('findLastCompleted')->willReturn(
			$this->makeSession(['statementBalance' => '1234.56', 'status' => ReconciliationSession::STATUS_COMPLETED])
		);
		$this->reconciliationQueries->expects($this->never())->method('getReconciledNetChange');
		$this->reconciliationQueries->method('getReconciledOutsideSessionsNetChange')
			->with(self::ACCOUNT, '2026-06-30', '2026-07-31')
			->willReturn(0.0);
		$this->sessionMapper->method('insert')->willReturnCallback(function (ReconciliationSession $s) {
			$s->setId(12);
			return $s;
		});
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([]);

		$state = $this->service->startSession(self::ACCOUNT, self::USER, 1500.0, '2026-07-31');

		$this->assertSame(1234.56, $state['session']['startingBalance']);
	}

	// Rows marked reconciled outside a session since the last statement can't
	// be ticked, so the next statement starts from them too, or nothing can
	// bring the difference to zero (#473).
	public function testNextSessionAnchorAddsRowsReconciledOutsideASession(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->sessionMapper->method('findLastCompleted')->willReturn(
			$this->makeSession(['statementBalance' => '1234.56', 'status' => ReconciliationSession::STATUS_COMPLETED])
		);
		$this->reconciliationQueries->method('getReconciledOutsideSessionsNetChange')
			->with(self::ACCOUNT, '2026-06-30', '2026-07-31')
			->willReturn(-34.56);
		$this->sessionMapper->method('insert')->willReturnCallback(function (ReconciliationSession $s) {
			$s->setId(12);
			return $s;
		});
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([]);

		$state = $this->service->startSession(self::ACCOUNT, self::USER, 1200.0, '2026-07-31');

		$this->assertSame(1200.0, $state['session']['startingBalance']);
		$this->assertTrue($state['isBalanced']);
	}

	public function testStartConflictsWhenSessionInProgress(): void {
		$this->sessionMapper->method('findInProgress')->willReturn($this->makeSession());
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([]);

		$this->expectException(ReconciliationConflictException::class);
		$this->service->startSession(self::ACCOUNT, self::USER, 1500.0, '2026-06-30');
	}

	public function testTickedSumDrivesDifference(): void {
		$this->sessionMapper->method('findInProgress')->willReturn($this->makeSession());
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(500.0);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1, 2, 3]);

		$state = $this->service->getActiveSession(self::ACCOUNT, self::USER);

		// difference = 1500 − (1000 + 500) = 0 → balanced
		$this->assertSame(0.0, $state['difference']);
		$this->assertTrue($state['isBalanced']);
		$this->assertSame(3, $state['tickedCount']);
		$this->assertSame(1500.0, $state['clearedBalance']);
	}

	public function testCompleteRejectsUnbalancedSession(): void {
		$this->sessionMapper->method('findInProgress')->willReturn($this->makeSession());
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(100.0); // difference 400
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1]);
		$this->reconciliationQueries->expects($this->never())->method('markSessionReconciled');

		$this->expectException(\InvalidArgumentException::class);
		$this->service->complete(self::ACCOUNT, self::USER);
	}

	public function testCompleteMarksReconciledAndStampsAccount(): void {
		$session = $this->makeSession();
		$this->sessionMapper->method('findInProgress')->willReturn($session);
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(500.0); // balanced
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1, 2]);
		$this->reconciliationQueries->method('countUntickedBefore')->willReturn(3);
		$this->reconciliationQueries->expects($this->once())->method('markSessionReconciled')->with(11)->willReturn(2);
		$this->sessionMapper->expects($this->once())->method('update')
			->willReturnCallback(function (ReconciliationSession $s) {
				$this->assertSame(ReconciliationSession::STATUS_COMPLETED, $s->getStatus());
				$this->assertSame(2, $s->getReconciledCount());
				$this->assertNotNull($s->getCompletedAt());
				return $s;
			});
		$this->accountMapper->expects($this->once())->method('update')
			->willReturnCallback(function (Account $a) {
				$this->assertNotNull($a->getLastReconciled());
				return $a;
			});
		$this->auditService->expects($this->once())->method('log')
			->with(self::USER, 'reconciliation_completed', 'account', self::ACCOUNT, $this->anything());

		$result = $this->service->complete(self::ACCOUNT, self::USER);

		$this->assertSame(2, $result['reconciledCount']);
		$this->assertSame(3, $result['untickedBeforeStatementDate']);
	}

	public function testCancelReleasesTickedTransactions(): void {
		$session = $this->makeSession();
		$this->sessionMapper->method('findInProgress')->willReturn($session);
		$this->reconciliationQueries->expects($this->once())->method('clearSession')->with(11);
		$this->sessionMapper->expects($this->once())->method('delete')->with($session);

		$this->service->cancel(self::ACCOUNT, self::USER);
	}

	public function testTickRejectsOversizedBatch(): void {
		$this->sessionMapper->method('findInProgress')->willReturn($this->makeSession());

		$this->expectException(\InvalidArgumentException::class);
		$this->service->tick(self::ACCOUNT, self::USER, range(1, 501), true);
	}

	public function testTickWithoutActiveSessionFails(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);

		$this->expectException(\InvalidArgumentException::class);
		$this->service->tick(self::ACCOUNT, self::USER, [1], true);
	}

	public function testStartRejectsInvalidDate(): void {
		$this->sessionMapper->method('findInProgress')->willReturn(null);

		$this->expectException(\InvalidArgumentException::class);
		$this->service->startSession(self::ACCOUNT, self::USER, 1500.0, 'not-a-date');
	}

	// ── the account currency's precision (#511) ────────────────────

	private function startBtcSession(float $statementBalance, float $tickedSum): array {
		$this->account->setCurrency('BTC');
		$this->account->setOpeningBalance(0.0);
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->sessionMapper->method('findLastCompleted')->willReturn(null);
		$this->reconciliationQueries->method('getReconciledNetChange')->willReturn(0.0);
		$this->sessionMapper->method('insert')->willReturnCallback(function (ReconciliationSession $s) {
			$s->setId(11);
			return $s;
		});
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn($tickedSum);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1]);

		return $this->service->startSession(self::ACCOUNT, self::USER, $statementBalance, '2026-12-01');
	}

	// 0.07500000 BTC was stored as 0.08 and could never balance
	public function testABtcStatementBalanceKeepsItsEightDecimals(): void {
		$state = $this->startBtcSession(0.075, 0.075);

		$this->assertSame(0.075, $state['session']['statementBalance']);
		$this->assertSame(0.0, $state['difference']);
		$this->assertTrue($state['isBalanced']);
		$this->assertSame('BTC', $state['currency']);
	}

	// ±0.005 is half a penny, but 0.004 BTC is a real amount of money
	public function testABtcSessionOutBy0004IsNotBalanced(): void {
		$state = $this->startBtcSession(0.075, 0.071);

		$this->assertSame(0.004, $state['difference']);
		$this->assertFalse($state['isBalanced']);
	}

	public function testABtcSessionOutByOneSatoshiIsNotBalanced(): void {
		$state = $this->startBtcSession(0.075, 0.07499999);

		$this->assertSame(0.00000001, $state['difference']);
		$this->assertFalse($state['isBalanced']);
	}

	public function testCompletingAnUnbalancedBtcSessionNamesTheDifferenceInFull(): void {
		$this->account->setCurrency('BTC');
		$this->sessionMapper->method('findInProgress')->willReturn(
			$this->makeSession(['statementBalance' => '0.07500000', 'startingBalance' => '0.00000000'])
		);
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(0.0745);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1]);

		$this->expectException(\InvalidArgumentException::class);
		$this->expectExceptionMessage('0.00050000 left to resolve');
		$this->service->complete(self::ACCOUNT, self::USER);
	}

	// Fiat is worked at 2dp exactly as before
	public function testAGbpStatementBalanceIsStillRoundedToPence(): void {
		$this->account->setCurrency('GBP');
		$this->sessionMapper->method('findInProgress')->willReturn(null);
		$this->sessionMapper->method('findLastCompleted')->willReturn(null);
		$this->reconciliationQueries->method('getReconciledNetChange')->willReturn(0.0);
		$this->sessionMapper->expects($this->once())->method('insert')->willReturnCallback(function (ReconciliationSession $s) {
			$this->assertSame('1500.13', $s->getStatementBalance());
			$this->assertSame('1000.00', $s->getStartingBalance());
			$s->setId(11);
			return $s;
		});
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(500.13);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1]);

		$state = $this->service->startSession(self::ACCOUNT, self::USER, 1500.126, '2026-06-30');

		$this->assertSame(0.0, $state['difference']);
		$this->assertTrue($state['isBalanced']);
		$this->assertSame('GBP', $state['currency']);
	}

	public function testAGbpSessionOutByOnePennyIsNotBalanced(): void {
		$this->account->setCurrency('GBP');
		$this->sessionMapper->method('findInProgress')->willReturn($this->makeSession());
		$this->reconciliationQueries->method('getSessionTickedSum')->willReturn(499.99);
		$this->reconciliationQueries->method('getSessionTransactionIds')->willReturn([1]);

		$state = $this->service->getActiveSession(self::ACCOUNT, self::USER);

		$this->assertSame(0.01, $state['difference']);
		$this->assertFalse($state['isBalanced']);
	}

	public function testAZeroDecimalCurrencyIsStillWorkedAtTwoPlaces(): void {
		$this->account->setCurrency('JPY');

		$this->assertSame(2, ReconciliationService::scaleFor($this->account));
		$this->assertSame('0.005', ReconciliationService::tolerance(2));
		$this->assertSame('0.000000005', ReconciliationService::tolerance(8));
	}
}
