<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\RecurringIncome;
use OCA\Budget\Db\RecurringIncomeMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Db\UndoSnapshotSkips;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCA\Budget\Service\Bill\FrequencyCalculator;
use OCA\Budget\Service\Bill\OneTimeSettlement;
use OCA\Budget\Service\Income\RecurringIncomeDetector;
use OCP\IL10N;
use Psr\Log\LoggerInterface;

/**
 * Manages recurring income CRUD operations and summary calculations.
 */
/**
 * @extends AbstractCrudService<RecurringIncome>
 */
class RecurringIncomeService extends AbstractCrudService {
	private FrequencyCalculator $frequencyCalculator;
	private RecurringIncomeDetector $recurringDetector;
	private TransactionService $transactionService;
	private LoggerInterface $logger;
	private IL10N $l;
	private ?AutoShareService $autoShareService;

	/** Most occurrences one auto-create run books, so a years-old date can't flood the ledger */
	private const MAX_AUTO_CREATE_CATCH_UP = 60;

	public function __construct(
		RecurringIncomeMapper $mapper,
		FrequencyCalculator $frequencyCalculator,
		RecurringIncomeDetector $recurringDetector,
		TransactionService $transactionService,
		LoggerInterface $logger,
		IL10N $l,
		?AutoShareService $autoShareService = null,
		private ?UserClock $userClock = null,
		private ?GranularShareService $granularShareService = null,
		private ?AccountMapper $accountMapper = null,
		private ?CurrencyConversionService $currencyConversion = null,
	) {
		$this->mapper = $mapper;
		$this->frequencyCalculator = $frequencyCalculator;
		$this->recurringDetector = $recurringDetector;
		$this->transactionService = $transactionService;
		$this->logger = $logger;
		$this->l = $l;
		$this->autoShareService = $autoShareService;
	}

	public function findActive(string $userId): array {
		return $this->mapper->findActive($userId);
	}

	public function findExpectedThisMonth(string $userId): array {
		$today = new \DateTimeImmutable($this->today($userId));
		return $this->mapper->findExpectedInRange($userId, $today->format('Y-m-01'), $today->format('Y-m-t'));
	}

	/**
	 * Find upcoming income sorted by expected date.
	 */
	public function findUpcoming(string $userId, int $days = 30): array {
		return $this->mapper->findUpcoming($userId, $days, $this->today($userId));
	}

	public function create(
		string $userId,
		string $name,
		float $amount,
		string $frequency = 'monthly',
		?int $expectedDay = null,
		?int $expectedMonth = null,
		?int $categoryId = null,
		?int $accountId = null,
		?string $source = null,
		?string $autoDetectPattern = null,
		?string $notes = null,
		bool $autoCreateEnabled = false,
		?string $description = null,
		bool $excludedFromForecast = false,
		?string $startDate = null,
		?array $monthAmounts = null,
	): RecurringIncome {
		$startDate = ($startDate === null || $startDate === '') ? null : $startDate;
		$this->validateSchedule($frequency, $startDate);

		$income = new RecurringIncome();
		$income->setUserId($userId);
		$income->setName($name);
		$income->setDescription($description);
		$income->setAmount($amount);
		$income->setFrequency($frequency);
		$income->setExpectedDay($expectedDay);
		$income->setExpectedMonth($expectedMonth);
		$income->setCategoryId($categoryId);
		$income->setAccountId($accountId);
		$income->setSource($source);
		$income->setAutoDetectPattern($autoDetectPattern);
		$income->setIsActive(true);
		$income->setAutoCreateEnabled($autoCreateEnabled);
		$income->setNotes($notes);
		$income->setExcludedFromForecast($excludedFromForecast);
		$income->setStartDate($startDate);
		$income->setMonthAmounts($this->encodeMonthAmounts($monthAmounts));
		$income->setCreatedAt(date('Y-m-d H:i:s'));

		// The first occurrence from today, never before the start date. A
		// one-time income is its date, past or not. startDate anchors
		// weekly/biweekly schedules: occurrences fall on startDate +
		// n*interval, so week parity comes from the user's first payment
		// date, not from the week the entry was created in (#363)
		$income->setNextExpectedDate($this->firstOccurrence($income, $this->today($userId)));

		$income = $this->mapper->insert($income);
		if ($this->autoShareService !== null) {
			$this->autoShareService->autoShareNewEntity($userId, ShareItem::TYPE_RECURRING_INCOME, $income->getId());
		}
		return $income;
	}

	public function update(int $id, string $userId, array $updates): RecurringIncome {
		$income = $this->find($id, $userId);
		$before = clone $income;
		$directDbUpdates = [];
		if (array_key_exists('monthAmounts', $updates)) {
			$updates['monthAmounts'] = $this->encodeMonthAmounts($updates['monthAmounts']);
		}

		// The schedule changed only if one of its fields did, not because the
		// form sent them back unchanged: recalculating on every edit dropped
		// an overdue payment and undid a skip
		$scheduleChanged = false;
		foreach (['frequency', 'expectedDay', 'expectedMonth', 'startDate'] as $key) {
			if (array_key_exists($key, $updates) && $updates[$key] != $income->{'get' . ucfirst($key)}()) {
				$scheduleChanged = true;
			}
		}

		foreach ($updates as $key => $value) {
			// Special handling for null values - use direct DB update to bypass Entity change detection
			if ($value === null) {
				// Convert camelCase to snake_case for database column names
				$columnName = strtolower(preg_replace('/([a-z])([A-Z])/', '$1_$2', $key));
				$directDbUpdates[$columnName] = null;
				if (property_exists($income, $key)) {
					$setter = 'set' . ucfirst($key);
					$income->$setter(null);
				}
				continue;
			}

			if (property_exists($income, $key)) {
				$setter = 'set' . ucfirst($key);
				$income->$setter($value);
			}
		}

		if ($scheduleChanged) {
			$this->validateSchedule($income->getFrequency(), $income->getStartDate());
		}
		// A settled income stays settled; an active one moves its pending
		// occurrence within its own month (or week) under the new schedule.
		// An active one-time one is judged on every edit, as a bill is: one
		// the switch used to put back on the date it was received is settled.
		if ($income->getIsActive() && ($scheduleChanged || $income->getFrequency() === 'one-time')) {
			$next = $scheduleChanged ? $this->rescheduled($before, $income, $this->today($userId)) : $income->getNextExpectedDate();
			// ...unless it is a one-time date the income has already
			// received. Switched to One-Time on the date it last arrived,
			// it was expected again, and Mark Received offered to book the
			// money a second time, as for bills (#399).
			$settled = $income->getFrequency() === 'one-time' && $next !== null && $this->receivedCoversDate($before, $next);
			if ($settled) {
				$income->setIsActive(false);
				$income->setNextExpectedDate(null);
				$directDbUpdates['next_expected_date'] = null;
			} elseif ($scheduleChanged) {
				$income->setNextExpectedDate($next);
			}
			if ($scheduleChanged) {
				// Undoing the receipt that settled it reopens it on its new
				// date. Undoing any other would restore a date of the old
				// schedule.
				$kept = $settled ? $this->snapshotReceiving($before, $next) : null;
				if ($kept !== null) {
					$kept['nextExpectedDate'] = $next;
					$kept['startDate'] = $next;
					$income->setReceivedUndoState(json_encode($kept));
				} elseif ($income->getReceivedUndoState() !== null && $income->getReceivedUndoState() !== '') {
					$income->setReceivedUndoState(null);
					$directDbUpdates['received_undo_state'] = null;
				}
			}
		}

		// Apply direct database updates for null values first
		if (!empty($directDbUpdates)) {
			$this->mapper->updateFields($id, $userId, $directDbUpdates);
		}

		// Save any non-null changes
		$this->mapper->update($income);

		// Reload from database to ensure we return the actual saved state
		return $this->find($id, $userId);
	}

