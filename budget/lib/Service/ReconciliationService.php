<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\ReconciliationSession;
use OCA\Budget\Db\ReconciliationSessionMapper;
use OCA\Budget\Db\TransactionReconciliationQueries;
use OCA\Budget\Enum\Currency;
use OCP\IL10N;

/**
 * Statement reconciliation sessions.
 *
 * The difference is anchored on the PREVIOUS reconciliation, not the
 * account's current balance:
 *
 *   starting = last completed session's statement balance
 *              + net of rows reconciled outside a session since it
 *              (first session: opening balance + net of already-reconciled
 *              rows dated on or before the statement date)
 *   difference = statement balance − (starting + Σ ticked signed amounts)
 *
 * Ticking a transaction moves the difference; completing requires it to be
 * zero, within half a unit of the account currency's last decimal (±0.005
 * for fiat, ±0.000000005 for BTC: #511). Sessions persist (leave the page, resume later) and
 * completed sessions form the account's reconciliation history with
 * snapshotted balances.
 */
class ReconciliationService {

	public function __construct(
		private ReconciliationSessionMapper $sessionMapper,
		private TransactionReconciliationQueries $reconciliationQueries,
		private AccountMapper $accountMapper,
		private AuditService $auditService,
		private IL10N $l,
	) {
	}

	/**
	 * The active session for an account with live sums, or null.
	 */
	public function getActiveSession(int $accountId, string $userId): ?array {
		$account = $this->accountMapper->find($accountId, $userId); // ownership or 404

		$session = $this->sessionMapper->findInProgress($accountId, $userId);
		if ($session === null) {
			return null;
		}

		return $this->sessionState($session, $account);
	}