	/**
	 * Book a recurring income that is due, without anyone marking it.
	 *
	 * Every occurrence due by today is booked once, on its expected date, so
	 * a run after a gap catches up rather than booking the oldest and
	 * jumping past the rest. A one-time income is completed after it. When it
	 * can't book (no account, or one its owner can no longer write to) auto-
	 * create switches itself off, so the job doesn't fail and notify every
	 * six hours forever.
	 *
	 * @return array ['success' => bool, 'message' => string, 'income' => ?RecurringIncome,
	 *               'disabled' => bool whether a failure switched auto-create off; false when nothing was due,
	 *               'amount' => float what the last payment booked came to]
	 */
	public function processAutoCreate(int $incomeId, string $userId): array {
		try {
			$income = $this->find($incomeId, $userId);
		} catch (\Exception $e) {
			$this->logger->warning("Auto-create failed for income {$incomeId}: {$e->getMessage()}");
			return ['success' => false, 'message' => $e->getMessage(), 'disabled' => false];
		}
		if (!$income->getAutoCreateEnabled() || !$income->getIsActive()) {
			return ['success' => false, 'message' => 'Auto-create not enabled', 'disabled' => false];
		}

		$today = $this->today($userId);
		$booked = 0;
		$amount = null;
		try {
			if (!$income->getAccountId()) {
				throw new \InvalidArgumentException($this->l->t('No account set for income'));
			}
			$this->requireWritableAccount($income);

			while ($booked < self::MAX_AUTO_CREATE_CATCH_UP
				&& $income->getIsActive()
				&& $income->getNextExpectedDate() !== null
				&& $income->getNextExpectedDate() <= $today) {
				$date = $income->getNextExpectedDate();
				$claimed = $this->claimPayment($income, $date, ['last_received_date' => $date, 'received_undo_state' => null]);
				if ($claimed === null) {
					// Received or skipped meanwhile, by a click or another run
					break;
				}
				try {
					$this->transactionService->createFromIncome($userId, $income, $date, 'cleared');
				} catch (\Exception $e) {
					// Nothing booked: the payment is expected again
					$this->releasePayment($income, $claimed);
					throw $e;
				}
				$this->takeClaimed($income, $claimed);
				$booked++;
				$amount = $income->amountOn($date);
			}
		} catch (\Exception $e) {
			$this->logger->warning("Auto-create failed for income {$incomeId}: {$e->getMessage()}");
			// Whatever booked before the failure stays booked and settled
			$income->setAutoCreateEnabled(false);
			$this->mapper->update($income);
			return ['success' => false, 'message' => $e->getMessage(), 'income' => $income, 'disabled' => true];
		}

		if ($booked === 0) {
			// Another run booked it first: nothing to report
			return ['success' => false, 'message' => 'Nothing due', 'income' => $income, 'disabled' => false];
		}
		return ['success' => true, 'income' => $income, 'count' => $booked, 'amount' => $amount];
	}

	/**
	 * Mark the income's next expected occurrence as received.
	 *
	 * Settles exactly that one occurrence and moves on to the next. The money
	 * is dated the day it arrived: dated on the stored expected date, a stale
	 * date filed September's payment under August, and an early receipt was
	 * booked in the future while the date stayed put (#399).
	 *
	 * @param string|null $expectedDate The occurrence the page showed. A
	 *                                  stale tab or a second click names one already settled and is
	 *                                  refused, instead of booking the money twice.
	 * @throws \InvalidArgumentException
	 */
	public function markReceived(int $id, string $userId, ?string $receivedDate = null, bool $createTransaction = false, ?string $expectedDate = null, ?string $actingUserId = null): RecurringIncome {
		$income = $this->find($id, $userId);

		if (!$income->getIsActive() || $income->getNextExpectedDate() === null) {
			throw new \InvalidArgumentException($this->l->t('This income has no payment to receive'));
		}
		// Settled already, received or skipped (#399)
		if ($expectedDate !== null && $expectedDate !== '' && $expectedDate !== $income->getNextExpectedDate()) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}
		$willBook = $createTransaction && $income->getAccountId() !== null;
		if ($willBook) {
			$this->requireWritableAccount($income);
			$this->requireWritableByActingUser($income, $actingUserId);
		}

		$received = $receivedDate ?? $this->today($userId);
		$snapshot = [
			'nextExpectedDate' => $income->getNextExpectedDate(),
			'lastReceivedDate' => $income->getLastReceivedDate(),
			'isActive' => $income->getIsActive(),
			'startDate' => $income->getStartDate(),
			'transactionIds' => [],
		];

		// Claimed before the credit is booked (#399): of two Mark Received at
		// once, or one and auto-create, only the first books the money
		$claimed = $this->claimPayment($income, (string)$income->getNextExpectedDate(), ['last_received_date' => $received]);
		if ($claimed === null) {
			// Received or skipped by the request that got there first
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}
		$this->takeClaimed($income, $claimed);

		if ($willBook) {
			try {
				$transaction = $this->transactionService->createFromIncome($userId, $income, $received, 'cleared', $snapshot['nextExpectedDate']);
				$snapshot['transactionIds'][] = $transaction->getId();
			} catch (\Exception $e) {
				$this->logger->warning("Failed to create transaction for income {$id}: {$e->getMessage()}");
			}
		}

		$income->setReceivedUndoState(json_encode($snapshot));
		return $this->mapper->update($income);
	}

	/**
	 * The credit already in the ledger for the payment the income is
	 * expected on, if it has one (#399). Mark Received always booked a new
	 * one: an income 2.54.0 left expecting a payment whose credit was in
	 * already took a second one with one click. Only credits the app booked
	 * for this income count, by their notes (the row has no column for it),
	 * dated no earlier than the expected window before the date: an earlier
	 * one is another payment's (a monthly income switched to One-Time for
	 * its last payment was offered the one before). A one-time income's
	 * credit may also come earlier in the month it is expected. A recurring
	 * income's must also be dated after the last receipt and not be the one
	 * the last receipt booked itself.
	 *
	 * @param string|null $expectedDate the payment the page showed; none to
	 *                                  report once the income has moved past it
	 * @param string|null $actingUserId the person asking. Nothing is shown to
	 *                                  someone Mark Received wouldn't let book into the income's account:
	 *                                  the credit sits in a ledger they may not see.
	 * @return array{id: int, date: string, amount: float}|null
	 */
	public function recordedReceiptForPendingOccurrence(int $id, string $userId, ?string $expectedDate = null, ?string $actingUserId = null): ?array {
		$income = $this->find($id, $userId);
		$due = $income->getNextExpectedDate();
		if (!$income->getIsActive() || $due === null || $due === '' || $income->getAccountId() === null
			|| ($expectedDate !== null && $expectedDate !== '' && $expectedDate !== $due)) {
			return null;
		}
		try {
			$this->requireWritableAccount($income);
			$this->requireWritableByActingUser($income, $actingUserId);
		} catch (\InvalidArgumentException|ReadOnlyShareException $e) {
			return null;
		}

		$oneTime = $income->getFrequency() === 'one-time';
		$window = self::expectedWindowDays($income->getFrequency());
		$from = (new \DateTimeImmutable($due))->modify("-{$window} days")->format('Y-m-d');
		if ($oneTime) {
			$from = min($from, substr($due, 0, 7) . '-01');
		}
		$note = 'Auto-generated from income: ' . $income->getName();
		$lastReceived = $income->getLastReceivedDate();
		$raw = $income->getReceivedUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		$booked = is_array($snapshot) && is_array($snapshot['transactionIds'] ?? null) ? array_map('intval', $snapshot['transactionIds']) : [];

		$best = null;
		$rank = null;
		foreach ($this->transactionService->findGeneratedIncomeCredits((int)$income->getAccountId(), $from, '9999-12-31') as $credit) {
			$date = substr((string)$credit->getDate(), 0, 10);
			if ((string)$credit->getNotes() !== $note || ($credit->getStatus() ?? 'cleared') === 'scheduled') {
				continue;
			}
			if (!$oneTime && (($lastReceived !== null && $date <= $lastReceived) || in_array((int)$credit->getId(), $booked, true))) {
				continue;
			}
			$thisRank = [abs(strtotime($date) - strtotime($due)), (int)$credit->getId()];
			if ($rank === null || $thisRank < $rank) {
				[$best, $rank] = [$credit, $thisRank];
			}
		}
		return $best === null ? null : [
			'id' => (int)$best->getId(),
			'date' => substr((string)$best->getDate(), 0, 10),
			'amount' => (float)$best->getAmount(),
		];
	}

	/**
	 * Revert the last Mark Received: the dates and active state go back and
	 * the credit it booked is removed.
	 *
	 * @throws \InvalidArgumentException when there is nothing to revert
	 */
	public function markUnreceived(int $id, string $userId, ?string $actingUserId = null): RecurringIncome {
		$income = $this->find($id, $userId);
		$raw = $income->getReceivedUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (!is_array($snapshot) || !array_key_exists('nextExpectedDate', $snapshot)) {
			throw new \InvalidArgumentException($this->l->t('This income has no recorded receipt to undo'));
		}
		// Set aside by a skip, it would bring back a date from before the
		// skip (#399); the receipt is there, so say what is in the way
		if (UndoSnapshotSkips::setAside($raw)) {
			throw new \InvalidArgumentException($this->l->t('Undo the skip first: a later date has been skipped since this receipt.'));
		}

		$ids = is_array($snapshot['transactionIds'] ?? null) ? $snapshot['transactionIds'] : [];
		if ($ids !== []) {
			$this->requireWritableAccount($income);
			$this->requireWritableByActingUser($income, $actingUserId);
		}
		foreach ($ids as $transactionId) {
			// Only this income's own credit: the snapshot holds ids, and
			// after a backup restore they can name anyone's rows
			$row = $this->transactionService->findTransaction((int)$transactionId);
			if ($row === null || $row->getAccountId() !== $income->getAccountId() || $row->getType() !== 'credit'
				|| !str_starts_with((string)$row->getNotes(), 'Auto-generated from income:')) {
				continue;
			}
			try {
				$this->transactionService->deleteAsAccountOwner((int)$transactionId);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to delete transaction {$transactionId} while undoing a receipt of income {$id}: {$e->getMessage()}");
			}
		}

		$income->setNextExpectedDate($snapshot['nextExpectedDate']);
		$income->setLastReceivedDate($snapshot['lastReceivedDate'] ?? null);
		$income->setIsActive((bool)($snapshot['isActive'] ?? true));
		if (array_key_exists('startDate', $snapshot)) {
			$income->setStartDate($snapshot['startDate']);
		}
		$income->setReceivedUndoState(null);
		// Restored values may be null, which the entity's change tracking skips
		$this->writeFields($id, $userId, [
			'next_expected_date' => $income->getNextExpectedDate(),
			'last_received_date' => $income->getLastReceivedDate(),
			'start_date' => $income->getStartDate(),
			'received_undo_state' => null,
		]);
		return $this->mapper->update($income);
	}

	/**
	 * Close the occurrence on $occurrence and move to the one after it, or
	 * complete a one-time income (keeping its date in startDate, where a
	 * one-time income's date lives).
	 */
	private function settle(RecurringIncome $income, string $occurrence): void {
		if ($income->getFrequency() === 'one-time') {
			if ($income->getStartDate() === null || $income->getStartDate() === '') {
				$income->setStartDate($occurrence);
			}
			$income->setIsActive(false);
			$income->setNextExpectedDate(null);
			return;
		}
		$income->setNextExpectedDate($this->frequencyCalculator->calculateNextDueDate(
			$income->getFrequency(),
			$income->getExpectedDay(),
			$income->getExpectedMonth(),
			$occurrence,
			null,
			true,
			$income->getStartDate()
		));
	}

	/**
	 * Settle the payment expected on $occurrence for this request alone
	 * (#399): one conditional write moves the income on, only while no other
	 * request has (RecurringIncomeMapper::claimOccurrence()). Three Mark
	 * Received at once booked three credits. The entity is left as it was.
	 *
	 * @param array<string, mixed> $also more columns the same write sets
	 * @return array<string, mixed>|null the columns written, or null when another request claimed it first
	 */
	private function claimPayment(RecurringIncome $income, string $occurrence, array $also = []): ?array {
		$settled = clone $income;
		$this->settle($settled, $occurrence);
		$fields = [
			'next_expected_date' => $settled->getNextExpectedDate(),
			'is_active' => (bool)$settled->getIsActive(),
		] + $also;
		if ($settled->getStartDate() !== $income->getStartDate()) {
			$fields['start_date'] = $settled->getStartDate();
		}
		/** @var RecurringIncomeMapper $mapper */
		$mapper = $this->mapper;
		return $mapper->claimOccurrence((int)$income->getId(), (string)$income->getUserId(), $occurrence, $fields) ? $fields : null;
	}

	/**
	 * Give the entity what a claim wrote, without counting it as changed:
	 * written again with the undo snapshot, it could put an older state back
	 * over a claim of the next payment made since.
	 *
	 * @param array<string, mixed> $claimed column => value
	 */
	private function takeClaimed(RecurringIncome $income, array $claimed): void {
		foreach ($claimed as $column => $value) {
			$income->{'set' . str_replace('_', '', ucwords($column, '_'))}($value);
		}
		$income->resetUpdatedFields();
	}

	/**
	 * Hand back a payment whose credit couldn't be booked: the columns the
	 * claim wrote get the entity's values again, while the income still
	 * holds the claim (see BillService::releaseOccurrence()).
	 *
	 * @param array<string, mixed> $claimed column => value
	 */
	private function releasePayment(RecurringIncome $income, array $claimed): void {
		$before = [];
		foreach (array_keys($claimed) as $column) {
			$before[$column] = $income->{'get' . str_replace('_', '', ucwords($column, '_'))}();
		}
		/** @var RecurringIncomeMapper $mapper */
		$mapper = $this->mapper;
		try {
			if ($claimed['is_active'] && $claimed['next_expected_date'] !== null) {
				$released = $mapper->claimOccurrence((int)$income->getId(), (string)$income->getUserId(), (string)$claimed['next_expected_date'], $before);
			} else {
				$mapper->updateFields((int)$income->getId(), (string)$income->getUserId(), $before);
				$released = true;
			}
			if (!$released) {
				$this->logger->warning("Income {$income->getId()} moved on before the payment of a failed credit could be handed back");
			}
		} catch (\Throwable $e) {
			$this->logger->warning("Failed to hand back the payment of income {$income->getId()}: {$e->getMessage()}");
		}
	}

	/** The first occurrence on or after $today, never before the start date */
	private function firstOccurrence(RecurringIncome $income, string $today): ?string {
		if ($income->getFrequency() === 'one-time') {
			return $income->getStartDate();
		}
		return $this->frequencyCalculator->occurrenceOnOrAfter(
			$income->getFrequency(), $income->getExpectedDay(), $income->getExpectedMonth(),
			$today, null, $income->getStartDate()
		);
	}

	/**
	 * The pending occurrence after a schedule change: the same month's (or
	 * week's) occurrence under the new schedule, so moving pay day from the
	 * 3rd to the 25th makes October's payment the 25th rather than reviving
	 * September's or skipping October's.
	 */
	private function rescheduled(RecurringIncome $before, RecurringIncome $after, string $today): ?string {
		if ($after->getFrequency() === 'one-time') {
			return $after->getStartDate();
		}
		$pending = $before->getNextExpectedDate();
		if ($pending === null || $before->getFrequency() === 'one-time') {
			return $this->firstOccurrence($after, $today);
		}
		$schedule = fn (RecurringIncome $i): array => [
			'frequency' => $i->getFrequency(), 'dueDay' => $i->getExpectedDay(), 'dueMonth' => $i->getExpectedMonth(),
			'pattern' => null, 'anchor' => $i->getStartDate() ?: null,
		];
		return $this->frequencyCalculator->reschedule($schedule($before), $pending, $schedule($after))
			?? $this->firstOccurrence($after, $today);
	}

	/**
	 * Whether the income, as stored, has already received the one-time date
	 * an edit puts it on (#399): its last receipt, a credit it booked, or
	 * the occurrence its undo snapshot says the last receipt settled is
	 * close enough to the date by the rules of OneTimeSettlement.
	 */
	private function receivedCoversDate(RecurringIncome $income, string $date): bool {
		$lastReceived = (string)$income->getLastReceivedDate();
		if ($lastReceived === '') {
			return false;
		}
		return $this->receivesOneTimeDate($income, $date, [$lastReceived, ...array_values($this->creditsNear($income, $date))]);
	}

	/**
	 * The undo snapshot of the income's last receipt, when that receipt is
	 * the one that received $date: marked, or its credit dated, close enough
	 * to it
	 */
	private function snapshotReceiving(RecurringIncome $income, string $date): ?array {
		$snapshot = $this->receiptSnapshot($income);
		if ($snapshot === null) {
			return null;
		}
		$listed = $snapshot['transactionIds'] ?? null;
		$ids = is_array($listed) ? array_map('intval', $listed) : [];
		// That receipt: the day it was marked, and the credit it booked
		$receipts = [(string)$income->getLastReceivedDate()];
		foreach ($this->creditsNear($income, $date) as $creditId => $day) {
			if (in_array($creditId, $ids, true)) {
				$receipts[] = $day;
			}
		}
		return $this->receivesOneTimeDate($income, $date, $receipts) ? $snapshot : null;
	}

	/**
	 * OneTimeSettlement::covers() for receipts of the income as stored: the
	 * occurrence its last receipt settled, and its schedule's window,
	 * unless it is one-time already
	 *
	 * @param string[] $receipts the days the receipts were marked or their credits dated
	 */
	private function receivesOneTimeDate(RecurringIncome $income, string $date, array $receipts): bool {
		$settled = $this->receiptSnapshot($income)['nextExpectedDate'] ?? null;
		$frequency = $income->getFrequency();
		$pending = $income->getNextExpectedDate();
		$before = ($pending === null || $pending === '') ? null : OneTimeSettlement::occurrenceBefore(
			$this->frequencyCalculator, $frequency, $income->getExpectedDay(), $income->getExpectedMonth(),
			null, $income->getStartDate(), $pending
		);
		return OneTimeSettlement::covers(
			$date,
			$receipts,
			is_string($settled) && $settled !== '' ? $settled : null,
			$before,
			$frequency === 'one-time' ? null : self::expectedWindowDays($frequency)
		);
	}

	/**
	 * The credits the income booked (Mark Received, auto-create) dated
	 * around $date, as far off as OneTimeSettlement reads them. The income
	 * has no column on the row: its own are the ones whose notes name it.
	 *
	 * @return array<int, string> transaction id => date
	 */
	private function creditsNear(RecurringIncome $income, string $date): array {
		if ($income->getAccountId() === null) {
			return [];
		}
		$days = max(OneTimeSettlement::BESIDE_DAYS, self::expectedWindowDays($income->getFrequency()));
		$on = new \DateTimeImmutable($date);
		$credits = $this->transactionService->findGeneratedIncomeCredits(
			(int)$income->getAccountId(),
			$on->modify("-{$days} days")->format('Y-m-d'),
			$on->modify("+{$days} days")->format('Y-m-d')
		);
		$dates = [];
		foreach ($credits as $credit) {
			if ((string)$credit->getNotes() === 'Auto-generated from income: ' . $income->getName()
				&& ($credit->getStatus() ?? 'cleared') !== 'scheduled') {
				$dates[$credit->getId()] = $credit->getDate();
			}
		}
		return $dates;
	}

	/**
	 * The undo snapshot Mark Received left on the income, or null; null too
	 * while a skip has set it aside, as the skip settled a later occurrence
	 */
	private function receiptSnapshot(RecurringIncome $income): ?array {
		$raw = $income->getReceivedUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		return is_array($snapshot) && array_key_exists('nextExpectedDate', $snapshot) && !UndoSnapshotSkips::setAside($raw) ? $snapshot : null;
	}

	/**
	 * The amounts by month as stored: only months with one, null when none.
	 * A blank month pays the usual amount.
	 *
	 * @throws \InvalidArgumentException
	 */
	private function encodeMonthAmounts(mixed $amounts): ?string {
		if ($amounts === null || $amounts === '' || $amounts === []) {
			return null;
		}
		if (!is_array($amounts)) {
			throw new \InvalidArgumentException($this->l->t('The amounts by month are not valid'));
		}
		$kept = [];
		foreach ($amounts as $month => $amount) {
			if ($amount === null || $amount === '') {
				continue;
			}
			if (!is_numeric($month) || (int)$month < 1 || (int)$month > 12
				|| !is_numeric($amount) || (float)$amount <= 0 || (float)$amount > 999999999999) {
				throw new \InvalidArgumentException($this->l->t('The amounts by month are not valid'));
			}
			$kept[(int)$month] = (float)$amount;
		}
		ksort($kept);
		return $kept === [] ? null : json_encode((object)$kept);
	}

	/**
	 * One-time income needs its date, and income has no pattern to run a
	 * custom schedule on.
	 *
	 * @throws \InvalidArgumentException
	 */
	private function validateSchedule(string $frequency, ?string $startDate): void {
		if ($frequency === 'custom') {
			throw new \InvalidArgumentException($this->l->t('Recurring income cannot use a custom schedule'));
		}
		if ($frequency === 'one-time' && ($startDate === null || $startDate === '')) {
			throw new \InvalidArgumentException($this->l->t('A one-time income needs the date it is expected'));
		}
	}

	/**
	 * Refuse to book into an account the income's owner can no longer write
	 * to: shared with them once, since revoked, left or cut to read.
	 *
	 * @throws \InvalidArgumentException
	 */
	private function requireWritableAccount(RecurringIncome $income): void {
		if ($this->granularShareService !== null && $income->getAccountId() !== null
			&& !$this->granularShareService->canWrite($income->getUserId(), ShareItem::TYPE_ACCOUNT, (int)$income->getAccountId())) {
			throw new \InvalidArgumentException($this->l->t('This income uses an account you can no longer change. Edit it and choose another account.'));
		}
	}

	/**
	 * Receiving with a payment, or undoing one, books into or deletes from
	 * the income's account, so the person doing it needs write access to the
	 * account as well as the income: a share of the income alone let them
	 * book into an account never shared with them, or one shared read-only.
	 * Marking it received without booking anything needs only the income.
	 *
	 * @throws ReadOnlyShareException
	 */
	private function requireWritableByActingUser(RecurringIncome $income, ?string $actingUserId): void {
		if ($actingUserId !== null && $actingUserId !== $income->getUserId()
			&& $this->granularShareService !== null && $income->getAccountId() !== null
			&& !$this->granularShareService->canWrite($actingUserId, ShareItem::TYPE_ACCOUNT, (int)$income->getAccountId())) {
			throw new ReadOnlyShareException();
		}
	}

	/** Columns written straight to the row, nulls included (see RecurringIncomeMapper::updateFields()) */
	private function writeFields(int $id, string $userId, array $fields): void {
		/** @var RecurringIncomeMapper $mapper */
		$mapper = $this->mapper;
		$mapper->updateFields($id, $userId, $fields);
	}

	private function today(string $userId): string {
		return $this->userClock !== null ? $this->userClock->today($userId) : date('Y-m-d');
	}

	/**
	 * Skip the next expected payment, advancing one cycle without recording a
	 * receipt or creating a transaction (#396). The last received date is left
	 * alone so the entry doesn't read as received.
	 *
	 * @param string|null $expectedDate The occurrence the page showed: a stale
	 *                                  tab or a second click names one already settled and is refused (#399)
	 * @return array{income: RecurringIncome, previousNextExpectedDate: string}
	 */
	public function skipPayment(int $id, string $userId, ?string $expectedDate = null): array {
		$income = $this->find($id, $userId);

		if ($income->getFrequency() === 'one-time') {
			throw new \InvalidArgumentException($this->l->t('Cannot skip a one-time income'));
		}
		if (!$income->getIsActive()) {
			throw new \InvalidArgumentException($this->l->t('Cannot skip an inactive income'));
		}

		$previousNextExpectedDate = $income->getNextExpectedDate();
		if ($previousNextExpectedDate === null) {
			throw new \InvalidArgumentException($this->l->t('This income has no expected date to skip'));
		}
		// Not "already recorded": the date may have been skipped, with nothing received (#399)
		if ($expectedDate !== null && $expectedDate !== '' && $expectedDate !== $previousNextExpectedDate) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}

		// One cycle on, as a receipt moves it, and claimed like one: two skips
		// of one payment both went through. Undoing an earlier receipt now
		// would bring back a pre-skip date, so the same write sets its
		// snapshot aside until the skip is undone (#399)
		$claimed = $this->claimPayment($income, $previousNextExpectedDate, [
			'received_undo_state' => UndoSnapshotSkips::skip($income->getReceivedUndoState(), $previousNextExpectedDate),
		]);
		if ($claimed === null) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}
		$this->takeClaimed($income, $claimed);

		return [
			'income' => $income,
			'previousNextExpectedDate' => $previousNextExpectedDate,
		];
	}

	/**
	 * Undo a skip by putting back the expected date it moved past (#396).
	 */
	public function undoSkip(int $id, string $userId, string $previousNextExpectedDate): RecurringIncome {
		$income = $this->find($id, $userId);
		$income->setNextExpectedDate($previousNextExpectedDate);
		// The receipt before the skip can be marked unreceived again (#399)
		$snapshot = UndoSnapshotSkips::unskip($income->getReceivedUndoState(), $previousNextExpectedDate);
		if ($snapshot !== $income->getReceivedUndoState()) {
			$income->setReceivedUndoState($snapshot);
		}
		return $this->mapper->update($income);
	}

	/**
	 * Get monthly summary of recurring income.
	 */
	public function getMonthlySummary(string $userId, ?int $accountId = null): array {
		// Held to one account for a dashboard tile set to it
		$inAccount = static fn (RecurringIncome $i) => $accountId === null || $i->getAccountId() === $accountId;
		$incomes = array_values(array_filter($this->findActive($userId), $inAccount));
		// Each income is in its account's currency; the totals are in the
		// user's base one, as the Bills page's are. Adding them as they
		// were put euros and dollars into a pound total.
		$baseCurrency = $this->baseCurrency($userId);
		$currencies = $this->accountCurrencies(array_map(fn (RecurringIncome $i) => $i->getAccountId(), $incomes));
		$totalMonthly = 0.0;
		$expectedThisMonth = 0;
		$receivedThisMonth = 0;
		$byFrequency = [];

		// The user's month: on the server's UTC date the cards still counted
		// last month for the first hours of a month east of UTC
		$thisMonth = new \DateTimeImmutable($this->today($userId));
		$startOfMonth = $thisMonth->format('Y-m-01');
		$endOfMonth = $thisMonth->format('Y-m-t');

		foreach ($incomes as $income) {
			$monthlyEquiv = $this->toBase(
				$this->getMonthlyEquivalent($income),
				$currencies[$income->getAccountId() ?? 0] ?? $baseCurrency,
				$baseCurrency,
				$userId
			);
			$totalMonthly += $monthlyEquiv;

			$freq = $income->getFrequency();
			if (!isset($byFrequency[$freq])) {
				$byFrequency[$freq] = [
					'count' => 0,
					'totalMonthly' => 0.0,
				];
			}
			$byFrequency[$freq]['count']++;
			$byFrequency[$freq]['totalMonthly'] += $monthlyEquiv;

			$nextExpected = $income->getNextExpectedDate();
			if ($nextExpected && $nextExpected >= $startOfMonth && $nextExpected <= $endOfMonth) {
				$expectedThisMonth++;
			}
		}

		// Every income, not just active ones: receiving a one-time income
		// completes it, which left it out of the count the moment it arrived
		foreach (array_filter($this->findAll($userId), $inAccount) as $income) {
			$lastReceived = $income->getLastReceivedDate();
			if ($lastReceived && $lastReceived >= $startOfMonth && $lastReceived <= $endOfMonth) {
				$receivedThisMonth++;
			}
		}

		return [
			'activeCount' => count($incomes),
			'expectedThisMonth' => $expectedThisMonth,
			'receivedThisMonth' => $receivedThisMonth,
			'monthlyTotal' => round($totalMonthly, 2),
			'totalCount' => count($incomes),
			'totalMonthly' => round($totalMonthly, 2),
			'totalYearly' => round($totalMonthly * 12, 2),
			'byFrequency' => $byFrequency,
			'baseCurrency' => $baseCurrency,
		];
	}

	/**
	 * Set each income's currency: its account's, whoever owns the account,
	 * or the user's base currency when it has none.
	 *
	 * @param RecurringIncome[] $incomes
	 * @return RecurringIncome[]
	 */
	public function enrichWithCurrency(array $incomes, string $userId): array {
		$baseCurrency = $this->baseCurrency($userId);
		$currencies = $this->accountCurrencies(array_map(fn (RecurringIncome $i) => $i->getAccountId(), $incomes));
		foreach ($incomes as $income) {
			$income->setCurrency($currencies[$income->getAccountId() ?? 0] ?? $baseCurrency);
		}
		return $incomes;
	}

	/**
	 * enrichWithCurrency() for income other people shared: serialized rows
	 * carrying their owner's userId, priced as the owner sees them.
	 *
	 * @param array[] $rows
	 * @return array[]
	 */
	public function enrichSharedWithCurrency(array $rows): array {
		$currencies = $this->accountCurrencies(array_column($rows, 'accountId'));
		$bases = [];
		foreach ($rows as &$row) {
			$owner = (string)($row['userId'] ?? '');
			$bases[$owner] ??= $this->baseCurrency($owner);
			$row['currency'] = $currencies[(int)($row['accountId'] ?? 0)] ?? $bases[$owner];
		}
		unset($row);
		return $rows;
	}

	/**
	 * Account id => currency for the accounts named, whoever owns them: an
	 * income can be paid into an account another user shared.
	 *
	 * @param array<int|null> $accountIds
	 * @return array<int, string>
	 */
	private function accountCurrencies(array $accountIds): array {
		$ids = array_values(array_unique(array_filter(array_map('intval', array_filter($accountIds, fn ($id) => $id !== null)))));
		if ($ids === [] || $this->accountMapper === null) {
			return [];
		}
		$map = [];
		foreach ($this->accountMapper->findByIds($ids) as $account) {
			if ($account->getCurrency()) {
				$map[$account->getId()] = $account->getCurrency();
			}
		}
		return $map;
	}

	private function baseCurrency(string $userId): ?string {
		return $this->currencyConversion?->getBaseCurrency($userId);
	}

	private function toBase(float $amount, ?string $from, ?string $base, string $userId): float {
		if ($this->currencyConversion === null || $from === null || $base === null || $from === $base) {
			return $amount;
		}
		return $this->currencyConversion->convertToBaseFloat($amount, $from, $userId);
	}

	/**
	 * Get income expected for a specific month.
	 */
	public function getIncomeForMonth(string $userId, int $year, int $month): array {
		$startDate = sprintf('%04d-%02d-01', $year, $month);
		$endDate = date('Y-m-t', strtotime($startDate));

		$expected = $this->mapper->findExpectedInRange($userId, $startDate, $endDate);

		$total = 0.0;
		foreach ($expected as $income) {
			$total += $income->amountOn($income->getNextExpectedDate());
		}

		return [
			'incomes' => $expected,
			'total' => round($total, 2),
			'count' => count($expected),
		];
	}

	/**
	 * Convert any income frequency to monthly equivalent. Delegates to the
	 * shared FrequencyCalculator (this map previously halved semi-monthly
	 * income and counted one-time income at full value every month).
	 */
	private function getMonthlyEquivalent(RecurringIncome $income): float {
		if ($income->getFrequency() === 'one-time') {
			// Not a recurring monthly commitment — counting it monthly until
			// received inflated the summary (matches RecurringBudgetService)
			return 0.0;
		}
		return $this->frequencyCalculator->getMonthlyEquivalentFromValues(
			$income->averageAmount(),
			$income->getFrequency()
		);
	}

	/**
	 * Auto-detect recurring income from transaction history.
	 */
	public function detectRecurringIncome(string $userId, int $months = 6, bool $debug = false): array {
		return $this->recurringDetector->detectRecurringIncome($userId, $months, $debug);
	}

	/**
	 * Create recurring income entries from detected patterns.
	 *
	 * @throws \InvalidArgumentException when an item has no name
	 */
	public function createFromDetected(string $userId, array $detected): array {
		// Every item needs a name before any is created. `suggestedName ??
		// description` kept a blank suggested name and created nameless income
		$names = [];
		foreach ($detected as $i => $item) {
			$names[$i] = '';
			foreach (['name', 'suggestedName', 'description'] as $field) {
				if (is_string($item[$field] ?? null) && trim($item[$field]) !== '') {
					$names[$i] = trim($item[$field]);
					break;
				}
			}
			if ($names[$i] === '') {
				throw new \InvalidArgumentException($this->l->t('%1$s is required', [$this->l->t('Name')]));
			}
		}

		$created = [];

		foreach ($detected as $i => $item) {
			$income = $this->create(
				$userId,
				$names[$i],
				$item['amount'],
				$item['frequency'],
				$item['expectedDay'] ?? null,
				// The schedule the payments showed: the month a quarterly or
				// yearly income arrives in, and the payment weekly pay counts from
				isset($item['expectedMonth']) ? (int)$item['expectedMonth'] : null,
				$item['categoryId'] ?? null,
				$item['accountId'] ?? null,
				$item['source'] ?? null,
				$item['autoDetectPattern'] ?? null,
				startDate: isset($item['startDate']) && $item['startDate'] !== '' ? (string)$item['startDate'] : null,
			);
			$created[] = $income;
		}

		return $created;
	}

	/**
	 * Mark recurring income received from credits an import or bank sync
	 * just brought in.
	 *
	 * Nothing matched imported income: it stayed expected, and Mark Received
	 * or auto-create then booked a second credit beside the bank's. A credit
	 * now pays the income whose auto-detect pattern it carries, when it is
	 * within 20% of the amount, in the income's account and near its next
	 * expected date. That payment is settled, dated the row's own date, with
	 * nothing more booked. When auto-create already booked the payment, the
	 * bank's row takes the place of that credit instead.
	 *
	 * @param \OCA\Budget\Db\Transaction[] $transactions
	 * @return int how many payments were matched
	 */
	public function autoMatchReceivedFromImport(string $userId, array $transactions): int {
		$incomes = array_filter(
			$this->findActive($userId),
			fn (RecurringIncome $income) => !empty($income->getAutoDetectPattern())
				&& $income->getNextExpectedDate() !== null
		);
		if ($incomes === []) {
			return 0;
		}

		// Oldest first, whatever order the statement lists them in: the
		// bank's row of a payment already booked replaces it before a later
		// row is taken for the next payment (newest-first files left it)
		usort($transactions, fn ($a, $b) => [(string)$a->getDate(), (int)$a->getId()] <=> [(string)$b->getDate(), (int)$b->getId()]);

		$matched = 0;
		foreach ($transactions as $transaction) {
			if ($transaction->getType() !== 'credit' || ($transaction->getStatus() ?? 'cleared') === 'scheduled'
				|| $transaction->getBillId() !== null || $transaction->getLinkedTransactionId() !== null) {
				continue;
			}
			foreach ($incomes as $key => $income) {
				if (!$this->creditLooksLikeIncome($income, $transaction)) {
					continue;
				}
				// The bill match runs first and may have taken it as a
				// transfer's arrival since it was imported
				$current = $this->transactionService->findTransaction($transaction->getId());
				if ($current === null || $current->getBillId() !== null || $current->getLinkedTransactionId() !== null
					|| $current->isBookedLeg()) {
					break;
				}
				try {
					if ($this->replaceGeneratedCredit($income, $transaction)) {
						$matched++;
						break;
					}
					if (!$this->withinExpectedWindow($income, $transaction->getDate(), (string)$income->getNextExpectedDate())) {
						continue;
					}
					$incomes[$key] = $this->markReceived(
						$income->getId(), $income->getUserId(), $transaction->getDate(), false, $income->getNextExpectedDate()
					);
					if (!$incomes[$key]->getIsActive()) {
						unset($incomes[$key]);
					}
					$matched++;
				} catch (\Exception $e) {
					$this->logger->warning("Matching imported transaction {$transaction->getId()} to income {$income->getId()} failed: {$e->getMessage()}");
				}
				break; // one income per transaction
			}
		}
		return $matched;
	}

	/** Pattern, amount within 20% and the income's account: everything but the date */
	private function creditLooksLikeIncome(RecurringIncome $income, \OCA\Budget\Db\Transaction $transaction): bool {
		$pattern = (string)$income->getAutoDetectPattern();
		$haystack = ($transaction->getDescription() ?? '') . ' ' . ($transaction->getVendor() ?? '');
		if ($pattern === '' || stripos($haystack, $pattern) === false) {
			return false;
		}
		// The amount of the month it arrived in, or of the payment expected
		// next: one due on the 1st can arrive on the 31st
		$near = false;
		foreach ([$transaction->getDate(), $income->getNextExpectedDate()] as $date) {
			$amount = $income->amountOn($date);
			$near = $near || ($amount > 0 && abs((float)$transaction->getAmount() - $amount) <= $amount * 0.2);
		}
		if (!$near) {
			return false;
		}
		return $income->getAccountId() === null || $income->getAccountId() === $transaction->getAccountId();
	}

	/** Roughly half an interval either side of an expected date, at most two weeks */
	private function withinExpectedWindow(RecurringIncome $income, string $date, string $expected): bool {
		return abs((strtotime($date) - strtotime($expected)) / 86400) <= self::expectedWindowDays($income->getFrequency());
	}

	/** How many days either side of an expected date a payment may fall; the forecast uses it for bills too */
	public static function expectedWindowDays(?string $frequency): int {
		return match ($frequency) {
			'daily' => 1,
			'weekly' => 3,
			'biweekly' => 6,
			'semi-monthly' => 7,
			default => 15,
		};
	}

	/**
	 * Put the bank's row in place of a credit auto-create (or Mark Received)
	 * already booked for one of the income's payments: the app's credit goes,
	 * the bank's stays, and the income isn't received a second time. What
	 * the user added to the app's credit (a split with a contact, a receipt,
	 * tags), and its category, move to the bank's row.
	 *
	 * The credit is the app's one nearest the bank row's own date, within
	 * the income's window of it. Only the last payment's credit used to be
	 * looked for, so a statement bringing several weeks of auto-created
	 * wages, or listing the newest first, left the others beside the bank's.
	 */
	private function replaceGeneratedCredit(RecurringIncome $income, \OCA\Budget\Db\Transaction $imported): bool {
		if ($income->getAccountId() === null) {
			return false;
		}
		$days = self::expectedWindowDays($income->getFrequency());
		$on = new \DateTimeImmutable($imported->getDate());
		$prefix = 'Auto-generated from income: ' . $income->getName();
		$nearest = null;
		$rank = null;
		$candidates = $this->transactionService->findGeneratedIncomeCredits(
			(int)$income->getAccountId(),
			$on->modify("-{$days} days")->format('Y-m-d'),
			$on->modify("+{$days} days")->format('Y-m-d')
		);
		foreach ($candidates as $generated) {
			$amountOff = abs((float)$generated->getAmount() - (float)$imported->getAmount());
			if ($generated->getId() === $imported->getId() || $generated->getReconciled()
				|| (string)$generated->getNotes() !== $prefix
				|| $amountOff > $income->amountOn($generated->getDate()) * 0.2) {
				continue;
			}
			$thisRank = [abs(strtotime($generated->getDate()) - $on->getTimestamp()), $amountOff];
			if ($rank === null || $thisRank < $rank) {
				[$nearest, $rank] = [$generated, $thisRank];
			}
		}
		if ($nearest === null) {
			return false;
		}

		$this->transactionService->replaceBookedRow($nearest, $imported, $prefix);
		// Mark Unreceived can't take back a receipt whose credit is gone
		$raw = $income->getReceivedUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		$ids = is_array($snapshot) && is_array($snapshot['transactionIds'] ?? null) ? array_map('intval', $snapshot['transactionIds']) : [];
		if (in_array($nearest->getId(), $ids, true)) {
			$income->setReceivedUndoState(null);
			$this->writeFields($income->getId(), $income->getUserId(), ['received_undo_state' => null]);
		}
		return true;
	}

	/**
	 * Check if a transaction matches any income's auto-detect pattern.
	 */
	public function matchTransactionToIncome(string $userId, string $description, float $amount): ?RecurringIncome {
		$incomes = $this->findActive($userId);

		foreach ($incomes as $income) {
			$pattern = $income->getAutoDetectPattern();
			if (empty($pattern)) {
				continue;
			}

			if (stripos($description, $pattern) !== false) {
				$incomeAmount = $income->amountOn($income->getNextExpectedDate());
				// Allow 20% variance for income (more forgiving than bills)
				if (abs($amount - $incomeAmount) <= $incomeAmount * 0.2) {
					return $income;
				}
			}
		}

		return null;
	}
}