	/**
	 * Start a session. Throws SessionConflictException carrying the existing
	 * session when one is already in progress (the UI offers resume).
	 */
	public function startSession(int $accountId, string $userId, float $statementBalance, string $statementDate): array {
		$account = $this->accountMapper->find($accountId, $userId);
		$scale = self::scaleFor($account);

		$existing = $this->sessionMapper->findInProgress($accountId, $userId);
		if ($existing !== null) {
			throw new ReconciliationConflictException($this->sessionState($existing, $account));
		}

		if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $statementDate)) {
			throw new \InvalidArgumentException($this->l->t('Invalid statement date'));
		}

		$startingBalance = $this->computeStartingBalance($accountId, $userId, $account->getOpeningBalance(), $statementDate, $scale);

		$session = new ReconciliationSession();
		$session->setAccountId($accountId);
		$session->setUserId($userId);
		$session->setStatementDate($statementDate);
		$session->setStatementBalance(number_format($statementBalance, $scale, '.', ''));
		$session->setStartingBalance($startingBalance);
		$session->setStatus(ReconciliationSession::STATUS_IN_PROGRESS);
		$session->setReconciledCount(0);
		$session->setCreatedAt(date('Y-m-d H:i:s'));

		$session = $this->sessionMapper->insert($session);

		return $this->sessionState($session, $account);
	}

	/**
	 * Edit the statement balance/date of the active session.
	 */
	public function updateSession(int $accountId, string $userId, ?float $statementBalance, ?string $statementDate): array {
		[$session, $account] = $this->requireActiveSession($accountId, $userId);
		$scale = self::scaleFor($account);

		if ($statementBalance !== null) {
			$session->setStatementBalance(number_format($statementBalance, $scale, '.', ''));
		}
		if ($statementDate !== null) {
			if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $statementDate)) {
				throw new \InvalidArgumentException($this->l->t('Invalid statement date'));
			}
			$session->setStatementDate($statementDate);
			// What the statement starts from depends on its date
			$session->setStartingBalance(
				$this->computeStartingBalance($accountId, $userId, $account->getOpeningBalance(), $statementDate, $scale)
			);
		}
		$session = $this->sessionMapper->update($session);

		return $this->sessionState($session, $account);
	}

	/**
	 * Tick or untick transactions; returns authoritative live sums.
	 *
	 * @param int[] $transactionIds
	 */
	public function tick(int $accountId, string $userId, array $transactionIds, bool $ticked): array {
		[$session, $account] = $this->requireActiveSession($accountId, $userId);

		$transactionIds = array_values(array_unique(array_map('intval', $transactionIds)));
		if (count($transactionIds) > 500) {
			throw new \InvalidArgumentException($this->l->t('Too many transactions in one request (max 500)'));
		}

		if ($ticked) {
			$this->reconciliationQueries->tickIntoSession($accountId, $transactionIds, $session->getId());
		} else {
			$this->reconciliationQueries->untickFromSession($accountId, $transactionIds, $session->getId());
		}

		return $this->sessionState($session, $account);
	}

	/**
	 * Tick everything dated on or before the statement date.
	 *
	 * A first reconciliation anchors on the account's opening balance, so
	 * reaching a zero difference means ticking the whole ledger - 860 rows,
	 * 25 to a page, on the account in #374. Ticking is reversible and nothing
	 * is written to the transactions beyond the session link until Finish, so
	 * this is a starting point to correct from, not a commitment.
	 */
	public function tickAllUpToStatementDate(int $accountId, string $userId): array {
		[$session, $account] = $this->requireActiveSession($accountId, $userId);

		$this->reconciliationQueries->tickAllUpTo($accountId, $session->getStatementDate(), $session->getId());

		return $this->sessionState($session, $account);
	}

	/**
	 * Complete the session: requires the difference to be zero (±tolerance);
	 * marks ticked transactions reconciled and stamps the account.
	 */
	public function complete(int $accountId, string $userId): array {
		[$session, $account] = $this->requireActiveSession($accountId, $userId);
		$scale = self::scaleFor($account);

		$state = $this->sessionState($session, $account);
		if (!$state['isBalanced']) {
			throw new \InvalidArgumentException(
				$this->l->t('The difference must be zero before finishing — %1$s left to resolve', [
					number_format(abs($state['difference']), $scale),
				])
			);
		}

		$untickedBefore = $this->reconciliationQueries->countUntickedBefore($accountId, $session->getStatementDate());

		$reconciledCount = $this->reconciliationQueries->markSessionReconciled($session->getId());

		$now = date('Y-m-d H:i:s');
		$session->setStatus(ReconciliationSession::STATUS_COMPLETED);
		$session->setReconciledCount($reconciledCount);
		$session->setCompletedAt($now);
		$this->sessionMapper->update($session);

		$account->setLastReconciled($now);
		$this->accountMapper->update($account);

		$this->auditService->log($userId, 'reconciliation_completed', 'account', $accountId, [
			'sessionId' => $session->getId(),
			'statementDate' => $session->getStatementDate(),
			'statementBalance' => $session->getStatementBalance(),
			'reconciledCount' => $reconciledCount,
		]);

		return [
			'session' => $session->jsonSerialize(),
			'reconciledCount' => $reconciledCount,
			'untickedBeforeStatementDate' => $untickedBefore,
		];
	}

	/**
	 * Cancel the active session: release ticked transactions, drop the row.
	 */
	public function cancel(int $accountId, string $userId): void {
		[$session] = $this->requireActiveSession($accountId, $userId);

		$this->reconciliationQueries->clearSession($session->getId());
		$this->sessionMapper->delete($session);
	}

	/**
	 * Completed sessions, newest first.
	 */
	public function getHistory(int $accountId, string $userId, int $limit = 20, int $offset = 0): array {
		$this->accountMapper->find($accountId, $userId); // ownership or 404

		$sessions = $this->sessionMapper->findCompletedByAccount($accountId, $userId, min($limit, 100), $offset);
		return array_map(fn (ReconciliationSession $s) => $s->jsonSerialize(), $sessions);
	}

	/**
	 * The decimals a session is worked at: the account currency's own, never
	 * fewer than 2. Fiat stays at 2dp; BTC works at 8 (#511), the scale #331
	 * gave the account's balance and transactions.
	 */
	public static function scaleFor(Account $account): int {
		return max(2, Currency::decimalsFor($account->getCurrency()));
	}

	/**
	 * Half a unit of the last decimal: '0.005' at 2dp, '0.000000005' at 8dp.
	 * Within it the difference counts as zero.
	 */
	public static function tolerance(int $scale): string {
		return '0.' . str_repeat('0', $scale) . '5';
	}

	/**
	 * Session payload with live sums: ticked ids, ticked total, difference.
	 */
	private function sessionState(ReconciliationSession $session, Account $account): array {
		$scale = self::scaleFor($account);
		$tickedSum = $this->reconciliationQueries->getSessionTickedSum($session->getId());
		$tickedIds = $this->reconciliationQueries->getSessionTransactionIds($session->getId());

		// DECIMAL columns hydrate as float on some drivers (SQLite)
		$cleared = MoneyCalculator::add((string)$session->getStartingBalance(), (string)$tickedSum, $scale);
		$difference = MoneyCalculator::subtract((string)$session->getStatementBalance(), $cleared, $scale);
		$isBalanced = MoneyCalculator::compare(MoneyCalculator::abs($difference, $scale), self::tolerance($scale), $scale + 1) <= 0;

		return [
			'session' => $session->jsonSerialize(),
			'tickedIds' => $tickedIds,
			'tickedCount' => count($tickedIds),
			// What is left to tick on or before the statement date. The bar
			// offers "tick everything up to <date>" only while this is > 0,
			// and names the number so it is never a blind bulk action (#374).
			'untickedCount' => $this->reconciliationQueries->countUntickedBefore(
				$session->getAccountId(),
				$session->getStatementDate()
			),
			'tickedSum' => MoneyCalculator::toFloat(MoneyCalculator::add('0', (string)$tickedSum, $scale)),
			'clearedBalance' => MoneyCalculator::toFloat($cleared),
			'difference' => MoneyCalculator::toFloat($difference),
			'isBalanced' => $isBalanced,
			// The bar shows the amounts in the account's currency and checks
			// its optimistic difference against the same tolerance
			'currency' => $account->getCurrency(),
		];
	}

	/**
	 * Where the statement starts from.
	 *
	 * After a completed session: that statement's balance, plus anything
	 * marked reconciled outside a session since it, up to this statement's
	 * date. First session: opening balance plus the net of everything
	 * already marked reconciled up to the statement date (trusts legacy
	 * flags — shown in the UI so the user can sanity-check before ticking).
	 *
	 * Already-reconciled rows can't be ticked, so whatever of them the
	 * statement covers has to be in here, or the difference can never reach
	 * zero and Finish stays disabled (#473).
	 */
	private function computeStartingBalance(int $accountId, string $userId, ?float $openingBalance, string $statementDate, int $scale): string {
		$last = $this->sessionMapper->findLastCompleted($accountId, $userId);
		if ($last !== null) {
			// DECIMAL columns hydrate as float on some drivers (SQLite)
			return MoneyCalculator::add(
				(string)$last->getStatementBalance(),
				(string)$this->reconciliationQueries->getReconciledOutsideSessionsNetChange(
					$accountId,
					$last->getStatementDate(),
					$statementDate
				),
				$scale
			);
		}

		return MoneyCalculator::add(
			(string)($openingBalance ?? 0),
			(string)$this->reconciliationQueries->getReconciledNetChange($accountId, $statementDate),
			$scale
		);
	}

	/**
	 * @return array{0: ReconciliationSession, 1: Account}
	 */
	private function requireActiveSession(int $accountId, string $userId): array {
		$account = $this->accountMapper->find($accountId, $userId); // ownership or 404

		$session = $this->sessionMapper->findInProgress($accountId, $userId);
		if ($session === null) {
			throw new \InvalidArgumentException($this->l->t('No reconciliation in progress for this account'));
		}
		return [$session, $account];
	}
}

/**
 * Thrown when starting a session while one is already in progress; carries
 * the existing session state so the controller can offer resume (409).
 */
class ReconciliationConflictException extends \RuntimeException {
	public function __construct(
		public readonly array $existingState,
	) {
		parent::__construct('A reconciliation is already in progress for this account');
	}
}
