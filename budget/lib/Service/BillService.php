<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Bill;
use OCA\Budget\Db\BillMapper;
use OCA\Budget\Db\DismissedSuggestionMapper;
use OCA\Budget\Db\RecurringIncomeMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Db\UndoSnapshotSkips;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Exception\ReconciledPaymentException;
use OCA\Budget\Service\Bill\BalanceProjector;
use OCA\Budget\Service\Bill\BillNameMatcher;
use OCA\Budget\Service\Bill\BudgetCalendarEstimates;
use OCA\Budget\Service\Bill\FrequencyCalculator;
use OCA\Budget\Service\Bill\OneTimeSettlement;
use OCA\Budget\Service\Bill\RecurringBillDetector;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;
use OCP\Notification\IManager as INotificationManager;
use Psr\Log\LoggerInterface;

/**
 * Manages bill CRUD operations and summary calculations.
 */
class BillService {
	private BillMapper $mapper;
	private FrequencyCalculator $frequencyCalculator;
	private RecurringBillDetector $recurringDetector;
	private TransactionService $transactionService;
	private IL10N $l;
	private AccountMapper $accountMapper;
	private CurrencyConversionService $currencyConversion;
	private TransactionSplitService $splitService;
	private LoggerInterface $logger;
	private DismissedSuggestionMapper $dismissedMapper;
	private ?AutoShareService $autoShareService;
	private ?RecurringIncomeMapper $incomeMapper;
	private ?GranularShareService $granularShareService;
	private ?UserClock $userClock;
	private ?INotificationManager $notificationManager;

	public function __construct(
		BillMapper $mapper,
		FrequencyCalculator $frequencyCalculator,
		RecurringBillDetector $recurringDetector,
		TransactionService $transactionService,
		IL10N $l,
		AccountMapper $accountMapper,
		CurrencyConversionService $currencyConversion,
		TransactionSplitService $splitService,
		LoggerInterface $logger,
		DismissedSuggestionMapper $dismissedMapper,
		?AutoShareService $autoShareService = null,
		?RecurringIncomeMapper $incomeMapper = null,
		?GranularShareService $granularShareService = null,
		?UserClock $userClock = null,
		?INotificationManager $notificationManager = null,
		private ?PensionRecurringService $pensionRecurringService = null,
		private ?BudgetCalendarEstimates $budgetEstimates = null,
		private ?SettingService $settingService = null,
	) {
		$this->mapper = $mapper;
		$this->frequencyCalculator = $frequencyCalculator;
		$this->recurringDetector = $recurringDetector;
		$this->transactionService = $transactionService;
		$this->l = $l;
		$this->accountMapper = $accountMapper;
		$this->currencyConversion = $currencyConversion;
		$this->splitService = $splitService;
		$this->logger = $logger;
		$this->dismissedMapper = $dismissedMapper;
		$this->autoShareService = $autoShareService;
		$this->incomeMapper = $incomeMapper;
		$this->granularShareService = $granularShareService;
		$this->userClock = $userClock;
		$this->notificationManager = $notificationManager;
	}

	/**
	 * Take down the bill's reminder and overdue notices: they stayed up
	 * after it was paid, skipped or deleted.
	 */
	private function withdrawNotifications(Bill $bill): void {
		if ($this->notificationManager === null) {
			return;
		}
		try {
			$notification = $this->notificationManager->createNotification();
			$notification->setApp('budget')
				->setUser($bill->getUserId())
				->setObject('bill', (string)$bill->getId());
			$this->notificationManager->markProcessed($notification);
		} catch (\Throwable $e) {
			// Only a nicety: never a reason for the action itself to fail
		}
	}

	/** Amount types whose figure is resolved from the destination card at payment time (#347) */
	private const DYNAMIC_AMOUNT_TYPES = ['statement', 'current_balance', 'minimum_payment'];

	/** suggestion_type under which dismissed unrecorded payments are stored (#394) */
	private const UNRECORDED_DISMISS_TYPE = 'unrecorded';
	/** Most occurrences one auto-pay run pays for a bill that fell behind */
	private const MAX_AUTO_PAY_CATCH_UP = 60;

	/** replaceBookedPayment(): the bill booked no payment near the bank row */
	private const BOOKED_NONE = 0;
	/** replaceBookedPayment(): the bank row took the booked payment's place */
	private const BOOKED_REPLACED = 1;
	/** replaceBookedPayment(): the bank row is the copy of a booked payment that stays */
	private const BOOKED_KEPT = 2;

	/** The user's days either side an imported row is matched to a bill by name */
	public const MATCH_WINDOW_SETTING = 'bill_match_window_days';
	public const MATCH_WINDOW_DEFAULT = 5;
	private const MATCH_WINDOW_MAX = 30;

	/** How many years past this one the Bills Calendar carries a balance into (#501) */
	private const MAX_PROJECTED_YEARS = 10;

	/** @var array<string, int> each bill owner's match window, read once */
	private array $matchWindows = [];

	/**
	 * The match window a stored setting asks for: whole days from 1 to 30,
	 * the default for anything else
	 */
	public static function matchWindowDays(?string $value): int {
		if ($value === null || !is_numeric(trim($value))) {
			return self::MATCH_WINDOW_DEFAULT;
		}
		return max(1, min(self::MATCH_WINDOW_MAX, (int)round((float)$value)));
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function find(int $id, string $userId): Bill {
		return $this->mapper->find($id, $userId);
	}

	/**
	 * Refuse a payment action on a bill whose owner can no longer write to
	 * the account(s) it posts into.
	 *
	 * A bill can name another user's account, shared to the bill's owner.
	 * Revoking, leaving or cutting that share to read doesn't touch the bill,
	 * and its actions only check access to the bill itself, so it went on
	 * booking and deleting rows in the other user's ledger, auto-pay included.
	 * Every action that writes to the account checks here first, before the
	 * bill is changed.
	 *
	 * @throws \InvalidArgumentException
	 */
	private function requireWritableAccounts(Bill $bill): void {
		if (!$this->accountsWritable($bill)) {
			throw new \InvalidArgumentException($this->l->t('This bill uses an account you can no longer change. Edit the bill and choose another account.'));
		}
	}

	/**
	 * Remove the pending rows a user's bills booked into accounts the user can
	 * no longer write to. Called when a share ends or is cut back: the rows
	 * sit in the other user's ledger, where that user can neither see the
	 * bill behind them nor stop them.
	 */
	public function dropUnwritablePlaceholders(string $userId): void {
		foreach ($this->mapper->findAll($userId) as $bill) {
			if ($bill->getAccountId() !== null && !$this->accountsWritable($bill)) {
				$this->transactionService->deleteScheduledBillTransactions($bill->getId());
			}
		}
	}

	/**
	 * Whether the bill's owner can still write to every account the bill
	 * posts into. A transfer that has lost its destination can't: a share of
	 * that account ended, its owner reset or was deleted, or it was closed,
	 * and each lets go of it (CrossUserLinks, AccountClosureService). It
	 * still said "transfer", so Mark Paid "paid" it with nothing recorded and
	 * moved it on; now it is refused, saying why, until one is chosen.
	 */
	private function accountsWritable(Bill $bill): bool {
		if (($bill->getIsTransfer() ?? false) && $bill->getDestinationAccountId() === null) {
			return false;
		}
		if ($this->granularShareService === null) {
			return true;
		}
		$accountIds = [$bill->getAccountId()];
		if ($bill->getIsTransfer() ?? false) {
			$accountIds[] = $bill->getDestinationAccountId();
		}
		foreach ($accountIds as $accountId) {
			if ($accountId !== null && !$this->granularShareService->canWrite($bill->getUserId(), ShareItem::TYPE_ACCOUNT, (int)$accountId)) {
				return false;
			}
		}
		return true;
	}

	/**
	 * A dynamic amount type needs a card-like transfer destination to
	 * resolve against.
	 */
	private function validateAmountType(string $amountType, bool $isTransfer, ?int $destinationAccountId): void {
		if ($amountType !== 'fixed' && !in_array($amountType, self::DYNAMIC_AMOUNT_TYPES, true)) {
			throw new \InvalidArgumentException($this->l->t('Invalid amount type'));
		}
		if ($amountType === 'fixed') {
			return;
		}
		if (!$isTransfer || $destinationAccountId === null) {
			throw new \InvalidArgumentException($this->l->t('This amount type requires a transfer with a destination account'));
		}
		$destination = $this->accountMapper->findById($destinationAccountId);
		if (!in_array($destination->getType(), ['credit_card', 'line_of_credit'], true)) {
			throw new \InvalidArgumentException($this->l->t('This amount type is only available for transfers to a credit card'));
		}
		if ($amountType === 'minimum_payment') {
			$this->cardMinimum($destination);
		}
	}

	/**
	 * The card's stored minimum payment. With none it resolved to
	 * min(0, owed) = 0.00: a 0.00 pair booked every month, the transfer
	 * shown paid, and the card never paid down (#399 review, F60).
	 */
	private function cardMinimum(Account $card): float {
		$minimum = (float)($card->getMinimumPayment() ?? 0);
		if ($minimum <= 0) {
			throw new \InvalidArgumentException($this->l->t('The card has no minimum payment set. Set one on the card, or choose another amount.'));
		}
		return $minimum;
	}

	/**
	 * Resolve the payable amount for a dynamic-amount bill (#347).
	 * $dueDate is the statement cut-off (null = use $paidDate); $paidDate is
	 * when the money moves. Returns null for fixed-amount bills.
	 */
	private function resolveDynamicAmount(string $amountType, ?int $destinationAccountId, ?string $dueDate, string $paidDate): ?float {
		if (!in_array($amountType, self::DYNAMIC_AMOUNT_TYPES, true) || $destinationAccountId === null) {
			return null;
		}
		if ($amountType === 'statement') {
			// What was owed at the due date; later charges roll to the next statement
			return $this->transactionService->getStatementAmountForAccount($destinationAccountId, $dueDate ?? $paidDate);
		}
		$owedNow = $this->transactionService->getStatementAmountForAccount($destinationAccountId, $paidDate);
		if ($amountType === 'current_balance') {
			return $owedNow;
		}
		// minimum_payment: the card's stored minimum, never more than is owed
		return min($this->cardMinimum($this->accountMapper->findById($destinationAccountId)), $owedNow);
	}

	public function findAll(string $userId): array {
		return $this->mapper->findAll($userId);
	}

	public function findActive(string $userId): array {
		return $this->mapper->findActive($userId);
	}

	/**
	 * Find existing transactions that might match a bill payment.
	 * Used to avoid creating duplicate transactions when marking a bill paid.
	 *
	 * @return array Scored candidates [{transaction, score, matchReasons}]
	 */
	public function findMatchingTransactions(int $billId, string $userId, ?string $actingUserId = null): array {
		$bill = $this->find($billId, $userId);

		if (!$bill->getAccountId()) {
			return [];
		}

		// The candidates are full rows from the bill's account, offered for
		// linking, which changes them. A user who can't write to that account
		// (a share since revoked or cut to read, or a bill shared without its
		// account) gets none of them: Mark Paid would refuse the link.
		if ($this->granularShareService !== null
			&& !$this->granularShareService->canWrite($actingUserId ?? $userId, ShareItem::TYPE_ACCOUNT, (int)$bill->getAccountId())) {
			return [];
		}

		$dueDate = $bill->getNextDueDate() ?? $this->today($userId);

		return $this->transactionService->findBillPaymentCandidates(
			$bill->getAccountId(),
			$bill->getName(),
			(float)$bill->getAmount(),
			$dueDate
		);
	}

	/**
	 * Bills whose most recent payment has no recorded transaction (#274).
	 *
	 * Marking a bill paid without creating or linking a transaction leaves
	 * the account balance out of step with the bank. This returns recent
	 * occurrences (last $sinceDays days) so the Bills page can surface them.
	 * Deliberate skips (Skip button) never set the last-paid date and are
	 * not flagged, and neither is a payment dismissed from the card (#394).
	 */
	public function findUnrecordedPayments(string $userId, int $sinceDays = 60): array {
		$cutoff = (new \DateTimeImmutable($this->today($userId)))->modify("-{$sinceDays} days")->format('Y-m-d');
		$candidates = [];
		foreach ($this->mapper->findAll($userId) as $bill) {
			$lastPaid = $bill->getLastPaidDate();
			if ($lastPaid !== null && $lastPaid >= $cutoff) {
				$candidates[] = $bill;
			}
		}
		if (empty($candidates)) {
			return [];
		}

		$billIds = array_map(static fn (Bill $b) => $b->getId(), $candidates);
		$rowsByBill = [];
		foreach ($this->transactionService->findRecordedBillTransactions($billIds) as $tx) {
			$rowsByBill[$tx->getBillId()][] = $tx;
		}

		// Payments the user has dismissed as deliberately unrecorded (#394)
		$dismissed = array_flip($this->dismissedMapper->findHashes($userId, self::UNRECORDED_DISMISS_TYPE));

		$currencyMap = $this->withAccountsOf(
			$this->buildCurrencyMap($userId),
			array_map(static fn (Bill $b) => $b->getAccountId(), $candidates)
		);
		$unrecorded = [];
		foreach ($candidates as $bill) {
			if ($this->hasRecordedPayment($bill, $rowsByBill[$bill->getId()] ?? [])) {
				continue;
			}
			if (isset($dismissed[sha1($this->unrecordedPaymentKey($bill->getId(), $bill->getLastPaidDate()))])) {
				continue;
			}
			$unrecorded[] = [
				'billId' => $bill->getId(),
				'name' => $bill->getName(),
				'amount' => (float)$bill->getAmount(),
				'lastPaidDate' => $bill->getLastPaidDate(),
				'accountId' => $bill->getAccountId(),
				// A transfer posts into both: the card offers its actions
				// only when the user can write each
				'isTransfer' => (bool)($bill->getIsTransfer() ?? false),
				'destinationAccountId' => $bill->getDestinationAccountId(),
				'currency' => $bill->getAccountId() !== null
					? ($currencyMap[$bill->getAccountId()] ?? null)
					: null,
				// Lets the card offer Mark Unpaid alongside Dismiss (#394)
				'canMarkUnpaid' => $bill->canMarkUnpaid(),
			];
		}

		usort($unrecorded, static fn ($a, $b) => strcmp($b['lastPaidDate'], $a['lastPaidDate']));
		return $unrecorded;
	}

	/**
	 * A payment the app booked for a bill and the bank's own row of it, both
	 * still in the ledger: the double count an import that didn't recognise
	 * the bank's row leaves behind, for the duplicate finder.
	 *
	 * The booked row is a debit the app generated for one of the user's
	 * bills, in the bill's account and not reconciled: a payment auto-pay or
	 * Mark Paid booked, or the placeholder of the occurrence the bill is
	 * waiting on. The bank's row is an imported debit in the same account
	 * that pays no bill, of the same amount to the penny, within the match
	 * window of it (the owner's setting, no wider than the bill's schedule
	 * allows), naming the bill: its pattern, or its name (BillNameMatcher).
	 * A row can be in more than one pair; merging one settles the rest.
	 *
	 * @return list<array{billId: int, billName: string, booked: array, bank: array}>
	 */
	public function findPaymentPairs(string $userId): array {
		// Only bills whose accounts the owner can still write to: a bill keeps
		// an account another user shared with its owner after the share ends,
		// and listing that account's bank rows would show the other user's
		// ledger. Merge refuses such a bill anyway.
		$bills = [];
		foreach ($this->mapper->findAll($userId) as $bill) {
			if ($bill->getAccountId() !== null && $this->accountsWritable($bill)) {
				$bills[$bill->getId()] = $bill;
			}
		}
		if ($bills === []) {
			return [];
		}

		$bookedByAccount = [];
		foreach ($this->transactionService->findGeneratedBillDebits(array_keys($bills)) as $row) {
			$bill = $bills[$row->getBillId()] ?? null;
			if ($bill === null || $row->getAccountId() !== $bill->getAccountId() || $row->getReconciled()) {
				continue;
			}
			// A placeholder only for the occurrence the bill still owes: the
			// bank's row of it pays the bill
			if (($row->getStatus() ?? 'cleared') === 'scheduled' && $row->getDate() !== $bill->getNextDueDate()) {
				continue;
			}
			$bookedByAccount[$row->getAccountId()][] = $row;
		}

		$accounts = [];
		foreach ($this->accountMapper->findByIds(array_keys($bookedByAccount)) as $account) {
			$accounts[$account->getId()] = $account;
		}
		$pairs = [];
		foreach ($bookedByAccount as $accountId => $bookedRows) {
			$from = (new \DateTimeImmutable($bookedRows[0]->getDate()))->modify('-' . self::MATCH_WINDOW_MAX . ' days')->format('Y-m-d');
			$to = (new \DateTimeImmutable(end($bookedRows)->getDate()))->modify('+' . self::MATCH_WINDOW_MAX . ' days')->format('Y-m-d');
			$bankRows = $this->transactionService->findUnbilledImportedDebits($accountId, $from, $to);
			if ($bankRows === []) {
				continue;
			}
			$account = $accounts[$accountId] ?? null;
			foreach ($bookedRows as $booked) {
				$bill = $bills[$booked->getBillId()];
				$days = $this->nameMatchWindow($bill);
				foreach ($bankRows as $bank) {
					$daysOff = abs((strtotime((string)$bank->getDate()) - strtotime((string)$booked->getDate())) / 86400);
					if ($daysOff > $days
						|| MoneyCalculator::compare((float)$bank->getAmount(), (float)$booked->getAmount(), 2) !== 0
						|| (!($bill->getIsTransfer() ?? false) && $bank->getLinkedTransactionId() !== null)
						|| !$this->bankRowNamesBill($bill, $bank)) {
						continue;
					}
					$pairs[] = [
						'billId' => (int)$bill->getId(),
						'billName' => (string)$bill->getName(),
						'booked' => $this->pairRow($booked, $account),
						'bank' => $this->pairRow($bank, $account),
					];
				}
			}
		}
		return $pairs;
	}

	/** The bank row's text holds the bill's pattern, or names the bill */
	private function bankRowNamesBill(Bill $bill, \OCA\Budget\Db\Transaction $bank): bool {
		$pattern = $this->matchPattern($bill);
		if ($pattern !== '' && stripos($bank->getDescription() . ' ' . ($bank->getVendor() ?? ''), $pattern) !== false) {
			return true;
		}
		return BillNameMatcher::matches((string)$bill->getName(), (string)$bank->getDescription(), (string)($bank->getVendor() ?? ''));
	}

	/** A row of a payment pair, as the duplicate finder shows it */
	private function pairRow(\OCA\Budget\Db\Transaction $row, ?Account $account): array {
		return [
			'id' => (int)$row->getId(),
			'accountId' => (int)$row->getAccountId(),
			'accountName' => $account?->getName(),
			'currency' => $account?->getCurrency() ?: null,
			'date' => $row->getDate(),
			'description' => $row->getDescription(),
			'vendor' => $row->getVendor(),
			'amount' => (float)$row->getAmount(),
			'type' => $row->getType(),
			'status' => $row->getStatus() ?? 'cleared',
		];
	}

	/**
	 * Merge a payment the app booked for a bill with the bank's own row of
	 * it, as findPaymentPairs() lists them. The bank's row stays, with its
	 * date, text and cleared status, and takes the bill, its category, tags
	 * and splits and whatever the user added to the booked row; the booked
	 * row goes. A placeholder of the occurrence the bill still owes is paid
	 * with the bank's row instead, which moves the bill on.
	 *
	 * Only a pair the finder would list now can be merged: the ids come from
	 * the browser, and either row may have changed since the list was read.
	 *
	 * @return array{billId: int, transactionId: int}
	 * @throws \InvalidArgumentException when the two rows are no longer a pair
	 */
	public function mergePayment(string $userId, int $billId, int $bookedId, int $bankId): array {
		$pair = null;
		foreach ($this->findPaymentPairs($userId) as $candidate) {
			if ($candidate['billId'] === $billId && $candidate['booked']['id'] === $bookedId && $candidate['bank']['id'] === $bankId) {
				$pair = $candidate;
				break;
			}
		}
		$booked = $pair !== null ? $this->transactionService->findTransaction($bookedId) : null;
		$bank = $pair !== null ? $this->transactionService->findTransaction($bankId) : null;
		if ($pair === null || $booked === null || $bank === null) {
			throw new \InvalidArgumentException($this->l->t('These two rows can no longer be merged. Reload the list to see where they stand.'));
		}
		$bill = $this->find($pair['billId'], $userId);
		$this->requireWritableAccounts($bill);

		if (($booked->getStatus() ?? 'cleared') === 'scheduled') {
			$this->markPaid($bill->getId(), $userId, $bank->getDate(), false, $bankId, $bill->getNextDueDate());
		} elseif ($this->swapBookedPayment($bill, $booked, $bank) !== self::BOOKED_REPLACED) {
			throw new \RuntimeException($this->l->t('The payment could not be merged'));
		}
		return ['billId' => (int)$bill->getId(), 'transactionId' => $bankId];
	}

	/** Days a bill's payment can wait for the bank's row before it is listed (findUnconfirmedPayments()) */
	public const UNCONFIRMED_AFTER_DAYS = 7;

	/**
	 * Bill payments the bank's rows haven't shown a week on, in accounts the
	 * bank's rows come into (accountTakesStatements()), for the Bills page:
	 *
	 * - 'overdue': a bill whose due date is more than a week gone with no
	 *   payment matched to it. Its placeholder stays scheduled, out of the
	 *   balance, for as long as that lasts; deleting it wouldn't settle the
	 *   bill, so it is listed for the user to pay, skip or end instead.
	 * - 'unconfirmed': a payment auto-pay booked as pending that no bank row
	 *   has taken the place of. It counts in the balance meanwhile, so one
	 *   that never happened, or that the bank took a different amount for,
	 *   would otherwise go unnoticed.
	 *
	 * @return list<array<string, mixed>> oldest first
	 */
	public function findUnconfirmedPayments(string $userId): array {
		$cutoff = (new \DateTimeImmutable($this->today($userId)))->modify('-' . self::UNCONFIRMED_AFTER_DAYS . ' days')->format('Y-m-d');
		$bills = [];
		$takesStatements = [];
		foreach ($this->mapper->findAll($userId) as $bill) {
			$accountId = $bill->getAccountId();
			// Not an account the owner can no longer write to (a share that
			// ended): its rows are the other user's, and the actions refuse it
			if ($accountId === null || !$this->accountsWritable($bill)) {
				continue;
			}
			$takesStatements[$accountId] ??= $this->transactionService->accountTakesStatements($accountId);
			if ($takesStatements[$accountId]) {
				$bills[$bill->getId()] = $bill;
			}
		}
		if ($bills === []) {
			return [];
		}
		$currencyMap = $this->withAccountsOf(
			$this->buildCurrencyMap($userId),
			array_map(static fn (Bill $b) => $b->getAccountId(), $bills)
		);

		$items = [];
		foreach ($bills as $bill) {
			$due = $bill->getNextDueDate();
			if ($bill->getIsActive() && $due !== null && $due <= $cutoff) {
				$items[] = $this->unconfirmedItem('overdue', $bill, $due, (float)$bill->getAmount(), null, $currencyMap);
			}
		}
		foreach ($this->transactionService->findGeneratedBillDebits(array_keys($bills)) as $row) {
			$bill = $bills[$row->getBillId()] ?? null;
			// In the bill's own account: a row left in one the bill has since
			// moved away from isn't the bill's to confirm
			if ($bill !== null && $row->getAccountId() === $bill->getAccountId()
				&& $row->getStatus() === 'pending' && !$row->getReconciled() && $row->getDate() <= $cutoff) {
				$items[] = $this->unconfirmedItem('unconfirmed', $bill, (string)$row->getDate(), (float)$row->getAmount(), (int)$row->getId(), $currencyMap);
			}
		}
		usort($items, static fn ($a, $b) => [$a['date'], $a['billId']] <=> [$b['date'], $b['billId']]);
		return $items;
	}

	/** @param array<int, string|null> $currencyMap */
	private function unconfirmedItem(string $kind, Bill $bill, string $date, float $amount, ?int $transactionId, array $currencyMap): array {
		return [
			'kind' => $kind,
			'billId' => (int)$bill->getId(),
			'name' => (string)$bill->getName(),
			'date' => $date,
			'amount' => $amount,
			'transactionId' => $transactionId,
			'accountId' => $bill->getAccountId(),
			'isTransfer' => (bool)($bill->getIsTransfer() ?? false),
			'destinationAccountId' => $bill->getDestinationAccountId(),
			'currency' => $currencyMap[$bill->getAccountId()] ?? null,
		];
	}

	/**
	 * Take a payment auto-pay booked as pending as the bank's word too, from
	 * the Bills page list, when the user can see it went out (a statement
	 * that lists it under another amount, a row they won't import).
	 *
	 * @throws \InvalidArgumentException when the row isn't one of the list's
	 */
	public function confirmPayment(string $userId, int $billId, int $transactionId): void {
		foreach ($this->findUnconfirmedPayments($userId) as $item) {
			if ($item['billId'] === $billId && $item['transactionId'] === $transactionId) {
				$bill = $this->find($item['billId'], $userId);
				$this->requireWritableAccounts($bill);
				$row = $this->transactionService->findTransaction($transactionId);
				if ($row !== null) {
					$this->transactionService->update($transactionId, $this->accountMapper->findById($row->getAccountId())->getUserId(), ['status' => 'cleared']);
				}
				return;
			}
		}
		throw new \InvalidArgumentException($this->l->t('That payment is no longer waiting for the bank. Reload the page to see where it stands.'));
	}

	/**
	 * Record the missing transaction for a payment that was marked paid
	 * without one (#274). Creates a cleared transaction (both legs for
	 * transfers) dated the bill's last paid date and linked to the bill.
	 */
	public function recordMissedPayment(int $id, string $userId): array {
		$bill = $this->find($id, $userId);

		$lastPaid = $bill->getLastPaidDate();
		if ($lastPaid === null) {
			throw new \InvalidArgumentException($this->l->t('This bill has never been marked as paid'));
		}
		if ($bill->getAccountId() === null) {
			throw new \InvalidArgumentException($this->l->t('Assign an account to the bill first'));
		}
		$this->requireWritableAccounts($bill);

		// The bill may reference an account that has since been deleted — give an
		// actionable message instead of a raw lookup failure surfacing as the
		// generic "Failed to record the payment" (#333, #334).
		try {
			$this->accountMapper->findById($bill->getAccountId());
		} catch (DoesNotExistException $e) {
			throw new \InvalidArgumentException($this->l->t('The account linked to this bill no longer exists. Edit the bill and choose an account.'));
		}

		// Idempotence guard: refuse when a payment transaction already exists
		if ($this->hasRecordedPayment($bill, $this->transactionService->findRecordedBillTransactions([$id]))) {
			throw new \InvalidArgumentException($this->l->t('A transaction for this payment already exists'));
		}

		$transaction = $this->transactionService->createFromBill($userId, $bill, $lastPaid, 'cleared');
		$this->applySplitTemplate($bill, $transaction, $userId);

		// The payment's snapshot now names this row, so the card sees the
		// payment as recorded and Mark Unpaid takes the row back with it
		$snapshot = $this->paymentSnapshot($bill);
		if ($snapshot !== null) {
			$ids = is_array($snapshot['createdTransactionIds'] ?? null) ? $snapshot['createdTransactionIds'] : [];
			$ids[] = $transaction->getId();
			if ($transaction->getLinkedTransactionId()) {
				$ids[] = $transaction->getLinkedTransactionId();
			}
			$snapshot['createdTransactionIds'] = array_values(array_unique(array_map('intval', $ids)));
			$bill->setPaidUndoState(json_encode($snapshot));
			try {
				$this->mapper->update($bill);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to note the recorded payment on bill {$id}: {$e->getMessage()}");
			}
		}

		return ['transaction' => $transaction];
	}

	/**
	 * Acknowledge that a payment has no transaction on purpose, so the
	 * unrecorded-payments card stops listing it (#394). The dismissal is
	 * keyed on the paid date, so the bill's next payment without a
	 * transaction is flagged afresh.
	 */
	public function dismissUnrecordedPayment(int $id, string $userId): void {
		$bill = $this->find($id, $userId);

		$lastPaid = $bill->getLastPaidDate();
		if ($lastPaid === null) {
			throw new \InvalidArgumentException($this->l->t('This bill has never been marked as paid'));
		}

		$key = $this->unrecordedPaymentKey($bill->getId(), $lastPaid);
		$this->dismissedMapper->dismiss($userId, self::UNRECORDED_DISMISS_TYPE, sha1($key), $key);
	}

	private function unrecordedPaymentKey(int $billId, string $paidDate): string {
		return $billId . ':' . $paidDate;
	}

	/**
	 * Whether the bill's last payment has a transaction behind it (#274).
	 *
	 * The snapshot markPaid() leaves on the bill names the rows that payment
	 * recorded or linked, so when it describes this payment the answer is
	 * those rows, found by id. Moving one to the bank's date, or linking a
	 * bank row from weeks before the click, can't hide it, and a row of an
	 * earlier payment can't stand in for it, a few days off or the same day.
	 *
	 * Payments from before the snapshot existed are matched by date: a row of
	 * the bill near the paid date, within half the bill's interval (14 days
	 * at most), so a weekly bill's previous payment isn't taken for this one.
	 *
	 * So are payments whose snapshot names no row of them: 2.54.0's Record
	 * transaction booked the row without adding it to the snapshot, and the
	 * card listed the payment again and Record booked it twice. The row must
	 * then sit nearer this payment than the one before it, so an earlier
	 * payment's row (two overdue occurrences paid the same day) still can't
	 * stand in for this one.
	 *
	 * @param \OCA\Budget\Db\Transaction[] $rows the bill's non-scheduled transactions
	 */
	private function hasRecordedPayment(Bill $bill, array $rows): bool {
		$paidDate = $bill->getLastPaidDate();
		if ($paidDate === null) {
			return false;
		}

		$previousPaid = null;
		$snapshot = $this->paymentSnapshot($bill);
		// Early snapshots didn't record a linked row at all
		if ($snapshot !== null && array_key_exists('linkedTransactionId', $snapshot)) {
			$ids = is_array($snapshot['createdTransactionIds'] ?? null) ? $snapshot['createdTransactionIds'] : [];
			if ($snapshot['linkedTransactionId'] !== null) {
				$ids[] = $snapshot['linkedTransactionId'];
			}
			// Paid with a row already there (#399). By date alone a re-opened
			// one-time bill's row read as the earlier payment's: it was last
			// paid on that same day.
			if (isset($snapshot['usedTransactionId'])) {
				$ids[] = $snapshot['usedTransactionId'];
			}
			$ids = array_map('intval', array_filter($ids, 'is_numeric'));
			foreach ($rows as $tx) {
				if (in_array($tx->getId(), $ids, true)) {
					return true;
				}
			}
			$previous = $snapshot['previousState']['lastPaidDate'] ?? null;
			$previousPaid = is_string($previous) && $previous !== '' ? $previous : null;
		}

		$window = match ($bill->getFrequency()) {
			'daily' => 0,
			'weekly' => 3,
			'biweekly', 'semi-monthly' => 6,
			default => 14,
		};
		foreach ($rows as $tx) {
			$distance = abs(strtotime($tx->getDate()) - strtotime($paidDate));
			if ($distance > $window * 86400) {
				continue;
			}
			if ($previousPaid !== null && $distance >= abs(strtotime($tx->getDate()) - strtotime($previousPaid))) {
				continue;
			}
			return true;
		}
		return false;
	}

	/**
	 * The undo snapshot markPaid() left on the bill, when it describes the
	 * bill's last payment.
	 */
	private function paymentSnapshot(Bill $bill): ?array {
		$raw = $bill->getPaidUndoState();
		$decoded = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (!is_array($decoded) || ($decoded['paidDate'] ?? null) !== $bill->getLastPaidDate()) {
			return null;
		}
		return $decoded;
	}

	/**
	 * The payment already in the ledger for the occurrence the bill is due
	 * on, if it has one (#399). Mark Paid only compared the page's due date
	 * with the bill's, and the bill's own rows were never offered as the
	 * payment: a bill made due again (switched to One-Time, its schedule
	 * edited) was paid a second time with one click.
	 *
	 * @param string|null $expectedDueDate the occurrence the page showed;
	 *                                     none to report once the bill has moved past it (Mark Paid then
	 *                                     refuses it as already recorded)
	 * @param string|null $actingUserId the person asking: only a row in an
	 *                                  account they can write to is reported (see recordedPaymentFor())
	 * @return array{id: int, date: string, amount: float}|null
	 */
	public function recordedPaymentForPendingOccurrence(int $id, string $userId, ?string $expectedDueDate = null, ?string $actingUserId = null): ?array {
		$bill = $this->find($id, $userId);
		if ($expectedDueDate !== null && $expectedDueDate !== '' && $expectedDueDate !== $bill->getNextDueDate()) {
			return null;
		}
		$row = $this->recordedPaymentFor($bill, $actingUserId);
		return $row === null ? null : [
			'id' => (int)$row->getId(),
			'date' => substr((string)$row->getDate(), 0, 10),
			'amount' => (float)$row->getAmount(),
		];
	}

	/**
	 * The row of the bill in the ledger that already pays the occurrence it
	 * is due on, if it has one (pendingPaymentAmong()).
	 *
	 * @param string|null $actingUserId the person asking, when it is one
	 */
	private function recordedPaymentFor(Bill $bill, ?string $actingUserId = null): ?\OCA\Budget\Db\Transaction {
		$due = $bill->getNextDueDate();
		if (!$bill->getIsActive() || $due === null || $due === '') {
			return null;
		}
		return $this->pendingPaymentAmong($bill, $this->transactionService->findRecordedBillTransactions([(int)$bill->getId()]), $actingUserId);
	}

	/**
	 * Which of the bill's rows already pays the occurrence it is due on:
	 * one dated no earlier than the due window before the occurrence. A row
	 * from before that is another occurrence's: a monthly bill paid in
	 * October and switched to One-Time for November offered October's
	 * payment as November's, and "Use that payment" left November unpaid.
	 * A one-time bill's payment may also come earlier in the month it is
	 * due (an invoice paid when it arrived), and is the one it has: a bill
	 * re-opened was last paid by that very row. A recurring bill's must
	 * also be dated after the last payment (a late payment of the previous
	 * occurrence is that one's) and not be a row the last payment booked,
	 * linked or used itself. A pre-booked row is no payment, and nor is one
	 * in an account the person asking can't write to: a bill with no
	 * account pays from anyone's, and its date and amount were shown to
	 * someone the bill alone was shared with. The bill's own account comes
	 * first (a transfer's deposit carries the bill too), then the nearest
	 * the date.
	 *
	 * Mark Paid asks it of every row the bill has; Bills by Month of the
	 * year's, as the owner, so that the payment it draws for the date the
	 * bill is due on is the one Mark Paid would use (#399). For a bill due
	 * around the year it asks of every row too, as the payment may be dated
	 * in another year (dueAroundYear()).
	 *
	 * @param iterable<\OCA\Budget\Db\Transaction> $rows the bill's rows
	 * @param string|null $actingUserId the person asking, when it is one
	 */
	private function pendingPaymentAmong(Bill $bill, iterable $rows, ?string $actingUserId = null): ?\OCA\Budget\Db\Transaction {
		$due = $bill->getNextDueDate();
		if (!$bill->getIsActive() || $due === null || $due === '') {
			return null;
		}
		$oneTime = $bill->getFrequency() === 'one-time';
		$lastPaid = $bill->getLastPaidDate();
		$from = $this->dueWindowStart($bill);
		if ($oneTime) {
			$from = min($from, substr($due, 0, 7) . '-01');
		}
		$lastPayment = $this->lastPaymentRowIds($bill);

		$best = null;
		$rank = null;
		foreach ($rows as $row) {
			$date = substr((string)$row->getDate(), 0, 10);
			if (($row->getStatus() ?? 'cleared') === 'scheduled' || $date < $from) {
				continue;
			}
			if (!$oneTime && (($lastPaid !== null && $date <= $lastPaid)
				|| in_array((int)$row->getId(), $lastPayment, true))) {
				continue;
			}
			if ($actingUserId !== null && $this->granularShareService !== null
				&& !$this->granularShareService->canWrite($actingUserId, ShareItem::TYPE_ACCOUNT, (int)$row->getAccountId())) {
				continue;
			}
			$thisRank = [(int)($row->getAccountId() !== $bill->getAccountId()), abs(strtotime($date) - strtotime($due)), (int)$row->getId()];
			if ($rank === null || $thisRank < $rank) {
				[$best, $rank] = [$row, $thisRank];
			}
		}
		return $best;
	}

	/**
	 * The rows the bill's latest snapshot says its payment booked, linked
	 * or used, whichever payment it describes
	 *
	 * @return int[]
	 */
	private function lastPaymentRowIds(Bill $bill): array {
		$raw = $bill->getPaidUndoState();
		$decoded = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (!is_array($decoded)) {
			return [];
		}
		$ids = is_array($decoded['createdTransactionIds'] ?? null) ? $decoded['createdTransactionIds'] : [];
		foreach (['linkedTransactionId', 'usedTransactionId'] as $key) {
			if (isset($decoded[$key])) {
				$ids[] = $decoded[$key];
			}
		}
		return array_values(array_map('intval', array_filter($ids, 'is_numeric')));
	}

	/**
	 * Build a map of accountId => currency for the user's accounts.
	 */
	private function buildCurrencyMap(string $userId): array {
		return $this->currencyMapFor($this->accountMapper->findAll($userId));
	}

	/**
	 * @param Account[] $accounts
	 * @return array<int, string|null> account id => currency code
	 */
	private function currencyMapFor(array $accounts): array {
		$map = [];
		foreach ($accounts as $account) {
			$map[$account->getId()] = $account->getCurrency() ?: null;
		}
		return $map;
	}

	/**
	 * Add to a currency map the accounts it doesn't hold yet among the ones
	 * named, whoever owns them. A bill can be paid from an account another
	 * user shared with its owner, which the owner's own account list never
	 * holds, so such a bill was shown in the base currency and totalled
	 * unconverted.
	 *
	 * @param array<int, string|null> $map account id => currency code
	 * @param array<int|null> $accountIds
	 * @return array<int, string|null>
	 */
	private function withAccountsOf(array $map, array $accountIds): array {
		$missing = [];
		foreach ($accountIds as $id) {
			if ($id !== null && !array_key_exists((int)$id, $map)) {
				$missing[(int)$id] = true;
			}
		}
		if ($missing === []) {
			return $map;
		}
		return $map + $this->currencyMapFor($this->accountMapper->findByIds(array_keys($missing)));
	}

	/**
	 * Set the non-persisted currency property on each bill from its linked account.
	 *
	 * @param Bill[] $bills
	 * @return Bill[]
	 */
	public function enrichBillsWithCurrency(array $bills, string $userId): array {
		$currencyMap = $this->withAccountsOf(
			$this->buildCurrencyMap($userId),
			array_map(static fn (Bill $b) => $b->getAccountId(), $bills)
		);
		$baseCurrency = $this->currencyConversion->getBaseCurrency($userId);
		foreach ($bills as $bill) {
			$accountId = $bill->getAccountId();
			$bill->setCurrency($accountId !== null && isset($currencyMap[$accountId])
				? $currencyMap[$accountId]
				: $baseCurrency);
		}
		return $bills;
	}

	/**
	 * enrichBillsWithCurrency() for bills shared with someone else: the rows
	 * GranularShareService::getSharedBills() returns, each priced from its
	 * OWNER's account, or the owner's base currency, as the owner sees it.
	 *
	 * @param array[] $bills serialized bills carrying their owner's userId
	 * @return array[]
	 */
	public function enrichSharedBillsWithCurrency(array $bills): array {
		$maps = [];
		$bases = [];
		foreach ($bills as &$bill) {
			$owner = (string)($bill['userId'] ?? '');
			$maps[$owner] ??= $this->buildCurrencyMap($owner);
			$bases[$owner] ??= $this->currencyConversion->getBaseCurrency($owner);
			$accountId = $bill['accountId'] ?? null;
			$maps[$owner] = $this->withAccountsOf($maps[$owner], [$accountId]);
			$bill['currency'] = $accountId !== null && isset($maps[$owner][$accountId])
				? $maps[$owner][$accountId]
				: $bases[$owner];
		}
		unset($bill);
		return $bills;
	}

	public function findByType(string $userId, ?bool $isTransfer = null, ?bool $isActive = null, bool $activeOrRevertible = false): array {
		return $this->mapper->findByType($userId, $isTransfer, $isActive, $activeOrRevertible);
	}

	public function findOverdue(string $userId): array {
		return $this->mapper->findOverdue($userId, $this->today($userId));
	}

	public function findDueThisMonth(string $userId): array {
		$today = new \DateTimeImmutable($this->today($userId));
		return $this->mapper->findDueInRange($userId, $today->format('Y-m-01'), $today->format('Y-m-t'));
	}

	/**
	 * Find upcoming bills (including overdue) sorted by due date.
	 */
	public function findUpcoming(string $userId, int $days = 30): array {
		// The user's today: on the server's UTC date a bill due today was
		// "overdue" every evening west of UTC
		$startDate = $this->today($userId);
		$overdue = $this->mapper->findOverdue($userId, $startDate);
		$endDate = (new \DateTimeImmutable($startDate))->modify("+{$days} days")->format('Y-m-d');
		$upcoming = $this->mapper->findDueInRange($userId, $startDate, $endDate);

		$allBills = array_merge($overdue, $upcoming);

		// Remove duplicates
		$seen = [];
		$uniqueBills = [];
		foreach ($allBills as $bill) {
			$id = $bill->getId();
			if (!isset($seen[$id])) {
				$seen[$id] = true;
				$uniqueBills[] = $bill;
			}
		}

		// Sort by next due date
		usort($uniqueBills, function ($a, $b) {
			$dateA = $a->getNextDueDate() ?? '9999-12-31';
			$dateB = $b->getNextDueDate() ?? '9999-12-31';
			return strcmp($dateA, $dateB);
		});

		return $uniqueBills;
	}

	public function create(
		string $userId,
		string $name,
		float $amount,
		string $frequency = 'monthly',
		?int $dueDay = null,
		?int $dueMonth = null,
		?int $categoryId = null,
		?int $accountId = null,
		?string $autoDetectPattern = null,
		?string $description = null,
		?string $notes = null,
		?int $reminderDays = null,
		?string $customRecurrencePattern = null,
		bool $createTransaction = true,
		?string $transactionDate = null,
		bool $autoPayEnabled = false,
		bool $isTransfer = false,
		?int $destinationAccountId = null,
		?string $transferDescriptionPattern = null,
		array $tagIds = [],
		?string $endDate = null,
		?int $remainingPayments = null,
		?array $splitTemplate = null,
		?string $startDate = null,
		bool $excludedFromForecast = false,
		string $amountType = 'fixed',
	): Bill {
		// Validate auto-pay requires account
		if ($autoPayEnabled && $accountId === null) {
			throw new \InvalidArgumentException($this->l->t('Auto-pay requires an account to be set'));
		}

		// Validate transfer requires destination account
		if ($isTransfer && $destinationAccountId === null) {
			throw new \InvalidArgumentException($this->l->t('Transfer requires a destination account'));
		}

		// Validate transfer cannot have same source and destination
		if ($isTransfer && $accountId !== null && $accountId === $destinationAccountId) {
			throw new \InvalidArgumentException($this->l->t('Cannot transfer to the same account'));
		}

		$this->validateAmountType($amountType, $isTransfer, $destinationAccountId);
		if ($amountType !== 'fixed') {
			// Initial estimate: resolved against the card right now. Refined to
			// the actual amount on every markPaid().
			$amount = $this->resolveDynamicAmount($amountType, $destinationAccountId, null, $this->today($userId)) ?? $amount;
		}

		$bill = new Bill();
		$bill->setUserId($userId);
		$bill->setName($name);
		$bill->setAmount($amount);
		$bill->setAmountType($amountType);
		$bill->setFrequency($frequency);
		$bill->setDueDay($dueDay);
		$bill->setDueMonth($dueMonth);
		$bill->setCategoryId($categoryId);
		$bill->setAccountId($accountId);
		$bill->setAutoDetectPattern($autoDetectPattern);
		$bill->setDescription($description);
		$bill->setIsActive(true);
		$bill->setNotes($notes);
		$bill->setReminderDays($reminderDays);
		$bill->setCustomRecurrencePattern($customRecurrencePattern);
		$bill->setAutoPayEnabled($autoPayEnabled);
		$bill->setAutoPayFailed(false);
		$bill->setIsTransfer($isTransfer);
		$bill->setDestinationAccountId($destinationAccountId);
		$bill->setTransferDescriptionPattern($transferDescriptionPattern);
		$bill->setTagIdsArray($tagIds);
		$bill->setStartDate($startDate);
		$bill->setEndDate($endDate);
		$bill->setRemainingPayments($remainingPayments);
		// A one-time bill's date is the whole schedule: its day and month
		// follow the date so the Bills Calendar puts it in the right month
		// (#375). The calculator returns this date verbatim, past or not.
		if ($frequency === 'one-time' && $startDate !== null && $startDate !== '') {
			$dueDay = (int)(new \DateTime($startDate))->format('j');
			$dueMonth = (int)(new \DateTime($startDate))->format('n');
			$bill->setDueDay($dueDay);
			$bill->setDueMonth($dueMonth);
		}
		$bill->setExcludedFromForecast($excludedFromForecast);
		$bill->setCreateTransaction($createTransaction);
		if ($splitTemplate !== null) {
			$bill->setSplitTemplateArray($splitTemplate);
			// When splits define the categories, clear the bill-level category
			$bill->setCategoryId(null);
		}
		$bill->setCreatedAt(date('Y-m-d H:i:s'));

		if ($frequency === 'one-time' && ($startDate === null || $startDate === '')) {
			// Without it the date was made up from a day and month, and a
			// bill with no month landed on 1 January next year (#399)
			throw new \InvalidArgumentException($this->l->t('A one-time bill needs its due date'));
		}

		// The first occurrence from today, never before the start date. The
		// start date doubles as the anchor for weekly/biweekly: occurrences
		// fall on startDate + n*interval, so the week parity is fixed by the
		// user's chosen first payment date, not by when the bill happened to
		// be created (#364)
		$nextDue = $this->firstDue($bill, $this->today($userId));
		if ($nextDue === null || ($endDate !== null && $endDate !== '' && $nextDue > $endDate)) {
			// Ends before it is ever due: nothing to pay, nothing to pre-book
			$bill->setIsActive(false);
			$nextDue = null;
		}
		$bill->setNextDueDate($nextDue);

		$bill = $this->mapper->insert($bill);

		// Pre-create the next occurrence if requested and the bill has an
		// account. Always a scheduled placeholder: creating a bill records no
		// payment, whatever date the row carries. Found live with #375 - a
		// one-time bill dated in the past got a CLEARED row on creation,
		// GBP 321.60 booked as spent for an invoice nobody had paid, because
		// createFromBill() reads an explicit date in the past as a payment.
		if ($createTransaction && $accountId !== null && $bill->getIsActive()) {
			try {
				$transaction = $this->transactionService->createFromBill(
					$userId,
					$bill,
					$transactionDate,
					'scheduled'
				);
				$this->applySplitTemplate($bill, $transaction, $userId);
			} catch (\Exception $e) {
				// Log error but don't fail bill creation
				$this->logger->warning("Failed to create transaction for bill {$bill->getId()}: {$e->getMessage()}");
			}
		}

		if ($this->autoShareService !== null) {
			$this->autoShareService->autoShareNewEntity($userId, ShareItem::TYPE_BILL, $bill->getId());
		}

		return $bill;
	}

	public function update(int $id, string $userId, array $updates): Bill {
		$bill = $this->find($id, $userId);
		$dbUpdates = [];

		// The controller and older clients say 'active'; the column is is_active
		if (array_key_exists('active', $updates)) {
			$updates['isActive'] = (bool)$updates['active'];
			unset($updates['active']);
		}

		// Validate auto-pay requires account when enabling
		if (isset($updates['autoPayEnabled']) && $updates['autoPayEnabled'] === true) {
			$currentAccountId = $updates['accountId'] ?? $bill->getAccountId();
			if ($currentAccountId === null) {
				throw new \InvalidArgumentException($this->l->t('Auto-pay requires an account to be set'));
			}
		}

		// Auto-disable auto-pay if account is being removed
		if (array_key_exists('accountId', $updates) && $updates['accountId'] === null) {
			$updates['autoPayEnabled'] = false;
			$updates['autoPayFailed'] = false;
		}

		// Dynamic amount types: validate and refresh the estimate (#347)
		if (array_key_exists('isTransfer', $updates) && !$updates['isTransfer']
			&& ($updates['amountType'] ?? $bill->getAmountType() ?? 'fixed') !== 'fixed') {
			// No longer a transfer — nothing to resolve the amount against
			$updates['amountType'] = 'fixed';
		}
		if (isset($updates['amountType']) && $updates['amountType'] !== 'fixed') {
			$isTransfer = $updates['isTransfer'] ?? ($bill->getIsTransfer() ?? false);
			$destinationId = $updates['destinationAccountId'] ?? $bill->getDestinationAccountId();
			$this->validateAmountType($updates['amountType'], (bool)$isTransfer, $destinationId);
			$updates['amount'] = $this->resolveDynamicAmount($updates['amountType'], $destinationId, null, $this->today($userId));
		} elseif (isset($updates['amountType'])) {
			$this->validateAmountType($updates['amountType'], true, null);
		}

		// The bill as it will be, for the schedule decisions below
		$edited = clone $bill;
		foreach ($updates as $key => $value) {
			if (property_exists($edited, $key)) {
				$edited->{'set' . ucfirst($key)}($value);
			}
		}
		// Legacy rows hold NULL where the form sends the default
		$defaults = ['createTransaction' => true, 'isTransfer' => false, 'amountType' => 'fixed', 'excludedFromForecast' => false];
		$changed = fn (string $key): bool => array_key_exists($key, $updates)
			&& $this->differs($bill->{'get' . ucfirst($key)}() ?? ($defaults[$key] ?? null), $updates[$key]);

		// The schedule changed only if one of its fields did, not because the
		// form sent them back unchanged: recalculating on every edit put a
		// paid-ahead bill back on the occurrence already paid and undid skips
		$scheduleKeys = ['frequency', 'dueDay', 'dueMonth', 'customRecurrencePattern', 'startDate'];
		$scheduleChanged = false;
		foreach ($scheduleKeys as $key) {
			$scheduleChanged = $scheduleChanged || $changed($key);
		}

		if ($edited->getFrequency() === 'one-time') {
			if ($edited->getStartDate() === null || $edited->getStartDate() === '') {
				throw new \InvalidArgumentException($this->l->t('A one-time bill needs its due date'));
			}
			// A one-time bill's date is its schedule (#375): day and month follow it
			$date = new \DateTimeImmutable($edited->getStartDate());
			foreach (['dueDay' => (int)$date->format('j'), 'dueMonth' => (int)$date->format('n')] as $key => $value) {
				if ($value !== $edited->{'get' . ucfirst($key)}()) {
					$edited->{'set' . ucfirst($key)}($value);
					$updates[$key] = $value;
				}
			}
		}

		// Pausing and resuming, and what an edit does to whether there is
		// anything left to pay
		$wasActive = (bool)$bill->getIsActive();
		$resuming = array_key_exists('isActive', $updates) && $updates['isActive'] && !$wasActive;
		$extended = !$wasActive && $bill->getNextDueDate() === null && $edited->getFrequency() !== 'one-time'
			&& ($changed('endDate') || $changed('remainingPayments') || $changed('frequency'));
		$today = $this->today($userId);
		// The one-time date the edit leaves the bill on, when it already paid it
		$settledOn = null;
		// Whether the edit leaves a bill that owed something with nothing to pay
		$ends = false;

		if ($edited->getIsActive() || $resuming || $extended) {
			$next = $bill->getNextDueDate();
			if ($scheduleChanged || $next === null || $edited->getFrequency() === 'one-time') {
				$next = $this->rescheduledDue($bill, $edited, $today);
			}
			// A one-time date the bill has already paid is settled, not owed.
			// Switching a paid Custom or monthly bill to One-Time put the
			// occurrence it had paid back on the list as due, and Mark Paid
			// then paid it a second time (#399).
			if ($edited->getFrequency() === 'one-time' && $next !== null && $this->paymentCoversDate($bill, $next)) {
				$settledOn = $next;
			}
			$ended = $settledOn !== null
				|| $next === null
				|| ($edited->getEndDate() !== null && $edited->getEndDate() !== '' && $next > $edited->getEndDate())
				|| ($edited->getRemainingPayments() !== null && $edited->getRemainingPayments() <= 0);
			$ends = $ended && $wasActive;
			if ($ended) {
				$edited->setIsActive(false);
				$edited->setNextDueDate(null);
			} elseif ($resuming || $extended || ($wasActive && $edited->getIsActive())) {
				$edited->setIsActive(true);
				$edited->setNextDueDate($next);
			}
			// Asked to resume a bill with nothing left to pay, the request's
			// "active" was written beside a cleared due date
			if ($edited->getIsActive() !== $bill->getIsActive() || array_key_exists('isActive', $updates)) {
				$updates['isActive'] = $edited->getIsActive();
			}
			if ($edited->getNextDueDate() !== $bill->getNextDueDate()) {
				$dbUpdates['next_due_date'] = $edited->getNextDueDate();
			}
		}

		foreach ($updates as $key => $value) {
			// Convert camelCase to snake_case for database column names
			$columnName = strtolower(preg_replace('/([a-z])([A-Z])/', '$1_$2', $key));
			$dbUpdates[$columnName] = $value;
		}

		// A stored mark-unpaid snapshot captures the bill's amount and
		// schedule state; restoring it after a deliberate change to any of
		// those would silently revert the edit (or restore a next-due-date
		// computed under the old schedule). A material edit therefore spends
		// the snapshot; name/notes/reminder-style edits keep it (#365 review).
		$materialKeys = ['amount', 'amountType', 'frequency', 'dueDay', 'dueMonth',
			'customRecurrencePattern', 'startDate', 'accountId', 'destinationAccountId', 'isTransfer'];
		// A switch to One-Time that settles the bill on a date its last
		// payment paid keeps that payment's snapshot: Mark Unpaid still takes
		// the payment back, now reopening the bill on its new date (#399)
		$keptSnapshot = ($settledOn !== null && $scheduleChanged) ? $this->snapshotSettling($bill, $settledOn) : null;
		if ($keptSnapshot !== null) {
			$materialKeys = array_diff($materialKeys, $scheduleKeys);
		}
		if ($bill->getPaidUndoState() !== null && $bill->getPaidUndoState() !== '') {
			foreach ($materialKeys as $key) {
				if (!array_key_exists($key, $updates)) {
					continue;
				}
				$current = $bill->{'get' . ucfirst($key)}();
				// Legacy rows hold NULL where the form sends the default
				if ($key === 'amountType') {
					$current = $current ?? 'fixed';
				} elseif ($key === 'isTransfer') {
					$current = $current ?? false;
				}
				if ($this->differs($current, $updates[$key])) {
					$dbUpdates['paid_undo_state'] = null;
					break;
				}
			}
		}
		if ($keptSnapshot !== null && !array_key_exists('paid_undo_state', $dbUpdates)) {
			// Rebased on the one-time date: restored as it was taken, it would
			// put back the old schedule's due date and start date (often
			// none), and the one-time bill would lose its date
			$keptSnapshot['previousState']['nextDueDate'] = $settledOn;
			$keptSnapshot['previousState']['startDate'] = $settledOn;
			$dbUpdates['paid_undo_state'] = json_encode($keptSnapshot);
		}

		// The pre-booked row mirrors the bill: an edit to anything it carries
		// rebuilds it, so it never keeps the old amount, account, date or
		// category for Mark Paid to record (and turning pre-booking off
		// removes it, on adds it). Decided before the write, against the
		// bill as it was.
		$rowKeys = ['name', 'description', 'amount', 'amountType', 'categoryId', 'accountId', 'destinationAccountId',
			'isTransfer', 'splitTemplate', 'tagIds', 'excludedFromForecast', 'createTransaction', 'isActive'];
		$rowChanged = array_key_exists('next_due_date', $dbUpdates);
		foreach ($rowKeys as $key) {
			$rowChanged = $rowChanged || $changed($key);
		}

		// Apply all updates directly to database
		if (!empty($dbUpdates)) {
			$this->mapper->updateFields($id, $userId, $dbUpdates);
		}

		if ($rowChanged) {
			$this->syncPlaceholder($this->find($id, $userId), $userId);
		}

		// Reload from database to ensure we return the actual saved state
		$saved = $this->find($id, $userId);
		// Nothing left to pay takes its reminder and overdue notices down, as
		// paying does: a one-time bill an edit settled stayed Overdue there
		if ($ends) {
			$this->withdrawNotifications($saved);
		}
		return $saved;
	}

	/**
	 * Replace the bill's pre-booked row with one for its current next due
	 * date, or none when the bill doesn't pre-book, isn't active, has no
	 * account or posts into an account its owner can no longer write to.
	 */
	private function syncPlaceholder(Bill $bill, string $userId): void {
		$this->transactionService->deleteScheduledBillTransactions($bill->getId());
		if (($bill->getCreateTransaction() ?? true) && $bill->getIsActive() && $bill->getAccountId() !== null
			&& $bill->getNextDueDate() !== null && $this->accountsWritable($bill)) {
			try {
				$row = $this->transactionService->createFromBill($userId, $bill, null);
				$this->applySplitTemplate($bill, $row, $userId);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to pre-book the next occurrence of bill {$bill->getId()}: {$e->getMessage()}");
			}
		}
	}

	/**
	 * Two field values differ, reading "5" and 5, true and 1, or "" and null
	 * as the same, but null and false (or 0) as different
	 */
	private function differs(mixed $a, mixed $b): bool {
		$norm = static fn ($v) => ($v === '' ? null : (is_bool($v) ? (int)$v : $v));
		[$a, $b] = [$norm($a), $norm($b)];
		if ($a === null || $b === null) {
			return $a !== $b;
		}
		return $a != $b;
	}

	/**
	 * The first occurrence a new bill owes: on or after today and never
	 * before its start date. A one-time bill is its date, past or not (#375).
	 */
	private function firstDue(Bill $bill, string $today): ?string {
		if ($bill->getFrequency() === 'one-time') {
			return $bill->getStartDate();
		}
		return $this->frequencyCalculator->occurrenceOnOrAfter(
			$bill->getFrequency(), $bill->getDueDay(), $bill->getDueMonth(),
			$today, $bill->getCustomRecurrencePattern(), $bill->getStartDate()
		);
	}

	/**
	 * The occurrence a bill owes after its schedule changes: the same month's
	 * (or week's) occurrence under the new schedule. Moving the day from the
	 * 15th to the 25th makes November's payment the 25th, rather than
	 * bringing back an occurrence already paid or skipping one still owed.
	 * A bill that owed nothing (ended, paused) starts again from today.
	 */
	private function rescheduledDue(Bill $before, Bill $after, string $today): ?string {
		if ($after->getFrequency() === 'one-time') {
			return $after->getStartDate();
		}
		$pending = $before->getNextDueDate();
		if ($pending === null || $before->getFrequency() === 'one-time') {
			return $this->firstDue($after, $today);
		}
		$schedule = fn (Bill $b): array => [
			'frequency' => $b->getFrequency(), 'dueDay' => $b->getDueDay(), 'dueMonth' => $b->getDueMonth(),
			'pattern' => $b->getCustomRecurrencePattern(), 'anchor' => $b->getStartDate() ?: null,
		];
		return $this->frequencyCalculator->reschedule($schedule($before), $pending, $schedule($after))
			?? $this->firstDue($after, $today);
	}

	/**
	 * Whether the bill, as stored, has already paid the one-time date an
	 * edit puts it on (#399): its last payment, a payment recorded for it,
	 * or the occurrence its undo snapshot says the last payment settled is
	 * close enough to the date by the rules of OneTimeSettlement. Never
	 * because the next due date has moved past the date: a Skip moves that
	 * too, with nothing paid.
	 */
	private function paymentCoversDate(Bill $bill, string $date): bool {
		$lastPaid = (string)$bill->getLastPaidDate();
		if ($lastPaid === '') {
			return false;
		}
		return $this->paysOneTimeDate($bill, $date, [$lastPaid, ...array_values($this->recordedPaymentDates($bill))]);
	}

	/**
	 * The undo snapshot of the bill's last payment, when that payment is the
	 * one that paid $date: made, or recorded, close enough to it. An older
	 * payment can pay the date while the snapshot is a later one's, and
	 * undoing that later one would reopen a date already paid.
	 */
	private function snapshotSettling(Bill $bill, string $date): ?array {
		$snapshot = $this->paymentSnapshot($bill);
		if ($snapshot === null || !is_array($snapshot['previousState'] ?? null) || UndoSnapshotSkips::setAside($bill->getPaidUndoState())) {
			return null;
		}
		$ids = is_array($snapshot['createdTransactionIds'] ?? null) ? $snapshot['createdTransactionIds'] : [];
		$ids[] = $snapshot['linkedTransactionId'] ?? null;
		$ids = array_map('intval', array_filter($ids, 'is_numeric'));
		// That payment: the day it was made, and the rows it recorded
		$payments = [(string)$bill->getLastPaidDate()];
		foreach ($this->recordedPaymentDates($bill) as $rowId => $day) {
			if (in_array($rowId, $ids, true)) {
				$payments[] = $day;
			}
		}
		return $this->paysOneTimeDate($bill, $date, $payments) ? $snapshot : null;
	}

	/**
	 * OneTimeSettlement::covers() for payments of the bill as stored: the
	 * occurrence its last payment settled, and its schedule's due window,
	 * unless it is one-time already
	 *
	 * @param string[] $payments the days the payments were made or recorded on
	 */
	private function paysOneTimeDate(Bill $bill, string $date, array $payments): bool {
		// A skip since settled a later occurrence than the snapshot's (#399)
		$snapshot = UndoSnapshotSkips::setAside($bill->getPaidUndoState()) ? null : $this->paymentSnapshot($bill);
		$settled = $snapshot['previousState']['nextDueDate'] ?? null;
		$frequency = $bill->getFrequency();
		$pending = $bill->getNextDueDate();
		$before = ($pending === null || $pending === '') ? null : OneTimeSettlement::occurrenceBefore(
			$this->frequencyCalculator, $frequency, $bill->getDueDay(), $bill->getDueMonth(),
			$bill->getCustomRecurrencePattern(), $bill->getStartDate(), $pending
		);
		return OneTimeSettlement::covers(
			$date,
			$payments,
			is_string($settled) && $settled !== '' ? $settled : null,
			$before,
			$frequency === 'one-time' ? null : $this->dueDateToleranceDays($frequency)
		);
	}

	/**
	 * The bill's recorded (not pre-booked) payments
	 *
	 * @return array<int, string> transaction id => date
	 */
	private function recordedPaymentDates(Bill $bill): array {
		$dates = [];
		foreach ($this->transactionService->findRecordedBillTransactions([$bill->getId()]) as $row) {
			$dates[$row->getId()] = $row->getDate();
		}
		return $dates;
	}

	/** Today's date as the user's calendar shows it */
	private function today(string $userId): string {
		return $this->userClock !== null ? $this->userClock->today($userId) : date('Y-m-d');
	}

	public function delete(int $id, string $userId): void {
		$bill = $this->find($id, $userId);
		// Remove scheduled transactions before deleting the bill
		$this->transactionService->deleteScheduledBillTransactions($id);
		// Its recorded payments stay, free for a bill set up in its place
		$this->transactionService->detachBillPayments($id);
		$this->mapper->delete($bill);
		$this->withdrawNotifications($bill);
	}

	/**
	 * Mark a bill as paid and advance to next due date.
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @param string|null $paidDate Date bill was paid (defaults to the bill's current due date)
	 * @param bool $recordPayment Whether to record the payment itself as a transaction.
	 *                            This decides the payment leg ONLY. Whether the ledger carries a
	 *                            pre-created row for the NEXT occurrence is the bill's own
	 *                            create_transaction setting, exactly as skipPayment() and update()
	 *                            read it. One flag used to answer both, so declining to record a
	 *                            payment (or linking one that already existed) also left the bill
	 *                            with no upcoming row - while the placeholder for the occurrence
	 *                            just paid stayed behind, still scheduled, still looking due (#376).
	 * @param int|null $existingTransactionId Link an existing transaction instead of creating a new one
	 * @param string|null $actingUserId The user paying, when it is a person (the bill may be shared with them)
	 * @param bool $secondPayment The user said this is a payment of its own, beside the one the ledger already
	 *                            holds for the occurrence ("Record another payment"), so that one isn't used
	 * @param string $paymentStatus What a recorded payment is booked as: auto-pay books 'pending' in an
	 *                              account the bank's statements come into, until the bank's row confirms it
	 * @return array Updated bill with undo data
	 */
	public function markPaid(int $id, string $userId, ?string $paidDate = null, bool $recordPayment = true, ?int $existingTransactionId = null, ?string $expectedDueDate = null, ?string $actingUserId = null, bool $secondPayment = false, string $paymentStatus = 'cleared'): array {
		$bill = $this->find($id, $userId);

		// A paid one-time bill, an ended or paused one: a second click
		// recorded another payment and overwrote the undo snapshot
		if (!$bill->getIsActive() || $bill->getNextDueDate() === null) {
			throw new \InvalidArgumentException($this->l->t('This bill has nothing left to pay'));
		}
		// The page names the occurrence it showed. A stale tab or a double
		// submit names one already settled, paid or skipped, and is refused
		// rather than paid a second time (#399).
		if ($expectedDueDate !== null && $expectedDueDate !== '' && $expectedDueDate !== $bill->getNextDueDate()) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}
		$this->requireWritableAccounts($bill);

		// Capture previous state for undo support
		$previousState = [
			'lastPaidDate' => $bill->getLastPaidDate(),
			'nextDueDate' => $bill->getNextDueDate(),
			'remainingPayments' => $bill->getRemainingPayments(),
			'isActive' => $bill->getIsActive(),
			'autoPayFailed' => $bill->getAutoPayFailed(),
			'amount' => $bill->getAmount(),
			// Paying an undated one-time bill keeps its due date here
			'startDate' => $bill->getStartDate(),
		];
		$createdTransactionIds = [];
		// The next-occurrence placeholder is tracked separately from the
		// payment legs: by the time the snapshot is used it may have
		// materialised into a real (possibly reconciled) ledger row, and the
		// revert must then leave it alone (#365 review).
		$scheduledTransactionIds = [];
		// A pre-existing transaction LINKED to record the payment (dialog
		// choice or import auto-match) is unlinked on revert, never deleted.
		$linkedTransactionId = null;
		$hadScheduledTransaction = false;
		$linkedExistingTransaction = false;
		$paymentTransactionRecorded = false;
		// A transfer's deposit this payment booked
		$bookedDepositId = null;

		// Reset auto-pay failed flag on successful manual payment
		if ($bill->getAutoPayFailed()) {
			$bill->setAutoPayFailed(false);
		}

		// A payment made by linking a transaction that already exists (the
		// Mark Paid dialog or an import match). The row must sit in the bill's
		// account, or for a bill with no account in one its owner can write
		// to: the id comes from the browser and could name anyone's row.
		$existingRow = null;
		$linkCategory = true;
		if ($existingTransactionId !== null) {
			$existingRow = $this->transactionService->findTransaction($existingTransactionId);
			$rowAccount = $existingRow?->getAccountId();
			$allowed = $existingRow !== null && ($bill->getAccountId() !== null
				? $rowAccount === $bill->getAccountId()
				: ($this->granularShareService === null
					|| $this->granularShareService->canWrite($bill->getUserId(), ShareItem::TYPE_ACCOUNT, (int)$rowAccount)));
			// ...and in one the user paying can write to, as the Mark Paid
			// dialog lists them: linking gives the row a bill, a category and
			// tags, and a share of the bill alone let them do that to a row of
			// an account hidden from them or shared with them read-only
			if ($allowed && $actingUserId !== null && $this->granularShareService !== null
				&& !$this->granularShareService->canWrite($actingUserId, ShareItem::TYPE_ACCOUNT, (int)$rowAccount)) {
				$allowed = false;
			}
			if (!$allowed) {
				throw new \InvalidArgumentException($this->l->t('That transaction can\'t pay this bill'));
			}
			// A bill with no account pays from other people's accounts too:
			// the row takes its category only when the row's ledger can use it
			$linkCategory = $this->categoryUsableIn($bill->getCategoryId(), (int)$rowAccount);
		}

		// Paid with nothing booked or linked while the ledger already holds
		// the occurrence's payment (the Mark Paid dialog's "Use that
		// payment", #399): that row is the payment, and the snapshot says
		// so. Looked for before the bill takes the payment's date: dated on
		// it, the row of a recurring bill read as the last payment's. Not
		// when the user said this payment is another one: choosing "Record
		// another payment" and then recording nothing used the payment just
		// declined and dated the bill today.
		$usedPayment = (!$secondPayment && $existingRow === null && !($recordPayment && $bill->getAccountId() !== null))
			? $this->recordedPaymentFor($bill, $actingUserId)
			: null;

		// The payment's date: a linked row's own, else today so the payment
		// appears in the account balance at once, regardless of when the bill
		// was due. The user's today, not the server's: a payment marked in the
		// evening west of UTC was filed under tomorrow. Dated the day of the
		// click, a linked row read as a different payment, and the card
		// listed it as unrecorded.
		$paidDate = $paidDate ?? ($existingRow?->getDate() ?: $this->today($userId));
		$bill->setLastPaidDate($paidDate);

		// Dynamic-amount bills resolve their amount now: what the card calls
		// for at this payment. Persisting it into the bill keeps lists,
		// summaries and the next placeholder showing a real number, and the
		// next placeholder inherits it as the estimate (#347).
		$statementAmount = null;
		if ($bill->getIsTransfer() ?? false) {
			$statementAmount = $this->resolveDynamicAmount(
				$bill->getAmountType() ?? 'fixed',
				$bill->getDestinationAccountId(),
				$bill->getNextDueDate(),
				$paidDate
			);
			if ($statementAmount !== null) {
				$bill->setAmount($statementAmount);
			}
		}

		// A transfer's arrival is priced before anything changes: with no
		// rate between its two currencies it can't be booked, and the
		// withdrawal linked first left the bill half paid
		$arrivalAmount = null;
		if ($existingRow !== null && ($bill->getIsTransfer() ?? false) && $bill->getDestinationAccountId() !== null
			&& $existingRow->getLinkedTransactionId() === null) {
			$arrivalAmount = $this->transactionService->transferArrivalAmount($existingRow, $bill);
		}

		// The occurrence is claimed before anything is booked (#399). Two
		// requests for it at once (a double click, two tabs, auto-pay and a
		// click) both passed the checks above and both booked a payment;
		// only one claim can move the bill on, and the other books nothing.
		$settled = $this->scheduleAfterPayment($bill);
		$claimed = [
			'next_due_date' => $settled['nextDueDate'],
			'is_active' => $settled['isActive'],
			'remaining_payments' => $settled['remainingPayments'],
			'last_paid_date' => $paidDate,
		];
		$before = [
			'next_due_date' => $previousState['nextDueDate'],
			'is_active' => true,
			'remaining_payments' => $previousState['remainingPayments'],
			'last_paid_date' => $previousState['lastPaidDate'],
		];
		// The rest the payment changes on the bill goes with it
		if ($settled['startDate'] !== $previousState['startDate']) {
			$claimed['start_date'] = $settled['startDate'];
			$before['start_date'] = $previousState['startDate'];
		}
		if ($previousState['autoPayFailed']) {
			$claimed['auto_pay_failed'] = false;
			$before['auto_pay_failed'] = true;
		}
		if ($statementAmount !== null) {
			$claimed['amount'] = $statementAmount;
			$before['amount'] = $previousState['amount'];
		}
		if (!$this->mapper->claimOccurrence($id, $userId, (string)$previousState['nextDueDate'], $claimed)) {
			// Paid or skipped by the request that got there first
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}

		try {
			// Handle transaction: either link existing or create new
			if ($existingRow !== null) {
				// Link first, and only then drop the pre-booked row: a failed
				// link used to be logged and ignored, with the row already gone
				// and the bill moved on. The link runs as the account's owner, so
				// a row in an account shared with the bill's owner can be linked,
				// and gives the row the bill's category, tags and splits.
				try {
					$linked = $this->transactionService->linkBillAsAccountOwner($existingRow->getId(), $bill, $linkCategory);
				} catch (\InvalidArgumentException $e) {
					throw new \InvalidArgumentException($this->l->t('That transaction already pays another bill'));
				}
				if (!$linked->getIsSplit()) {
					$this->applySplitTemplate($bill, $linked, $userId);
				}
				$this->transactionService->deleteScheduledBillTransactions($bill->getId());
				// A transfer's withdrawal needs its arrival: the bank's own credit
				// in the destination, or a deposit booked for it (which a revert
				// removes). Linking used to leave the destination uncredited.
				if ($bill->getIsTransfer() ?? false) {
					$deposit = $this->transactionService->completeTransferPayment($linked, $bill, $arrivalAmount);
					if ($deposit !== null) {
						$createdTransactionIds[] = $deposit;
						// The destination's own credit may be in already (below)
						$bookedDepositId = $deposit;
					}
				}
				$linkedExistingTransaction = true;
				$linkedTransactionId = $existingRow->getId();
			} elseif ($recordPayment && $bill->getAccountId() !== null) {
				try {
					// Clear pre-existing scheduled transaction(s), or create new cleared one
					$transaction = $this->transactionService->clearScheduledBillTransaction($userId, $bill->getId(), $paidDate, $statementAmount, (bool)($bill->getIsTransfer() ?? false), $bill, $paymentStatus);
					if ($transaction) {
						$hadScheduledTransaction = true;
					} else {
						$transaction = $this->transactionService->createFromBill($userId, $bill, $paidDate, $paymentStatus);
					}
					$createdTransactionIds[] = $transaction->getId();
					$paymentTransactionRecorded = true;
					// For transfers, also track the linked deposit transaction
					if ($transaction->getLinkedTransactionId()) {
						$createdTransactionIds[] = $transaction->getLinkedTransactionId();
						if ($bill->getIsTransfer() ?? false) {
							$bookedDepositId = $transaction->getLinkedTransactionId();
						}
					}

					// Apply split template if defined
					$this->applySplitTemplate($bill, $transaction, $userId);
				} catch (\Exception $e) {
					$this->logger->warning("Failed to create transaction for bill {$id}: {$e->getMessage()}");
				}
			} else {
				// Nothing recorded this occurrence, so the placeholder standing in
				// for it has to go: the payment happened, and a scheduled row for
				// a paid occurrence goes on showing the bill as still due. The
				// other two branches already clear it, one by clearing it into the
				// payment and one by deleting it outright (#376).
				$this->transactionService->deleteScheduledBillTransactions($bill->getId());
			}
		} catch (\Throwable $e) {
			// The payment didn't go through: the occurrence is due again
			$this->releaseOccurrence($id, $userId, $claimed, $before);
			throw $e;
		}

		// The claim wrote the bill's new state. The entity takes it without
		// counting it as changed, so the snapshot written below can't put an
		// older state back over a claim of the next occurrence made since.
		$bill->setStartDate($settled['startDate']);
		$bill->setIsActive($settled['isActive']);
		$bill->setNextDueDate($settled['nextDueDate']);
		$bill->setRemainingPayments($settled['remainingPayments']);
		$bill->resetUpdatedFields();
		$this->withdrawNotifications($bill);

		// Auto-create transaction for next occurrence if bill has account
		// Skip for deactivated bills (one-time, end date reached, remaining payments exhausted)
		// and bills that opted out of pre-created transactions (null = legacy rows, treated as opted in)
		if (($bill->getCreateTransaction() ?? true) && $bill->getIsActive() && $bill->getAccountId() !== null) {
			try {
				$nextTransaction = $this->transactionService->createFromBill($userId, $bill, null);
				$scheduledTransactionIds[] = $nextTransaction->getId();
				// For transfers, also track the linked deposit transaction
				if ($nextTransaction->getLinkedTransactionId()) {
					$scheduledTransactionIds[] = $nextTransaction->getLinkedTransactionId();
				}
				$this->applySplitTemplate($bill, $nextTransaction, $userId);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to create next transaction for bill {$id}: {$e->getMessage()}");
			}
		}

		// Persist the undo payload so "mark as unpaid" survives page reloads
		// and covers auto-pay / import-match payments too (#365). Overwrites
		// any previous snapshot: only the latest payment is revertible.
		// The payment itself is already committed — a DB error here may only
		// cost the durable undo, never fail the payment.
		$bill->setPaidUndoState(json_encode([
			'previousState' => $previousState,
			'createdTransactionIds' => $createdTransactionIds,
			'scheduledTransactionIds' => $scheduledTransactionIds,
			'linkedTransactionId' => $linkedTransactionId,
			// A row the ledger already held that this payment stands for. It
			// tells the unrecorded-payments card the payment is recorded, and
			// Mark Unpaid leaves it as it was, neither deleted nor unlinked.
			'usedTransactionId' => $usedPayment?->getId(),
			'hadScheduledTransaction' => $hadScheduledTransaction,
			'paidDate' => $paidDate,
		]));
		try {
			$bill = $this->mapper->update($bill);
		} catch (\Exception $e) {
			// A snapshot that failed to persist must not be advertised as a
			// working Mark Unpaid; the toast-based undo still has the ids below.
			$bill->setPaidUndoState(null);
			$this->logger->warning("Failed to persist the undo snapshot for bill {$id}: {$e->getMessage()}");
		}

		// The destination's statement may be in already: its own credit then
		// takes the place of the deposit just booked, as it does when it
		// comes in afterwards, rather than the money arriving twice. The
		// same for a payment that booked the deposit and one that linked the
		// bank's withdrawal.
		if ($bookedDepositId !== null) {
			try {
				if ($this->adoptArrival($bill, $bookedDepositId) !== null) {
					$bill = $this->find($id, $userId);
				}
			} catch (\Exception $e) {
				$this->logger->warning("Failed to match bill {$id}'s deposit to the destination's own credit: {$e->getMessage()}");
			}
		}

		return [
			'bill' => $bill,
			'previousState' => $previousState,
			// The toast-based undo path deletes everything it is given right
			// away, so it keeps receiving payment legs and placeholder alike.
			'createdTransactionIds' => array_merge($createdTransactionIds, $scheduledTransactionIds),
			'hadScheduledTransaction' => $hadScheduledTransaction,
			'linkedExistingTransaction' => $linkedExistingTransaction,
			// False = the bill was marked paid but NO money movement was
			// recorded (no account on the bill, creation failed, or the user
			// neither created nor linked a transaction, and none was there
			// already). The UI must surface this — silently recording nothing
			// made app balances drift from real bank balances (#89, #274).
			'paymentTransactionRecorded' => $paymentTransactionRecorded || $linkedExistingTransaction || $usedPayment !== null,
			// Non-null only for statement bills: the amount resolved for
			// this payment (#347)
			'statementAmount' => $statementAmount,
		];
	}

	/**
	 * The bill's schedule once its pending occurrence is paid: the next
	 * occurrence, or none when the payment uses the bill up (one-time, its
	 * last payment, past its end date). Worked out before anything is
	 * booked, so the occurrence can be claimed first.
	 *
	 * @return array{nextDueDate: ?string, isActive: bool, remainingPayments: ?int, startDate: ?string}
	 */
	private function scheduleAfterPayment(Bill $bill): array {
		$startDate = $bill->getStartDate();
		$remaining = $bill->getRemainingPayments();

		if ($bill->getFrequency() === 'one-time') {
			// The date it was due is all a paid invoice has left to show, and
			// clearing next_due_date threw it away: a bill created before the
			// date field existed then read "No due date" in the list and
			// opened with an empty Due Date (#333). It is kept as the start
			// date, which is where a one-time bill's date lives (#375).
			if (($startDate === null || $startDate === '') && $bill->getNextDueDate()) {
				$startDate = $bill->getNextDueDate();
			}
			return ['nextDueDate' => null, 'isActive' => false, 'remainingPayments' => $remaining, 'startDate' => $startDate];
		}

		$nextDue = $this->frequencyCalculator->calculateNextDueDate(
			$bill->getFrequency(),
			$bill->getDueDay(),
			$bill->getDueMonth(),
			$bill->getNextDueDate(),
			$bill->getCustomRecurrencePattern(),
			true, // Always force advance — the bill was just paid
			// The start date supplies the day and month the form left
			// out, as at creation and in the calendar: without it a
			// yearly bill due 14 March moved to 1 January
			$startDate
		);
		$active = true;

		// Decrement remaining payments if set
		if ($remaining !== null) {
			$remaining--;
			if ($remaining <= 0) {
				$active = false;
				$nextDue = null;
			}
		}

		// Deactivate if next due date exceeds end date
		$endDate = $bill->getEndDate();
		if ($endDate !== null && $nextDue !== null && $nextDue > $endDate) {
			$active = false;
			$nextDue = null;
		}

		return ['nextDueDate' => $nextDue, 'isActive' => $active, 'remainingPayments' => $remaining, 'startDate' => $startDate];
	}

	/**
	 * Hand back an occurrence whose payment or skip didn't go through: the
	 * bill as it was before the claim. A claim that left the bill due on a
	 * date is released the way it was taken, only while the bill still
	 * holds it, so a payment of the next occurrence made meanwhile is never
	 * undone. One that ended the bill left nothing for anyone to claim since.
	 *
	 * @param array<string, mixed> $claimed what claimOccurrence() wrote
	 * @param array<string, mixed> $before the same columns as they were
	 */
	private function releaseOccurrence(int $id, string $userId, array $claimed, array $before): void {
		try {
			if ($claimed['is_active'] && $claimed['next_due_date'] !== null) {
				$released = $this->mapper->claimOccurrence($id, $userId, (string)$claimed['next_due_date'], $before);
			} else {
				$this->mapper->updateFields($id, $userId, $before);
				$released = true;
			}
			if (!$released) {
				$this->logger->warning("Bill {$id} moved on before the occurrence of a failed payment could be handed back");
			}
		} catch (\Throwable $e) {
			$this->logger->warning("Failed to hand back the occurrence of bill {$id}: {$e->getMessage()}");
		}
	}

	/**
	 * Undo a mark-paid action, restoring the bill to its previous state
	 * and deleting any transactions that were created.
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @param array $previousState Previous bill field values to restore
	 * @param int[] $createdTransactionIds Transaction IDs created by markPaid to delete
	 * @param bool $hadScheduledTransaction Whether a scheduled transaction existed before markPaid
	 * @param int[] $scheduledTransactionIds Next-occurrence placeholder IDs — deleted only while still 'scheduled'
	 * @param int|null $linkedTransactionId Pre-existing transaction linked by markPaid — unlinked, never deleted
	 * @return Bill Restored bill
	 */
	public function undoPaid(int $id, string $userId, array $previousState, array $createdTransactionIds, bool $hadScheduledTransaction = false, array $scheduledTransactionIds = [], ?int $linkedTransactionId = null): Bill {
		$bill = $this->find($id, $userId);
		$this->requireWritableAccounts($bill);

		// Delete the transactions markPaid recorded. They were created under
		// the ACCOUNT owner (#334) — for a bill on a shared account that is
		// not the acting user, and deleting under the acting user missed
		// every row: the revert left the payment in the ledger while the
		// bill claimed unpaid.
		foreach ($createdTransactionIds as $transactionId) {
			try {
				$this->transactionService->deleteAsAccountOwner((int)$transactionId, false, $id);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to delete transaction {$transactionId} during undo-paid for bill {$id}: {$e->getMessage()}");
			}
		}

		// The next-occurrence placeholder may have materialised into a real
		// (possibly reconciled) ledger row since the payment — remove it only
		// while it is still a scheduled placeholder (#365 review).
		foreach ($scheduledTransactionIds as $transactionId) {
			try {
				$this->transactionService->deleteAsAccountOwner((int)$transactionId, true, $id);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to delete scheduled transaction {$transactionId} during undo-paid for bill {$id}: {$e->getMessage()}");
			}
		}

		// A linked pre-existing transaction was never created by markPaid:
		// it predates the payment and survives the revert — only the bill
		// linkage is undone.
		if ($linkedTransactionId !== null) {
			try {
				$this->transactionService->unlinkBillAsAccountOwner($linkedTransactionId, $id);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to unlink transaction {$linkedTransactionId} during undo-paid for bill {$id}: {$e->getMessage()}");
			}
		}

		// Restore previous bill state
		$bill->setLastPaidDate($previousState['lastPaidDate'] ?? null);
		$bill->setNextDueDate($previousState['nextDueDate'] ?? null);
		$bill->setIsActive($previousState['isActive'] ?? true);
		// Left behind, a date the server once made up for an undated bill
		// came back as if it had been entered (#399 review)
		if (array_key_exists('startDate', $previousState)) {
			$bill->setStartDate($previousState['startDate']);
		}
		if (array_key_exists('remainingPayments', $previousState)) {
			$bill->setRemainingPayments($previousState['remainingPayments']);
		}
		if (array_key_exists('autoPayFailed', $previousState)) {
			$bill->setAutoPayFailed($previousState['autoPayFailed'] ?? false);
		}
		// Statement bills overwrite the amount on markPaid — restore it.
		// Older clients round-trip undo data without this key.
		if (array_key_exists('amount', $previousState) && $previousState['amount'] !== null) {
			$bill->setAmount((float)$previousState['amount']);
		}

		// The payment was reverted — its persisted undo snapshot is spent (#365)
		$bill->setPaidUndoState(null);

		$bill = $this->mapper->update($bill);

		// The restored occurrence gets its pre-booked row back whenever the
		// bill pre-books: after a payment that linked a bank row or recorded
		// nothing the row was never put back, and one was put back on a bill
		// that had since stopped pre-booking
		$this->syncPlaceholder($bill, $userId);
		$bill = $this->find($id, $userId);

		return $bill;
	}

	/**
	 * Durable "mark as unpaid": revert the last markPaid from the snapshot
	 * persisted on the bill, so the revert works long after the undo toast is
	 * gone — across reloads, and for auto-paid or import-matched bills that
	 * never showed a toast at all (#365).
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @param bool $confirmReconciled The user has been told the payment was
	 *                                reconciled and wants it reverted anyway
	 * @return Bill Restored bill
	 * @throws \InvalidArgumentException when no payment snapshot is stored
	 * @throws ReconciledPaymentException when the revert would delete a
	 *                                    reconciled row and isn't confirmed
	 */
	public function markUnpaid(int $id, string $userId, bool $confirmReconciled = false): Bill {
		$bill = $this->find($id, $userId);

		$raw = $bill->getPaidUndoState();
		$decoded = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (!is_array($decoded) || !is_array($decoded['previousState'] ?? null)) {
			throw new \InvalidArgumentException($this->l->t('This bill has no recorded payment to undo'));
		}
		// Set aside by a skip, it would bring back a date from before the
		// skip (#399). The payment is there, so the refusal says what is in
		// the way rather than that there is none.
		if (UndoSnapshotSkips::setAside($raw)) {
			throw new \InvalidArgumentException($this->l->t('Undo the skip first: a later date has been skipped since this payment.'));
		}

		// A corrupt blob must fail exactly like a missing snapshot — the
		// controller's catches do not cover a TypeError from array_map (#365
		// review). Older snapshots carry the placeholder inside
		// createdTransactionIds and no linked id; both stay valid.
		$createdIds = $decoded['createdTransactionIds'] ?? [];
		$scheduledIds = $decoded['scheduledTransactionIds'] ?? [];
		$linkedId = $decoded['linkedTransactionId'] ?? null;
		$allNumeric = static fn (array $ids): bool => array_filter($ids, static fn ($v) => !is_numeric($v)) === [];
		if (!is_array($createdIds) || !is_array($scheduledIds)
			|| !$allNumeric($createdIds) || !$allNumeric($scheduledIds)
			|| ($linkedId !== null && !is_numeric($linkedId))) {
			throw new \InvalidArgumentException($this->l->t('This bill has no recorded payment to undo'));
		}

		// Reverting deletes the payment, and one reconciled against a bank
		// statement used to go with no warning: the account then stopped
		// matching the statement. The user is asked first, as the
		// Transactions page asks before deleting a reconciled row.
		if (!$confirmReconciled
			&& $this->transactionService->countReconciledBillRows(array_map('intval', $createdIds), $id) > 0) {
			throw new ReconciledPaymentException($this->l->t('This payment has been reconciled against a bank statement. Marking the bill unpaid deletes it, so the account will no longer match that statement.'));
		}

		// undoPaid deletes the created transactions tolerantly, restores the
		// snapshot fields (including a statement amount that cannot be
		// re-derived, #347) and clears the spent snapshot.
		return $this->undoPaid(
			$id,
			$userId,
			$decoded['previousState'],
			array_map('intval', $createdIds),
			(bool)($decoded['hadScheduledTransaction'] ?? false),
			array_map('intval', $scheduledIds),
			$linkedId !== null ? (int)$linkedId : null
		);
	}

	/**
	 * Skip a bill payment, advancing to the next due date without creating a transaction.
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @param string|null $expectedDueDate The occurrence the page showed. A
	 *                                     stale tab or a second click names one already settled and is refused,
	 *                                     rather than skipping the next one too (#399).
	 * @return Bill Updated bill
	 */
	public function skipPayment(int $id, string $userId, ?string $expectedDueDate = null): array {
		$bill = $this->find($id, $userId);
		$this->requireWritableAccounts($bill);

		if ($bill->getFrequency() === 'one-time') {
			throw new \InvalidArgumentException($this->l->t('Cannot skip a one-time bill'));
		}

		if (!$bill->getIsActive()) {
			throw new \InvalidArgumentException($this->l->t('Cannot skip an inactive bill'));
		}

		$previousNextDueDate = $bill->getNextDueDate();
		if ($previousNextDueDate === null) {
			throw new \InvalidArgumentException($this->l->t('This bill has nothing left to pay'));
		}
		// Not "already recorded": the date may have been skipped, with nothing paid (#399)
		if ($expectedDueDate !== null && $expectedDueDate !== '' && $expectedDueDate !== $previousNextDueDate) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}

		$nextDue = $this->frequencyCalculator->calculateNextDueDate(
			$bill->getFrequency(),
			$bill->getDueDay(),
			$bill->getDueMonth(),
			$previousNextDueDate,
			$bill->getCustomRecurrencePattern(),
			true, // forceAdvance: always advance one cycle, even if not yet overdue
			$bill->getStartDate() // the same anchor creation and the calendar use
		);
		$isActive = true;

		// Deactivate if next due date exceeds end date
		$endDate = $bill->getEndDate();
		if ($endDate !== null && $nextDue !== null && $nextDue > $endDate) {
			$isActive = false;
			$nextDue = null;
		}

		// Claimed like a payment (#399): two skips of one occurrence both went
		// through. The skip moves next_due_date, so a mark-unpaid snapshot
		// restored after it would bring back a pre-skip date (#365 review):
		// the same write sets it aside until the skip is undone, so Undo
		// brings Mark Unpaid back (#399). A skip that ends the bill spends it.
		$snapshot = $isActive ? UndoSnapshotSkips::skip($bill->getPaidUndoState(), $previousNextDueDate) : null;
		$claimed = ['next_due_date' => $nextDue, 'is_active' => $isActive, 'paid_undo_state' => $snapshot];
		if (!$this->mapper->claimOccurrence($id, $userId, $previousNextDueDate, $claimed)) {
			throw new \InvalidArgumentException($this->l->t('This date was already paid or skipped. Reload the page to see the next one.'));
		}

		// Only now the skipped occurrence's pre-booked row goes: dropped
		// before the claim, a skip that lost it took the row another request
		// had just booked for the next occurrence
		try {
			$this->transactionService->deleteScheduledBillTransactions($id);
		} catch (\Throwable $e) {
			$this->releaseOccurrence($id, $userId, $claimed, [
				'next_due_date' => $previousNextDueDate,
				'is_active' => true,
				'paid_undo_state' => $bill->getPaidUndoState(),
			]);
			throw $e;
		}

		// The claim wrote all of it (see markPaid())
		$bill->setNextDueDate($nextDue);
		$bill->setIsActive($isActive);
		$bill->setPaidUndoState($snapshot);
		$bill->resetUpdatedFields();
		$this->withdrawNotifications($bill);

		// Create scheduled transaction for the new next occurrence,
		// unless the bill opted out of pre-created transactions
		if (($bill->getCreateTransaction() ?? true) && $bill->getIsActive() && $bill->getAccountId() !== null) {
			try {
				$nextTransaction = $this->transactionService->createFromBill($userId, $bill, null);
				$this->applySplitTemplate($bill, $nextTransaction, $userId);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to create next transaction after skipping bill {$id}: {$e->getMessage()}");
			}
		}

		return [
			'bill' => $bill,
			'previousNextDueDate' => $previousNextDueDate,
		];
	}

	/**
	 * Undo a skipped bill payment, reverting to the previous due date.
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @param string $previousNextDueDate The due date to restore
	 * @return Bill Updated bill
	 * @throws \InvalidArgumentException when the bill wasn't due on that date before the one now due
	 */
	public function undoSkip(int $id, string $userId, string $previousNextDueDate): Bill {
		$bill = $this->find($id, $userId);
		$this->requireWritableAccounts($bill);

		// Only a skipped occurrence goes back (#399): a date the bill's
		// schedule falls on, no later than the one now due. Any date was
		// stored, and any inactive bill switched back on, a paused one or one
		// whose payments were used up.
		if ($bill->getFrequency() === 'one-time') {
			throw new \InvalidArgumentException($this->l->t('Cannot skip a one-time bill'));
		}
		$ended = !$bill->getIsActive() && $bill->getNextDueDate() === null;
		if ($ended && $bill->getRemainingPayments() !== null && $bill->getRemainingPayments() <= 0) {
			throw new \InvalidArgumentException($this->l->t('This bill has nothing left to pay'));
		}
		if ($bill->getNextDueDate() !== null && $previousNextDueDate > $bill->getNextDueDate()) {
			throw new \InvalidArgumentException($this->l->t('That date is after the bill\'s next due date'));
		}
		$endDate = $bill->getEndDate();
		if ((!$this->fallsOnSchedule($bill, $previousNextDueDate) && !$this->skippedFromStoredDate($bill, $previousNextDueDate))
			|| ($endDate !== null && $endDate !== '' && $previousNextDueDate > $endDate)) {
			throw new \InvalidArgumentException($this->l->t('That date isn\'t one of this bill\'s due dates'));
		}

		// Delete scheduled transaction for the advanced (wrong) date
		$this->transactionService->deleteScheduledBillTransactions($id);

		// Restore the previous due date, and switch back on a bill the skip ended
		$bill->setNextDueDate($previousNextDueDate);
		if ($ended) {
			$bill->setIsActive(true);
		}
		// The payment before the skip can be marked unpaid again (#399)
		$snapshot = UndoSnapshotSkips::unskip($bill->getPaidUndoState(), $previousNextDueDate);
		if ($snapshot !== $bill->getPaidUndoState()) {
			$bill->setPaidUndoState($snapshot);
		}

		$bill = $this->mapper->update($bill);

		// Recreate scheduled transaction for the restored date, unless the
		// bill opted out of pre-created transactions - skipPayment() honours
		// that, and undoing it must not put back what it never had (#396)
		if (($bill->getCreateTransaction() ?? true) && $bill->getIsActive() && $bill->getAccountId() !== null) {
			try {
				$nextTransaction = $this->transactionService->createFromBill($userId, $bill, null);
				$this->applySplitTemplate($bill, $nextTransaction, $userId);
			} catch (\Exception $e) {
				$this->logger->warning("Failed to recreate transaction after undoing skip for bill {$id}: {$e->getMessage()}");
			}
		}

		return $bill;
	}

	/**
	 * Whether the bill's schedule falls on $date. A weekly or fortnightly
	 * bill with no start date counts its weeks from the date now due, as
	 * paying and skipping it do (FrequencyCalculator::calculateNextDueDate()).
	 */
	private function fallsOnSchedule(Bill $bill, string $date): bool {
		$frequency = (string)$bill->getFrequency();
		$anchor = $bill->getStartDate() ?: null;
		$pending = $bill->getNextDueDate();
		if ($anchor === null && $pending !== null && in_array($frequency, ['weekly', 'biweekly'], true)) {
			return in_array($pending, $this->frequencyCalculator->occurrencesBetween($frequency, $bill->getDueDay(), null, $date, $pending, null, $date), true);
		}
		return $this->frequencyCalculator->occurrenceOnOrAfter(
			$frequency, $bill->getDueDay(), $bill->getDueMonth(), $date, $bill->getCustomRecurrencePattern(), $anchor
		) === $date;
	}

	/**
	 * Whether the bill was due on $date before a skip moved it on, though
	 * its schedule doesn't fall there. The toast's Undo was refused for two
	 * kinds of date (#399). One 2.x stored: a schedule with no day fell on
	 * the 1st, one with no month in January, and a semi-monthly second date
	 * stopped at the 28th (FrequencyCalculator::storedOccurrence()). And the
	 * last date of an ended weekly bill with no start date, which counted
	 * its weeks from that date, so only its weekday is left to go by. Either
	 * has to be the skip's exact inverse: skipped again, it lands where the
	 * bill is now, so no other date off the schedule gets in.
	 */
	private function skippedFromStoredDate(Bill $bill, string $date): bool {
		$frequency = (string)$bill->getFrequency();
		$calculator = $this->frequencyCalculator;
		if (in_array($frequency, ['weekly', 'biweekly'], true)) {
			$stored = !$bill->getStartDate() && $bill->getNextDueDate() === null
				&& $calculator->occurrenceOnOrAfter('weekly', $bill->getDueDay(), null, $date) === $date;
		} else {
			// The schedule with no start date to take a day or month from
			$following = $calculator->occurrenceOnOrAfter($frequency, $bill->getDueDay(), $bill->getDueMonth(), $date, $bill->getCustomRecurrencePattern());
			$stored = $following === $date
				|| ($frequency === 'semi-monthly' && substr($date, 8, 2) === '28'
					&& $following !== null && substr($following, 0, 7) === substr($date, 0, 7));
		}
		if (!$stored) {
			return false;
		}

		// Where skipPayment() takes the bill from $date
		$next = $calculator->calculateNextDueDate(
			$frequency, $bill->getDueDay(), $bill->getDueMonth(), $date, $bill->getCustomRecurrencePattern(), true, $bill->getStartDate()
		);
		$endDate = $bill->getEndDate();
		if ($endDate !== null && $next > $endDate) {
			return $bill->getNextDueDate() === null;
		}
		return $next === $bill->getNextDueDate();
	}

	/**
	 * Get monthly summary of bills.
	 *
	 * @param Bill[] $sharedBills bills other people shared with $userId. The
	 *                            Bills page lists them, so its cards count the
	 *                            active ones too. Each is priced from its
	 *                            owner's account (or the owner's base
	 *                            currency) and converted to $userId's.
	 * @param bool|null $isTransfer which page the cards are for: false for
	 *                              the Bills page (the default), true for the
	 *                              Transfers page, null for both. Each page
	 *                              lists one kind only, and the Bills cards
	 *                              counted every transfer as well.
	 */
	public function getMonthlySummary(string $userId, array $sharedBills = [], ?bool $isTransfer = false): array {
		$bills = array_values(array_filter(
			array_merge(
				$this->findActive($userId),
				array_filter($sharedBills, static fn (Bill $bill) => (bool)$bill->getIsActive())
			),
			static fn (Bill $bill) => $isTransfer === null || (bool)$bill->getIsTransfer() === $isTransfer
		));
		$baseCurrency = $this->currencyConversion->getBaseCurrency($userId);
		$currencyMaps = [$userId => $this->buildCurrencyMap($userId)];
		$ownerBases = [$userId => $baseCurrency];

		$total = 0.0;
		$dueThisMonth = 0;
		$overdue = 0;
		$paidThisMonth = 0;
		$byCategory = [];
		$byFrequency = [
			'daily' => 0.0,
			'weekly' => 0.0,
			'biweekly' => 0.0,
			'semi-monthly' => 0.0,
			'monthly' => 0.0,
			'quarterly' => 0.0,
			'semi-annually' => 0.0,
			'yearly' => 0.0,
			'one-time' => 0.0,
			'custom' => 0.0,
		];

		// The user's month, not the server's
		$today = $this->today($userId);
		$startOfMonth = substr($today, 0, 8) . '01';
		$endOfMonth = (new \DateTimeImmutable($startOfMonth))->format('Y-m-t');

		foreach ($bills as $bill) {
			// A one-time bill is not a monthly commitment: a twelfth of an
			// unpaid invoice sat in Monthly Total until it was paid, where
			// recurring income and budgets count one-off items as nothing.
			// It still counts as due, overdue or paid below.
			$monthlyAmount = $bill->getFrequency() === 'one-time'
				? 0.0
				: $this->frequencyCalculator->getMonthlyEquivalent($bill);

			// Convert to base currency if the bill's account uses a different
			// currency. A shared bill's account is its owner's, or one shared
			// with its owner.
			$owner = (string)($bill->getUserId() ?? $userId);
			$currencyMaps[$owner] ??= $this->buildCurrencyMap($owner);
			$currencyMaps[$owner] = $this->withAccountsOf($currencyMaps[$owner], [$bill->getAccountId()]);
			$ownerBases[$owner] ??= $this->currencyConversion->getBaseCurrency($owner);
			$billCurrency = ($bill->getAccountId() !== null && isset($currencyMaps[$owner][$bill->getAccountId()]))
				? $currencyMaps[$owner][$bill->getAccountId()]
				: $ownerBases[$owner];
			$convertedMonthly = $this->convertToBase($monthlyAmount, $billCurrency, $baseCurrency, $userId);
			$convertedAmount = $this->convertToBase($bill->getAmount(), $billCurrency, $baseCurrency, $userId);

			$total += $convertedMonthly;

			$freq = $bill->getFrequency();
			if (isset($byFrequency[$freq])) {
				$byFrequency[$freq] += $convertedAmount;
			}

			$catId = $bill->getCategoryId() ?? 0;
			if (!isset($byCategory[$catId])) {
				$byCategory[$catId] = 0.0;
			}
			$byCategory[$catId] += $convertedMonthly;

			// Check if due this month
			$nextDue = $bill->getNextDueDate();
			if ($nextDue && $nextDue >= $startOfMonth && $nextDue <= $endOfMonth) {
				$dueThisMonth++;
			}

			// Overdue: the next due date is the first occurrence not yet paid,
			// so a date gone by is owed. A payment this month for an earlier
			// occurrence used to hide a later one still owed.
			if ($nextDue && $nextDue < $today) {
				$overdue++;
			}
		}

		// Paid this month, over every bill: paying a one-time bill switches
		// it off, which took it out of the count the moment it was paid
		$allBills = array_merge(
			$this->mapper->findByType($userId, $isTransfer, null),
			array_filter($sharedBills, static fn (Bill $bill) => $isTransfer === null || (bool)$bill->getIsTransfer() === $isTransfer)
		);
		foreach ($allBills as $bill) {
			if ($this->checkIfPaidInPeriod($bill, $startOfMonth, $endOfMonth)) {
				$paidThisMonth++;
			}
		}

		return [
			'totalMonthly' => $total,
			'monthlyTotal' => $total, // Alias for frontend compatibility
			'totalYearly' => $total * 12,
			'billCount' => count($bills),
			'dueThisMonth' => $dueThisMonth,
			'overdue' => $overdue,
			'paidThisMonth' => $paidThisMonth,
			'byCategory' => $byCategory,
			'byFrequency' => $byFrequency,
			'baseCurrency' => $baseCurrency,
		];
	}

	/**
	 * Apply a bill's split template to a newly created transaction.
	 */
	private function applySplitTemplate(Bill $bill, $transaction, string $userId): void {
		$splits = $bill->getSplitTemplateArray();
		if (empty($splits) || $transaction === null) {
			return;
		}

		try {
			$splitData = array_map(function ($split) {
				return [
					'categoryId' => isset($split['categoryId']) ? (int)$split['categoryId'] : null,
					'amount' => (float)$split['amount'],
					'description' => $split['description'] ?? null,
				];
			}, $splits);

			// Splits are scoped to the transaction's account owner, which may
			// differ from the acting user when the bill points at a shared
			// account (#334).
			$ownerUserId = $this->accountMapper->findById($transaction->getAccountId())->getUserId();
			$this->splitService->splitTransaction($transaction->getId(), $ownerUserId, $splitData);
		} catch (\Exception $e) {
			$this->logger->warning("Failed to apply split template to transaction {$transaction->getId()}: {$e->getMessage()}");
		}
	}

	/**
	 * Whether a row in this account may be filed under the category: the
	 * account owner's ledger has to be able to use it, as for any row they
	 * keep. The split template is held to the same rule by the split itself.
	 */
	private function categoryUsableIn(?int $categoryId, int $accountId): bool {
		if ($categoryId === null || $this->granularShareService === null) {
			return true;
		}
		try {
			$this->granularShareService->requireUsableCategory($this->accountMapper->findById($accountId)->getUserId(), $categoryId);
			return true;
		} catch (\Exception $e) {
			return false;
		}
	}

	/**
	 * Convert an amount to base currency if needed. Returns unchanged if already base.
	 */
	private function convertToBase(float $amount, ?string $fromCurrency, string $baseCurrency, string $userId): float {
		if ($fromCurrency === null || $fromCurrency === $baseCurrency) {
			return $amount;
		}
		return $this->currencyConversion->convertToBaseFloat($amount, $fromCurrency, $userId);
	}

	/**
	 * Get bill status for current month showing paid/unpaid.
	 */
	public function getBillStatusForMonth(string $userId, ?string $month = null): array {
		$today = $this->today($userId);
		$month = $month ?? substr($today, 0, 7);
		$startDate = $month . '-01';
		$endDate = date('Y-m-t', strtotime($startDate));

		$bills = $this->mapper->findDueInRange($userId, $startDate, $endDate);
		$result = [];

		foreach ($bills as $bill) {
			// The listed date is the bill's next due date: the first
			// occurrence not yet paid. "Paid sometime this month" read it as
			// paid when the payment was for an earlier occurrence.
			$result[] = [
				'bill' => $bill,
				'isPaid' => false,
				'dueDate' => $bill->getNextDueDate(),
				'isOverdue' => $bill->getNextDueDate() < $today,
			];
		}

		return $result;
	}

	/**
	 * Auto-detect recurring bills from transaction history.
	 *
	 * @param bool $includeTransfers Find Transfers: also offer debits linked to a transfer's other leg
	 */
	public function detectRecurringBills(string $userId, int $months = 6, bool $includeTransfers = false): array {
		return $this->recurringDetector->detectRecurringBills($userId, $months, $includeTransfers);
	}

	/**
	 * Create bills from detected patterns.
	 *
	 * @throws \InvalidArgumentException when an item has no name
	 */
	public function createFromDetected(string $userId, array $detected): array {
		// Every item needs a name before any is created. `suggestedName ??
		// description` kept a blank suggested name and created nameless bills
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
			$isTransfer = !empty($item['isTransfer']);
			$destinationAccountId = isset($item['destinationAccountId']) ? (int)$item['destinationAccountId'] : null;

			// Named arguments — create() has 25 parameters and positional
			// calls here previously drifted (a missing value pushed `false`
			// into the ?string customRecurrencePattern slot, 500-ing every
			// detect-and-add). Names keep this aligned.
			$bill = $this->create(
				userId: $userId,
				name: $names[$i],
				amount: (float)$item['amount'],
				frequency: $item['frequency'] ?? 'monthly',
				dueDay: isset($item['dueDay']) ? (int)$item['dueDay'] : null,
				// The schedule the payments showed: the month a quarterly or
				// yearly bill falls in, and the payment a weekly one counts from
				dueMonth: isset($item['dueMonth']) ? (int)$item['dueMonth'] : null,
				categoryId: $isTransfer ? null : (isset($item['categoryId']) ? (int)$item['categoryId'] : null),
				accountId: isset($item['accountId']) ? (int)$item['accountId'] : null,
				autoDetectPattern: $item['autoDetectPattern'] ?? null,
				isTransfer: $isTransfer,
				destinationAccountId: $destinationAccountId,
				startDate: isset($item['startDate']) && $item['startDate'] !== '' ? (string)$item['startDate'] : null,
			);
			$created[] = $bill;
		}

		return $created;
	}

	/**
	 * Check if a transaction matches any bill's auto-detect pattern.
	 */
	public function matchTransactionToBill(string $userId, string $description, float $amount): ?Bill {
		$bills = $this->findActive($userId);

		foreach ($bills as $bill) {
			$pattern = $bill->getAutoDetectPattern();
			if (empty($pattern)) {
				continue;
			}

			if (stripos($description, $pattern) !== false) {
				$billAmount = $bill->getAmount();
				if (abs($amount - $billAmount) <= $billAmount * 0.1) {
					return $bill;
				}
			}
		}

		return null;
	}

	/**
	 * Auto-mark bills paid from freshly imported transactions (#274).
	 *
	 * @param \OCA\Budget\Db\Transaction[] $transactions freshly created rows
	 * @return int number of bills marked paid
	 */
	public function autoMatchPaidFromImport(string $userId, array $transactions): int {
		return $this->matchImportedRows($userId, $transactions)['matched'];
	}

	/**
	 * Settle bills with the rows an import or a bank sync just brought in.
	 *
	 * For each imported debit that matches an active bill (amount within
	 * 10%, account matching when the bill has one, transaction date within
	 * the bill's current due window, for a bill with an auto-detect
	 * pattern), the bill is marked paid with the transaction LINKED — no
	 * duplicate money movement is ever recorded. Marking paid advances the
	 * due date, so a second same-period transaction in the batch falls
	 * outside the new window and cannot double-advance the bill. The bank's
	 * copy of a payment the app already booked (Mark Paid, auto-pay) takes
	 * that payment's place instead (replaceBookedPayment()).
	 *
	 * A bill with no pattern is matched by its name, to the penny and within
	 * the owner's match window (looksLikeBillByName()), as planBillMatches()
	 * decides before anything changes: a row that could be two payments, or
	 * a payment two rows of the batch could be, is left as it came in and
	 * returned for review rather than guessed at.
	 *
	 * A credit in a recurring transfer's destination is the bank's own row
	 * of a deposit the app may already have booked for the transfer, and
	 * takes that deposit's place (replaceBookedDeposit()).
	 *
	 * @param \OCA\Budget\Db\Transaction[] $transactions freshly created rows
	 * @return array{matched: int, review: int[]} bills settled, and the ids of
	 *                                            the rows left for the user
	 */
	public function matchImportedRows(string $userId, array $transactions): array {
		$result = ['matched' => 0, 'review' => []];
		if (empty($transactions)) {
			return $result;
		}

		// Bills and recurring transfers alike: a transfer matches its
		// withdrawal from the source account by its pattern (the transfer
		// form's description pattern, which nothing used to read)
		$active = $this->findActive($userId);
		$bills = array_filter(
			$active,
			fn (Bill $bill) => !$this->matchesByName($bill) && $bill->getNextDueDate() !== null
		);
		$transfersInto = [];
		foreach ($active as $bill) {
			if (($bill->getIsTransfer() ?? false) && $bill->getDestinationAccountId() !== null) {
				$transfersInto[$bill->getDestinationAccountId()][] = $bill;
			}
		}
		if ($active === []) {
			return $result;
		}

		// Oldest first, whatever order the statement lists them in: a bank
		// row of a payment already booked takes its place before a later row
		// pays the next occurrence. Newest-first files paid the next one
		// first and left the bank's row beside the booked payment.
		usort($transactions, fn ($a, $b) => [(string)$a->getDate(), (int)$a->getId()] <=> [(string)$b->getDate(), (int)$b->getId()]);
		$plan = $this->planBillMatches($transactions, $active);

		foreach ($transactions as $index => $transaction) {
			if (($transaction->getStatus() ?? 'cleared') === 'scheduled') {
				continue;
			}
			if ($transaction->getType() === 'credit') {
				foreach ($transfersInto[$transaction->getAccountId()] ?? [] as $transfer) {
					if ($this->replaceBookedDeposit($transfer, $transaction)) {
						break;
					}
				}
				continue;
			}
			if ($transaction->getType() !== 'debit') {
				continue;
			}

			$planned = $plan[$index] ?? null;
			if ($planned !== null && $planned['byName']) {
				if ($planned['kind'] === self::PLAN_REVIEW) {
					$result['review'][] = (int)$transaction->getId();
				} elseif ($this->settleByName($userId, $planned, $transaction)) {
					$result['matched']++;
				}
				continue;
			}

			foreach ($bills as $key => $bill) {
				// The bank's copy of a payment already booked by Mark Paid or
				// auto-pay takes that payment's place rather than sitting
				// beside it, which booked the money twice
				$booked = $this->replaceBookedPayment($bill, $transaction);
				if ($booked === self::BOOKED_REPLACED) {
					$result['matched']++;
					$bills[$key] = $this->find($bill->getId(), $userId);
					break;
				}
				// The copy of a payment that has to stay (reconciled by hand)
				// is not the next one's either: paying that with it paid twice
				if ($booked === self::BOOKED_KEPT) {
					break;
				}
				if (!$this->importedTransactionMatchesBill($bill, $transaction)) {
					continue;
				}

				try {
					$this->markPaid($bill->getId(), $userId, $transaction->getDate(), false, $transaction->getId());
					$result['matched']++;
					// Reload: the due date advanced (or the bill deactivated),
					// which is what keeps this loop from double-advancing
					$bills[$key] = $this->find($bill->getId(), $userId);
					if (!$bills[$key]->getIsActive() || $bills[$key]->getNextDueDate() === null) {
						unset($bills[$key]);
					}
				} catch (\Exception $e) {
					$this->logger->warning(
						"Auto-match failed marking bill {$bill->getId()} paid from imported transaction {$transaction->getId()}: {$e->getMessage()}"
					);
				}
				break; // one bill per transaction
			}
		}

		return $result;
	}

	/**
	 * What an import will do with its rows' bills, for the preview: the rows
	 * that pay a bill or take the place of a payment it booked, and the rows
	 * left for the user to look at. Nothing is changed.
	 *
	 * @param \OCA\Budget\Db\Transaction[] $rows the file's rows as they would
	 *                                           be stored, without ids
	 * @return array{matched: int, review: int, rows: array<int, array{billId: int, billName: string, review: bool}>}
	 *                                                                                                                keyed by the row's index in $rows
	 */
	public function previewImportMatches(string $userId, array $rows): array {
		$summary = ['matched' => 0, 'review' => 0, 'rows' => []];
		$active = $this->findActive($userId);
		if ($rows === [] || $active === []) {
			return $summary;
		}
		$order = array_keys($rows);
		usort($order, fn ($a, $b) => [(string)$rows[$a]->getDate(), $a] <=> [(string)$rows[$b]->getDate(), $b]);
		$sorted = array_map(fn ($key) => $rows[$key], $order);

		foreach ($this->planBillMatches($sorted, $active) as $index => $planned) {
			$review = $planned['kind'] === self::PLAN_REVIEW;
			$summary[$review ? 'review' : 'matched']++;
			$summary['rows'][$order[$index]] = [
				'billId' => (int)$planned['bill']->getId(),
				'billName' => (string)$planned['bill']->getName(),
				'review' => $review,
			];
		}
		return $summary;
	}

	/** planBillMatches(): the row is the bank's copy of a payment the bill booked */
	private const PLAN_BOOKED = 'booked';
	/** planBillMatches(): ...of one reconciled by hand, which stays */
	private const PLAN_KEPT = 'kept';
	/** planBillMatches(): the row pays the bill's due occurrence */
	private const PLAN_DUE = 'due';
	/** planBillMatches(): the row could be more than one payment, or share one with another row */
	private const PLAN_REVIEW = 'review';

	/**
	 * Which bill each debit of a batch settles, worked out on copies of the
	 * bills before anything is changed, so the import's preview and the
	 * import itself come to the same answer.
	 *
	 * Rows go oldest first. A bill with a pattern takes the first row it
	 * fits, as it always has. A bill matched by name takes a row only when
	 * that row fits nothing else by name and no other row of the batch fits
	 * the same payment: two ADAM -150.00 rows two days apart, beside the one
	 * payment auto-pay booked, are both left for review, and so is a row two
	 * bills of the same name and amount could each be paid by. A row that
	 * pays a bill moves its copy on to the next occurrence, so a statement of
	 * several months pays each one in turn.
	 *
	 * @param \OCA\Budget\Db\Transaction[] $rows oldest first, list-keyed
	 * @param Bill[] $bills the user's active bills
	 * @return array<int, array{kind: string, bill: Bill, booked: ?\OCA\Budget\Db\Transaction, due: ?string, byName: bool}>
	 */
	private function planBillMatches(array $rows, array $bills): array {
		$byPattern = [];
		$byName = [];
		foreach ($bills as $bill) {
			if ($bill->getNextDueDate() === null) {
				continue;
			}
			if (!$this->matchesByName($bill)) {
				$byPattern[] = clone $bill;
			} elseif ($bill->getAccountId() !== null) {
				$byName[] = clone $bill;
			}
		}
		if ($byPattern === [] && $byName === []) {
			return [];
		}

		// A payment more than one row could be is left to the user for each
		// of them, judged on the bills as they stand
		$claims = [];
		foreach ($rows as $index => $row) {
			if ($this->couldPayBill($row)) {
				foreach ($this->nameCandidates($row, $byName, []) as $candidate) {
					$claims[$candidate['key']][] = $index;
				}
			}
		}
		$contested = [];
		foreach ($claims as $claiming) {
			if (count($claiming) > 1) {
				foreach ($claiming as $index) {
					$contested[$index] = true;
				}
			}
		}

		$plan = [];
		$taken = [];
		foreach ($rows as $index => $row) {
			if (!$this->couldPayBill($row)) {
				continue;
			}

			foreach ($byPattern as $bill) {
				if (!$this->importedTransactionLooksLikeBill($bill, $row)) {
					continue;
				}
				$booked = $this->bookedPaymentNear($bill, $row, $this->generatedNoteFor($bill), $taken);
				if ($booked !== null) {
					$taken[$booked->getId()] = true;
					$plan[$index] = $this->planned($booked->getReconciled() ? self::PLAN_KEPT : self::PLAN_BOOKED, $bill, $booked, null, false);
					continue 2;
				}
				if ($this->withinDueWindow($bill, (string)$row->getDate(), (string)$bill->getNextDueDate())) {
					$plan[$index] = $this->planned(self::PLAN_DUE, $bill, null, (string)$bill->getNextDueDate(), false);
					$this->advancePlanned($bill);
					continue 2;
				}
			}

			$candidates = $this->nameCandidates($row, $byName, $taken);
			if ($candidates === []) {
				continue;
			}
			if (isset($contested[$index]) || count($candidates) > 1) {
				$plan[$index] = $this->planned(self::PLAN_REVIEW, $candidates[0]['bill'], $candidates[0]['booked'], $candidates[0]['due'], true);
				continue;
			}
			$candidate = $candidates[0];
			if ($candidate['booked'] !== null) {
				$taken[$candidate['booked']->getId()] = true;
			} else {
				$this->advancePlanned($candidate['bill']);
			}
			$plan[$index] = $this->planned($candidate['kind'], $candidate['bill'], $candidate['booked'], $candidate['due'], true);
		}
		return $plan;
	}

	/**
	 * The payments a row could be by name: per bill, the payment it booked
	 * nearest the row, else its due occurrence when the row is in its window
	 *
	 * @param Bill[] $bills
	 * @param array<int, true> $taken booked rows other rows already took
	 * @return list<array{key: string, kind: string, bill: Bill, booked: ?\OCA\Budget\Db\Transaction, due: ?string}>
	 */
	private function nameCandidates(\OCA\Budget\Db\Transaction $row, array $bills, array $taken): array {
		$candidates = [];
		foreach ($bills as $bill) {
			if (!$this->looksLikeBillByName($bill, $row)) {
				continue;
			}
			$booked = $this->bookedPaymentNear($bill, $row, $this->generatedNoteFor($bill), $taken);
			if ($booked !== null) {
				$candidates[] = [
					'key' => 'booked:' . $booked->getId(),
					'kind' => $booked->getReconciled() ? self::PLAN_KEPT : self::PLAN_BOOKED,
					'bill' => $bill,
					'booked' => $booked,
					'due' => null,
				];
			} elseif ($this->withinDueWindow($bill, (string)$row->getDate(), (string)$bill->getNextDueDate())) {
				$candidates[] = [
					'key' => 'due:' . $bill->getId() . ':' . $bill->getNextDueDate(),
					'kind' => self::PLAN_DUE,
					'bill' => $bill,
					'booked' => null,
					'due' => (string)$bill->getNextDueDate(),
				];
			}
		}
		return $candidates;
	}

	/** @return array{kind: string, bill: Bill, booked: ?\OCA\Budget\Db\Transaction, due: ?string, byName: bool} */
	private function planned(string $kind, Bill $bill, ?\OCA\Budget\Db\Transaction $booked, ?string $due, bool $byName): array {
		return ['kind' => $kind, 'bill' => $bill, 'booked' => $booked, 'due' => $due, 'byName' => $byName];
	}

	/** A plan's copy of a bill moves on to the occurrence after the one a row paid */
	private function advancePlanned(Bill $bill): void {
		$next = $this->scheduleAfterPayment($bill);
		$bill->setNextDueDate($next['isActive'] ? $next['nextDueDate'] : null);
		$bill->setRemainingPayments($next['remainingPayments']);
	}

	/** A debit that has gone out: what can pay a bill */
	private function couldPayBill(\OCA\Budget\Db\Transaction $row): bool {
		return $row->getType() === 'debit' && ($row->getStatus() ?? 'cleared') !== 'scheduled';
	}

	/** The notes the app writes on the payments it books for a bill */
	private function generatedNoteFor(Bill $bill): string {
		return ($bill->getIsTransfer() ?? false) ? 'Auto-generated transfer:' : 'Auto-generated from bill:';
	}

	/**
	 * Carry out what planBillMatches() decided for a row matched by name.
	 * The bill is read again first: an earlier row may have paid it.
	 *
	 * @param array{kind: string, bill: Bill, booked: ?\OCA\Budget\Db\Transaction, due: ?string, byName: bool} $planned
	 * @return bool whether a bill was settled
	 */
	private function settleByName(string $userId, array $planned, \OCA\Budget\Db\Transaction $row): bool {
		$billId = (int)$planned['bill']->getId();
		try {
			$bill = $this->find($billId, $userId);
			if ($planned['kind'] === self::PLAN_BOOKED && $planned['booked'] !== null) {
				return $this->swapBookedPayment($bill, $planned['booked'], $row) === self::BOOKED_REPLACED;
			}
			if ($planned['kind'] === self::PLAN_DUE) {
				$this->markPaid($billId, $userId, $row->getDate(), false, $row->getId(), $planned['due']);
				return true;
			}
		} catch (\Exception $e) {
			$this->logger->warning("Auto-match failed settling bill {$billId} from imported transaction {$row->getId()}: {$e->getMessage()}");
		}
		return false;
	}

	/**
	 * Undo the payment a bank-sync hold made on a bill, when the bank drops
	 * the hold without it posting (a cancelled authorisation). The hold is
	 * about to be deleted, and leaving the bill paid kept it moved on to its
	 * next due date for money that never left the account, with the
	 * unrecorded-payments card inviting the user to record it.
	 *
	 * Only the bill's latest payment can be undone, since that is all the
	 * snapshot covers: a hold that paid an earlier occurrence returns false
	 * and the bill is left alone. The revert runs as the bill's owner, who
	 * isn't necessarily the user whose bank account is syncing.
	 *
	 * @return bool true when the bill was reverted
	 */
	public function revertCancelledPayment(int $billId, int $transactionId): bool {
		$bill = $this->mapper->findByIds([$billId])[0] ?? null;
		if ($bill === null) {
			return false;
		}
		$raw = $bill->getPaidUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (!is_array($snapshot) || !is_numeric($snapshot['linkedTransactionId'] ?? null)
			|| (int)$snapshot['linkedTransactionId'] !== $transactionId || UndoSnapshotSkips::setAside($raw)) {
			return false;
		}

		// The revert also puts back the pre-booked row of the restored
		// occurrence, which linking the hold had removed
		$this->markUnpaid($billId, $bill->getUserId());

		return true;
	}

	/**
	 * Match an imported transaction against a bill: pattern in description
	 * or vendor, amount within 10%, account agreement, and the transaction
	 * date inside the bill's current due window (so historical re-imports
	 * can't advance bills through future periods).
	 */
	private function importedTransactionMatchesBill(Bill $bill, \OCA\Budget\Db\Transaction $transaction): bool {
		return $this->importedTransactionLooksLikeBill($bill, $transaction)
			&& $this->withinDueWindow($bill, $transaction->getDate(), (string)$bill->getNextDueDate());
	}

	/** What an imported row has to contain to be this bill's (or transfer's) payment */
	private function matchPattern(Bill $bill): string {
		$pattern = trim((string)$bill->getAutoDetectPattern());
		if ($pattern === '' && ($bill->getIsTransfer() ?? false)) {
			$pattern = trim((string)$bill->getTransferDescriptionPattern());
		}
		return $pattern;
	}

	/**
	 * Pattern, amount within 10% and the bill's account: everything but the
	 * date. A bill with no pattern goes by its name instead
	 * (looksLikeBillByName()).
	 */
	private function importedTransactionLooksLikeBill(Bill $bill, \OCA\Budget\Db\Transaction $transaction): bool {
		if ($this->matchesByName($bill)) {
			return $this->looksLikeBillByName($bill, $transaction);
		}
		$pattern = $this->matchPattern($bill);
		$haystack = $transaction->getDescription() . ' ' . ($transaction->getVendor() ?? '');
		if ($pattern === '' || stripos($haystack, $pattern) === false) {
			return false;
		}

		$billAmount = (float)$bill->getAmount();
		if ($billAmount <= 0 || abs((float)$transaction->getAmount() - $billAmount) > $billAmount * 0.1) {
			return false;
		}

		return $bill->getAccountId() === null || $bill->getAccountId() === $transaction->getAccountId();
	}

	private function withinDueWindow(Bill $bill, string $date, string $around): bool {
		$daysOff = abs((strtotime($date) - strtotime($around)) / 86400);
		return $daysOff <= $this->matchWindow($bill);
	}

	/**
	 * A bill with no auto-detect pattern is matched to the bank's rows by
	 * its name. Its pre-booked payments carry the bill's name and the bank's
	 * carry the bank's text, and with no pattern imports used to pass every
	 * one of them by: the bank row came in beside the payment auto-pay or
	 * Mark Paid had booked, and the money left the account twice.
	 */
	private function matchesByName(Bill $bill): bool {
		return $this->matchPattern($bill) === '';
	}

	/**
	 * The bank's row of a payment of a bill matched by name: in the bill's
	 * own account, the bill's amount to the penny, and a payee naming the
	 * bill (BillNameMatcher). Held tighter than a pattern, which the user
	 * wrote to fit the bank's text: a bill with no account can't be told
	 * apart from the same payee's payments from another, and isn't matched.
	 */
	private function looksLikeBillByName(Bill $bill, \OCA\Budget\Db\Transaction $transaction): bool {
		return $bill->getAccountId() !== null
			&& $bill->getAccountId() === $transaction->getAccountId()
			&& (float)$bill->getAmount() > 0
			&& MoneyCalculator::compare((float)$transaction->getAmount(), (float)$bill->getAmount(), 2) === 0
			&& BillNameMatcher::matches((string)$bill->getName(), (string)$transaction->getDescription(), (string)($transaction->getVendor() ?? ''));
	}

	/**
	 * Days either side of a date a bank row may be the bill's payment. A
	 * pattern keeps the bill's frequency's window. A name match takes the
	 * owner's setting (five days unless changed), never wider than that
	 * window, so a weekly bill can't reach into the next week's payment.
	 */
	private function matchWindow(Bill $bill): int {
		return $this->matchesByName($bill) ? $this->nameMatchWindow($bill) : $this->dueDateToleranceDays($bill->getFrequency());
	}

	/** The owner's match window setting, never wider than the bill's schedule allows */
	private function nameMatchWindow(Bill $bill): int {
		$frequency = $this->dueDateToleranceDays($bill->getFrequency());
		$owner = (string)$bill->getUserId();
		if (!array_key_exists($owner, $this->matchWindows)) {
			$stored = null;
			try {
				$stored = $this->settingService?->get($owner, self::MATCH_WINDOW_SETTING);
			} catch (\Exception $e) {
				// The default, then
			}
			$this->matchWindows[$owner] = self::matchWindowDays($stored);
		}
		return min($this->matchWindows[$owner], $frequency);
	}

	/**
	 * Put an imported bank row in place of a payment Mark Paid or auto-pay
	 * already booked for the bill.
	 *
	 * The booked payment is the one nearest the bank row's own date within
	 * the bill's due window (bookedPaymentNear()), whichever occurrence it
	 * paid. Only the last one, the one the undo snapshot names, used to be
	 * replaceable, so a statement bringing four weeks of a weekly bill left
	 * three booked payments beside the bank's, and a newest-first statement
	 * left the older one. Only a row the app generated is replaced: not a
	 * bank row, not reconciled. The generated row goes, the bank row is
	 * linked in its place with the bill's category, splits and tags, and
	 * when it was the last payment the snapshot then names the bank row, so
	 * Mark Unpaid unlinks it rather than deleting the bank's own record. The
	 * bill stays where it is. What the user added to the generated row (a
	 * split with a contact, a receipt, tags, notes) moves to the bank row;
	 * it was deleted with it.
	 *
	 * A recurring transfer's booked pair goes as a whole, and the bank row
	 * gets its arrival as Mark Paid's link does: the bank's own credit in the
	 * destination, or a deposit booked for it. Transfers used to skip this,
	 * so the bank's copy of a payment marked late fell inside the next
	 * occurrence's window and paid that one too.
	 *
	 * A reconciled row was matched to a statement by hand and stays: a
	 * reconciled payment keeps its place, and the bank row then pays nothing
	 * else (BOOKED_KEPT); a reconciled deposit stays as the transfer's
	 * arrival, paired with the bank row, where the swap used to delete it.
	 *
	 * @return int BOOKED_REPLACED, BOOKED_KEPT, or BOOKED_NONE when the bill
	 *             booked no payment near the row
	 */
	private function replaceBookedPayment(Bill $bill, \OCA\Budget\Db\Transaction $imported): int {
		if (!$this->importedTransactionLooksLikeBill($bill, $imported)) {
			return self::BOOKED_NONE;
		}
		$booked = $this->bookedPaymentNear($bill, $imported, $this->generatedNoteFor($bill));
		if ($booked === null) {
			return self::BOOKED_NONE;
		}
		return $this->swapBookedPayment($bill, $booked, $imported);
	}

	/**
	 * Put the bank row in the place of the payment the bill booked, as
	 * replaceBookedPayment() describes, once that payment is found.
	 *
	 * @return int BOOKED_REPLACED, or BOOKED_KEPT when the booked payment
	 *             stays (reconciled by hand, or the swap failed)
	 */
	private function swapBookedPayment(Bill $bill, \OCA\Budget\Db\Transaction $booked, \OCA\Budget\Db\Transaction $imported): int {
		if ($booked->getReconciled()) {
			return self::BOOKED_KEPT;
		}
		$isTransfer = (bool)($bill->getIsTransfer() ?? false);
		$generatedNote = $this->generatedNoteFor($bill);

		// The deposit the app booked with a transfer's payment goes with it,
		// and the bank row gets its own arrival. Any other row on the other
		// side (the destination's own credit, or a deposit reconciled by
		// hand) stays, paired with the bank row.
		$partner = $booked->getLinkedTransactionId() !== null ? $this->transactionService->findTransaction($booked->getLinkedTransactionId()) : null;
		$bookedDeposit = ($isTransfer && $partner !== null && $partner->getBillId() === $bill->getId() && !$partner->getReconciled()
			&& ($partner->getImportId() ?? '') === '' && str_starts_with((string)$partner->getNotes(), $generatedNote))
			? $partner : null;
		$removed = [$booked->getId()];
		if ($isTransfer && $booked->getLinkedTransactionId() !== null) {
			$removed[] = $booked->getLinkedTransactionId();
		}
		// The bank row's arrival is priced before the booked pair goes: with
		// no rate between the two currencies it can't take the pair's place
		$arrivalAmount = null;
		$current = $this->transactionService->findTransaction($imported->getId()) ?? $imported;
		if ($isTransfer && $bill->getDestinationAccountId() !== null && $current->getLinkedTransactionId() === null
			&& ($partner === null || $bookedDeposit !== null)) {
			try {
				$arrivalAmount = $this->transactionService->transferArrivalAmount($current, $bill);
			} catch (\Exception $e) {
				$this->logger->warning("Imported transaction {$imported->getId()} can't take the place of bill {$bill->getId()}'s payment: {$e->getMessage()}");
				return self::BOOKED_KEPT;
			}
		}
		$deposit = null;
		$generated = $generatedNote . ' ' . $bill->getName();
		try {
			$linked = $this->transactionService->linkBillAsAccountOwner($imported->getId(), $bill);
			if (!$linked->getIsSplit()) {
				$this->applySplitTemplate($bill, $linked, $bill->getUserId());
			}
			// What the user added to the booked payment (shares, receipts,
			// tags, notes) moves to the bank row rather than going with it
			$this->transactionService->replaceBookedRow($booked, $linked, $generated, $bookedDeposit === null);
			if ($isTransfer) {
				$withdrawal = $this->transactionService->findTransaction($imported->getId()) ?? $linked;
				$deposit = $this->transactionService->completeTransferPayment($withdrawal, $bill, $arrivalAmount);
				if ($bookedDeposit !== null) {
					// and what was added to the booked deposit, to the arrival
					$arrivalId = $this->transactionService->findTransaction($imported->getId())?->getLinkedTransactionId();
					$arrival = $arrivalId !== null ? $this->transactionService->findTransaction($arrivalId) : null;
					if ($arrival !== null && $arrival->getId() !== $bookedDeposit->getId()) {
						$this->transactionService->replaceBookedRow($bookedDeposit, $arrival, $generated);
					} else {
						$this->transactionService->deleteAsAccountOwner($bookedDeposit->getId(), false, $bill->getId());
					}
				}
				// The destination's own credit, already in, is the arrival
				if ($deposit !== null && $this->adoptArrival($bill, $deposit) !== null) {
					$deposit = null;
				}
			}
		} catch (\Exception $e) {
			$this->logger->warning("Failed to put imported transaction {$imported->getId()} in place of bill {$bill->getId()}'s payment: {$e->getMessage()}");
			return self::BOOKED_KEPT;
		}

		// The last payment's snapshot names the bank row from now on; an
		// earlier payment has no snapshot left to change
		$raw = $bill->getPaidUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		$ids = is_array($snapshot) && is_array($snapshot['createdTransactionIds'] ?? null) ? $snapshot['createdTransactionIds'] : [];
		if (in_array($booked->getId(), array_map('intval', $ids), true)) {
			$kept = [];
			foreach ($ids as $id) {
				if (!in_array((int)$id, $removed, true)) {
					$kept[] = $id;
				}
			}
			if ($deposit !== null) {
				$kept[] = $deposit;
			}
			$snapshot['createdTransactionIds'] = $kept;
			$snapshot['linkedTransactionId'] = $imported->getId();
			$bill->setPaidUndoState(json_encode($snapshot));
			$this->mapper->update($bill);
		}
		return self::BOOKED_REPLACED;
	}

	/**
	 * The payment the app booked for the bill nearest a bank row's date:
	 * within the bill's due window of it, in the row's account and within a
	 * tenth of the bill's amount of it (to the penny for a bill matched by
	 * name).
	 *
	 * @param array<int, true> $taken booked rows to pass over: a plan's rows
	 *                                other rows of the batch already took
	 */
	private function bookedPaymentNear(Bill $bill, \OCA\Budget\Db\Transaction $imported, string $generatedNote, array $taken = []): ?\OCA\Budget\Db\Transaction {
		$days = $this->matchWindow($bill);
		// By name the amounts agree to the penny, as the bank row's had to
		$margin = $this->matchesByName($bill) ? 0.005 : (float)$bill->getAmount() * 0.1;
		$on = new \DateTimeImmutable($imported->getDate());
		$nearest = null;
		$rank = null;
		$candidates = $this->transactionService->findBookedBillRows(
			$bill->getId(),
			'debit',
			$generatedNote,
			$on->modify("-{$days} days")->format('Y-m-d'),
			$on->modify("+{$days} days")->format('Y-m-d')
		);
		foreach ($candidates as $row) {
			$amountOff = abs((float)$row->getAmount() - (float)$imported->getAmount());
			if (($imported->getId() !== null && $row->getId() === $imported->getId()) || $row->getAccountId() !== $imported->getAccountId()
				|| $amountOff > $margin || isset($taken[$row->getId()])) {
				continue;
			}
			$thisRank = [abs(strtotime($row->getDate()) - $on->getTimestamp()), $amountOff];
			if ($rank === null || $thisRank < $rank) {
				[$nearest, $rank] = [$row, $thisRank];
			}
		}
		return $nearest;
	}

	/**
	 * A credit just imported or synced into a transfer's destination: when it
	 * is near a deposit the app booked for one of the transfer's payments,
	 * that deposit's arrival is chosen (adoptArrival()), and the statement no
	 * longer brings the same money in a second time.
	 *
	 * @return bool whether this credit became the arrival
	 */
	private function replaceBookedDeposit(Bill $bill, \OCA\Budget\Db\Transaction $credit): bool {
		// Income patterns are checked once a deposit is near (bestArrivalFor())
		if ($credit->getAccountId() !== $bill->getDestinationAccountId() || !$this->couldBeArrival($credit, [])) {
			return false;
		}

		$days = $this->dueDateToleranceDays($bill->getFrequency());
		$on = new \DateTimeImmutable($credit->getDate());
		$margin = $this->arrivalMargin($bill, (float)$credit->getAmount());
		$deposit = null;
		$rank = null;
		$candidates = $this->transactionService->findBookedBillRows(
			$bill->getId(),
			'credit',
			'Auto-generated transfer:',
			$on->modify("-{$days} days")->format('Y-m-d'),
			$on->modify("+{$days} days")->format('Y-m-d')
		);
		foreach ($candidates as $row) {
			$amountOff = abs((float)$row->getAmount() - (float)$credit->getAmount());
			if ($row->getAccountId() !== $credit->getAccountId() || $row->getLinkedTransactionId() === null || $amountOff > $margin) {
				continue;
			}
			$thisRank = [abs(strtotime($row->getDate()) - $on->getTimestamp()), $amountOff];
			if ($rank === null || $thisRank < $rank) {
				[$deposit, $rank] = [$row, $thisRank];
			}
		}
		// The deposit's arrival is whichever credit fits it best, which may
		// be a later row of the same statement
		return $deposit !== null && $this->adoptArrival($bill, $deposit->getId()) === $credit->getId();
	}

	/**
	 * Let the destination's own credit of a transfer's payment take the
	 * place of the deposit the app booked for it, so the money arrives once.
	 *
	 * Every payment path comes here with the deposit it booked: Mark Paid,
	 * linking the bank's withdrawal (the dialog, an import, auto-pay), and an
	 * import of the destination's statement. The credit has to be in the
	 * bill's due window around the deposit's date and of its amount: exactly
	 * within one currency, within a tenth between two (the deposit is only
	 * the app's estimate of the bank's conversion). A credit that is a
	 * recurring income's (its pattern is in the text), or one a bill, a
	 * transfer or a pension already has, never is: a salary of the same
	 * amount was taken, and auto-create then booked the salary again. Of the
	 * rest, one naming the transfer wins, then the one nearest the deposit.
	 * A reconciled deposit stays.
	 *
	 * @return int|null the credit that took the deposit's place
	 */
	private function adoptArrival(Bill $bill, int $depositId): ?int {
		$deposit = $this->transactionService->findTransaction($depositId);
		if ($deposit === null || $deposit->getType() !== 'credit' || $deposit->getReconciled()
			|| $deposit->getBillId() !== $bill->getId() || ($deposit->getImportId() ?? '') !== '') {
			return null;
		}
		$arrival = $this->bestArrivalFor($bill, $deposit);
		if ($arrival === null) {
			return null;
		}

		try {
			$linked = $this->transactionService->linkBillAsAccountOwner($arrival->getId(), $bill);
			$this->transactionService->replaceBookedRow($deposit, $linked, 'Auto-generated transfer: ' . $bill->getName());
		} catch (\Exception $e) {
			$this->logger->warning("Failed to put transaction {$arrival->getId()} in place of transfer {$bill->getId()}'s deposit: {$e->getMessage()}");
			return null;
		}

		// Mark Unpaid deletes what the payment booked; the bank's credit
		// isn't that, so the snapshot stops naming the deposit
		$fresh = $this->find($bill->getId(), $bill->getUserId());
		$raw = $fresh->getPaidUndoState();
		$snapshot = ($raw !== null && $raw !== '') ? json_decode($raw, true) : null;
		if (is_array($snapshot) && is_array($snapshot['createdTransactionIds'] ?? null)) {
			$kept = array_values(array_filter($snapshot['createdTransactionIds'], fn ($id) => (int)$id !== $deposit->getId()));
			if (count($kept) !== count($snapshot['createdTransactionIds'])) {
				$snapshot['createdTransactionIds'] = $kept;
				$fresh->setPaidUndoState(json_encode($snapshot));
				$this->mapper->update($fresh);
			}
		}
		return $arrival->getId();
	}

	/** The destination's credit that best fits a booked deposit, by adoptArrival()'s rules */
	private function bestArrivalFor(Bill $bill, \OCA\Budget\Db\Transaction $deposit): ?\OCA\Budget\Db\Transaction {
		$days = $this->dueDateToleranceDays($bill->getFrequency());
		$on = new \DateTimeImmutable($deposit->getDate());
		$amount = abs((float)$deposit->getAmount());
		$credits = $this->transactionService->findTransferArrivals(
			$deposit->getAccountId(),
			$amount,
			$on->modify("-{$days} days")->format('Y-m-d'),
			$on->modify("+{$days} days")->format('Y-m-d'),
			$this->arrivalMargin($bill, $amount)
		);
		$incomePatterns = $this->incomePatternsInto($deposit->getAccountId(), $bill->getUserId());
		$names = $this->transferNames($bill);
		$best = null;
		$rank = null;
		foreach ($credits as $credit) {
			if ($credit->getId() === $deposit->getId() || !$this->couldBeArrival($credit, $incomePatterns)) {
				continue;
			}
			$text = mb_strtolower($credit->getDescription() . ' ' . ($credit->getVendor() ?? ''));
			$named = array_filter($names, fn (string $name) => str_contains($text, $name)) !== [];
			$thisRank = [$named ? 0 : 1, abs(strtotime($credit->getDate()) - $on->getTimestamp()), abs((float)$credit->getAmount() - $amount)];
			if ($rank === null || $thisRank < $rank) {
				[$best, $rank] = [$credit, $thisRank];
			}
		}
		if ($best === null) {
			return null;
		}
		// Read again: a payment earlier in the same import may have taken it
		$current = $this->transactionService->findTransaction($best->getId());
		return ($current !== null && $this->couldBeArrival($current, $incomePatterns)) ? $current : null;
	}

	/**
	 * How far the destination's credit may be from the deposit: none within
	 * one currency, a tenth between two, where the bank converts at its own
	 * rate and charges.
	 */
	private function arrivalMargin(Bill $bill, float $amount): float {
		return $this->transactionService->transferBetweenCurrencies($bill) ? abs($amount) * 0.1 : 0.005;
	}

	/**
	 * Whether a credit is free to be a transfer's arrival: settled (a bank
	 * sync hold waits until it posts, as one dropped later would take the
	 * arrival with it), not the app's own row, not already a bill's,
	 * transfer's or pension's, and not a recurring income's.
	 *
	 * @param string[] $incomePatterns lower-case patterns of the incomes paid into its account
	 */
	private function couldBeArrival(\OCA\Budget\Db\Transaction $credit, array $incomePatterns): bool {
		if ($credit->getType() !== 'credit' || in_array($credit->getStatus() ?? 'cleared', ['scheduled', 'pending'], true)
			|| (int)($credit->getBillId() ?? 0) !== 0 || $credit->getLinkedTransactionId() !== null
			|| $credit->getPensionContribId() !== null) {
			return false;
		}
		foreach (\OCA\Budget\Db\TransactionMapper::GENERATED_NOTE_PREFIXES as $prefix) {
			if (str_starts_with((string)$credit->getNotes(), $prefix)) {
				return false;
			}
		}
		$text = mb_strtolower($credit->getDescription() . ' ' . ($credit->getVendor() ?? ''));
		foreach ($incomePatterns as $pattern) {
			if (str_contains($text, $pattern)) {
				return false;
			}
		}
		return true;
	}

	/**
	 * Lower-case auto-detect patterns of the active recurring income paid
	 * into an account (whoever owns it), and of the user's own income with
	 * no account set, as the income match reads them
	 *
	 * @return string[]
	 */
	private function incomePatternsInto(int $accountId, string $userId): array {
		if ($this->incomeMapper === null) {
			return [];
		}
		$incomes = $this->incomeMapper->findActiveByAccount($accountId);
		foreach ($this->incomeMapper->findActive($userId) as $income) {
			if ($income->getAccountId() === null) {
				$incomes[] = $income;
			}
		}
		$patterns = [];
		foreach ($incomes as $income) {
			$pattern = mb_strtolower(trim((string)$income->getAutoDetectPattern()));
			if ($pattern !== '') {
				$patterns[$pattern] = $pattern;
			}
		}
		return array_values($patterns);
	}

	/**
	 * Lower-case words the destination's credit of a transfer may carry: its
	 * description pattern, its name and the source account's name
	 *
	 * @return string[]
	 */
	private function transferNames(Bill $bill): array {
		$names = [$this->matchPattern($bill), (string)$bill->getName()];
		if ($bill->getAccountId() !== null) {
			try {
				$names[] = (string)$this->accountMapper->findById($bill->getAccountId())->getName();
			} catch (DoesNotExistException $e) {
				// a source that is gone names nothing
			}
		}
		$names = array_map(fn (string $name) => mb_strtolower(trim($name)), $names);
		return array_values(array_unique(array_filter($names, fn (string $name) => mb_strlen($name) >= 3)));
	}

	/**
	 * How far an imported payment may sit from the due date and still count
	 * as paying THIS occurrence — roughly half the recurrence interval,
	 * capped so monthly+ bills accept payments up to two weeks early/late.
	 */
	private function dueDateToleranceDays(?string $frequency): int {
		return match ($frequency) {
			'daily' => 1,
			'weekly' => 3,
			'biweekly' => 6,
			'semi-monthly' => 7,
			default => 15, // monthly, quarterly, semi-annually, yearly, custom, one-time
		};
	}

	/**
	 * Attempt to auto-pay a bill and handle success/failure.
	 *
	 * Pays every occurrence due by the owner's today (at most
	 * MAX_AUTO_PAY_CATCH_UP), each dated on its own due date. An occurrence
	 * whose bank row is already in the account (unclaimedPaymentFor()) is
	 * paid by linking that row, as an import would have. Payments made
	 * before a failure stay paid; auto-pay then switches itself off.
	 *
	 * @param int $id Bill ID
	 * @param string $userId User ID
	 * @return array ['success' => bool, 'message' => string, 'bill' => ?Bill, 'count' => int occurrences paid (on success),
	 *               'disabled' => bool whether a failure switched auto-pay off; false when there was nothing to pay]
	 */
	public function processAutoPay(int $id, string $userId): array {
		try {
			$bill = $this->find($id, $userId);

			// Validate auto-pay is enabled and account exists
			if (!$bill->getAutoPayEnabled()) {
				return [
					'success' => false,
					'message' => $this->l->t('Auto-pay is not enabled for this bill'),
					'bill' => null,
					'disabled' => false,
				];
			}

			if ($bill->getAccountId() === null) {
				// Disable auto-pay and mark as failed
				$this->mapper->updateFields($id, $userId, [
					'auto_pay_enabled' => false,
					'auto_pay_failed' => true,
				]);
				return [
					'success' => false,
					'message' => $this->l->t('Bill has no account associated'),
					'bill' => $this->find($id, $userId),
					'disabled' => true,
				];
			}

			// Pay every occurrence owed by the owner's today, each on its own
			// due date, as income auto-create and pension auto-post do. Paying
			// one per run, dated the day of the run, left a weekly bill weeks
			// behind and then caught it up in a burst of rows all dated today.
			// The caller asks for a bill that was due when it looked. Another
			// run, or the owner's own Mark Paid, may have paid it since: that
			// is nothing to pay, not a failure. A second run at once used to
			// pay the next occurrence early, or be refused as "already
			// recorded" and switch auto-pay off.
			$today = $this->today($userId);
			$paid = 0;
			$result = null;
			while ($paid < self::MAX_AUTO_PAY_CATCH_UP
				&& $bill->getIsActive()
				&& $bill->getNextDueDate() !== null
				&& $bill->getNextDueDate() <= $today) {
				$due = (string)$bill->getNextDueDate();
				try {
					// The bank's own row of the occurrence, already imported, is
					// its payment: catching up booked another beside each one
					$existing = $this->unclaimedPaymentFor($bill, $due);
					$result = $existing !== null
						? $this->markPaid($id, $userId, $existing->getDate(), false, $existing->getId(), $due)
						: $this->markPaid($id, $userId, min($due, $today), true, null, $due, null, false, $this->autoPayStatus($bill));
				} catch (\InvalidArgumentException $e) {
					if ($this->find($id, $userId)->getNextDueDate() !== $due) {
						break;
					}
					throw $e;
				}

				// Paid with nothing booked (the account is gone, the row failed):
				// put the bill back and fail, rather than report success and move
				// the bill on while the money never shows
				if (!($result['paymentTransactionRecorded'] ?? false)) {
					try {
						$this->markUnpaid($id, $userId);
					} catch (\Exception $e) {
						$this->logger->warning("Failed to revert auto-pay of bill {$id}: {$e->getMessage()}");
					}
					throw new \RuntimeException($this->l->t('The payment could not be recorded'));
				}
				$paid++;
				$bill = $result['bill'];
			}

			if ($result === null) {
				return [
					'success' => false,
					'message' => 'Nothing due',
					'bill' => $bill,
					'disabled' => false,
				];
			}

			return [
				'success' => true,
				'message' => $this->l->t('Bill auto-paid successfully'),
				'bill' => $result['bill'],
				'count' => $paid,
			];

		} catch (\Exception $e) {
			// Mark auto-pay as failed and disable it
			try {
				$this->mapper->updateFields($id, $userId, [
					'auto_pay_enabled' => false,
					'auto_pay_failed' => true,
				]);
				$bill = $this->find($id, $userId);
			} catch (\Exception $e2) {
				$bill = null;
			}

			return [
				'success' => false,
				'message' => 'Auto-pay failed: ' . $e->getMessage(),
				'bill' => $bill,
				'disabled' => true,
			];
		}
	}

	/**
	 * A row already in the bill's account that is the payment of the
	 * occurrence due on $due, as an import would have matched it: it carries
	 * the bill's pattern, is within a tenth of its amount and in its due
	 * window, and no bill pays it. The nearest the due date wins.
	 */
	private function unclaimedPaymentFor(Bill $bill, string $due): ?\OCA\Budget\Db\Transaction {
		if ($bill->getAccountId() === null) {
			return null;
		}
		$nearest = null;
		$rank = null;
		foreach ($this->transactionService->findUnclaimedDebits($bill->getAccountId(), $due, $this->matchWindow($bill)) as $row) {
			// A deleted bill's row is offered too, but linking it would fail
			if ((int)($row->getBillId() ?? 0) !== 0 || $row->getPensionContribId() !== null
				|| !$this->importedTransactionLooksLikeBill($bill, $row) || !$this->withinDueWindow($bill, $row->getDate(), $due)) {
				continue;
			}
			$thisRank = [abs(strtotime($row->getDate()) - strtotime($due)), abs((float)$row->getAmount() - (float)$bill->getAmount())];
			if ($rank === null || $thisRank < $rank) {
				[$nearest, $rank] = [$row, $thisRank];
			}
		}
		return $nearest;
	}

	/**
	 * What auto-pay books a payment as. In an account the bank's own rows
	 * come into (an import or a bank sync has stored one), the payment is
	 * only the app's word until the bank's row arrives and takes its place:
	 * 'pending', still in the balance, and listed as unconfirmed if no row
	 * turns up. Booked 'cleared', it read as settled by the bank and the
	 * bank's own row, missed by the import, booked the money a second time.
	 * An account kept by hand has nothing to wait for and stays 'cleared'.
	 */
	private function autoPayStatus(Bill $bill): string {
		$accountId = $bill->getAccountId();
		return $accountId !== null && $this->transactionService->accountTakesStatements($accountId) ? 'pending' : 'cleared';
	}

	private function checkIfPaidInPeriod(Bill $bill, string $startDate, string $endDate): bool {
		$lastPaid = $bill->getLastPaidDate();
		if (!$lastPaid) {
			return false;
		}
		return $lastPaid >= $startDate && $lastPaid <= $endDate;
	}

	/**
	 * Get annual overview of bills showing which months each bill occurs
	 *
	 * @param string $userId User ID
	 * @param int $year Year to generate overview for
	 * @param bool $includeTransfers Include transfer bills
	 * @param string $billStatus 'active', 'inactive', or 'all'
	 * @param int|null $accountId Filter by account ID (source or destination)
	 * @param bool $includeBudgets Add the budgets put in the calendar as estimated spending (#459)
	 * @return array Bills with monthly occurrences and totals
	 */
	public function getAnnualOverview(string $userId, int $year, bool $includeTransfers = false, string $billStatus = 'active', ?int $accountId = null, bool $includeBudgets = false): array {
		// Build currency map for conversion. The same list finds the picked
		// account below, so an id the user cannot see finds nothing.
		$accounts = $this->accountMapper->findAll($userId);
		$currencyMap = $this->currencyMapFor($accounts);
		$baseCurrency = $this->currencyConversion->getBaseCurrency($userId);

		$everyRow = [];
		[$billsData, $monthlyTotals] = $this->calendarRows($userId, $year, $includeTransfers, $billStatus, $accountId, $currencyMap, $baseCurrency, $everyRow);

		// With an account picked: its balance carried through the rest of
		// this year, from today's (#393), and through the years after it, each
		// from where the one before ends (#501). A past year is over.
		$accountSummary = null;
		$projection = null;
		$account = $accountId === null ? null : $this->accountAmong($accounts, $accountId);
		if ($account !== null) {
			// The user's today: a purchase dated it is already in the balance
			$balance = $this->transactionService->getBalanceAsOf($account->getId(), $this->today($userId));
			$accountSummary = [
				'id' => $account->getId(),
				'name' => $account->getName(),
				'currency' => $account->getCurrency() ?: $baseCurrency,
				'balance' => $balance,
			];
			$thisYear = (int)substr($this->today($userId), 0, 4);
			$opening = $balance;
			for ($y = $thisYear; $y <= min($year, $thisYear + self::MAX_PROJECTED_YEARS); $y++) {
				// The money moves whatever the table is set to show, so a
				// view without transfers, or of inactive bills only, is
				// projected from every bill that is still live
				$projectionRows = ($y === $year && $includeTransfers && $billStatus !== 'inactive')
					? $billsData
					: $this->calendarRows($userId, $y, true, 'active', $accountId, $currencyMap, $baseCurrency, $everyRow)[0];
				$throughYear = $this->projectBalance($userId, $projectionRows, $account, $opening, $y);
				if ($y === $year) {
					$projection = $throughYear;
					if ($y > $thisYear) {
						$accountSummary['openingBalance'] = $opening;
					}
				}
				$opening = (float)$throughYear['balance'][12];
			}
		}

		$rows = $this->groupOneTimeBillsByName($billsData);
		// Budgets have no account, so a single account's calendar has none,
		// and an estimate is never an inactive bill
		if ($includeBudgets && $accountId === null && $billStatus !== 'inactive') {
			[$budgetRows, $monthlyTotals] = $this->budgetCalendarRows($userId, $year, $monthlyTotals);
			$rows = array_merge($rows, $budgetRows);
		}

		return [
			'year' => $year,
			'bills' => $rows,
			'monthlyTotals' => $monthlyTotals,
			'baseCurrency' => $baseCurrency,
			'account' => $accountSummary,
			'projectedBalance' => $projection['balance'] ?? null,
			'projectedFlows' => $projection['flows'] ?? null,
		];
	}

	/**
	 * The budgets put in the calendar (#459), a row each, after the bills:
	 * the budget's share of every month of the year as an estimate of what
	 * will be spent (BudgetCalendarEstimates), added to the monthly totals.
	 * A row carries no payments, so every month shows its expected amount.
	 *
	 * @param array<int, float> $monthlyTotals
	 * @return array{0: array[], 1: array<int, float>} the rows, the monthly totals with them
	 */
	private function budgetCalendarRows(string $userId, int $year, array $monthlyTotals): array {
		if ($this->budgetEstimates === null) {
			return [[], $monthlyTotals];
		}
		$months = array_map(static fn (int $m): string => sprintf('%04d-%02d', $year, $m), range(1, 12));
		$estimates = $this->budgetEstimates->forMonths($userId, $months);
		$rows = [];
		foreach ($estimates['rows'] as $estimate) {
			$category = $estimate['category'];
			$occurrences = array_fill(1, 12, false);
			$expected = [];
			foreach ($estimate['amounts'] as $month => $amount) {
				$m = (int)substr($month, 5, 2);
				$occurrences[$m] = true;
				$expected[$m] = MoneyCalculator::toFloat($amount);
				$monthlyTotals[$m] = self::sumOf($monthlyTotals[$m], $expected[$m]);
			}
			// The Amount and Frequency columns show the budget as set, the
			// year's last; a budget changed during the year leaves them blank
			// as a row of invoices of different amounts does
			$budgets = array_values($estimate['budgets']);
			$last = end($budgets);
			if ($last === false) {
				continue;
			}
			[$amount, $period] = $last;
			$rows[] = [
				'id' => null,
				'isBudget' => true,
				'name' => $category->getName(),
				'amount' => $amount,
				'currency' => $estimates['currency'],
				'frequency' => $period,
				'mixedAmounts' => count(array_unique(array_map(static fn (array $b): string => $b[0] . '/' . $b[1], $budgets))) > 1,
				'categoryId' => $category->getId(),
				'accountId' => null,
				'isActive' => true,
				'isTransfer' => false,
				'destinationAccountId' => null,
				'lastPaidDate' => null,
				'nextDueDate' => null,
				'occurrences' => $occurrences,
				'paidMonths' => [],
				'paidAmounts' => [],
				'paidDetails' => [],
				'paidMoreThanOnce' => [],
				'paidElsewhere' => [],
				'unrecordedMonths' => [],
				'expectedAmounts' => $expected,
				'owedAmounts' => [],
				'inTotals' => true,
			];
		}
		return [$rows, $monthlyTotals];
	}

	/**
	 * The calendar's rows, one per bill with anything in the year, and what
	 * each month comes to in the base currency.
	 *
	 * @param array<int, string|null> $currencyMap account id => currency code
	 * @param array<int, \OCA\Budget\Db\Transaction[]> $everyRow bill id => the rows read beyond the year so
	 *                                                           far, from where Mark Paid looks; kept between the passes over the bills
	 * @return array{0: array[], 1: array<int, float>} ungrouped rows, monthly totals
	 */
	private function calendarRows(string $userId, int $year, bool $includeTransfers, string $billStatus, ?int $accountId, array $currencyMap, string $baseCurrency, array &$everyRow = []): array {
		// Determine which bills to fetch based on status
		$bills = [];
		if ($billStatus === 'active') {
			$isActive = true;
		} elseif ($billStatus === 'inactive') {
			$isActive = false;
		} else {
			$isActive = null; // All bills
		}

		// Fetch bills with type filter. "Active" fetches everything and is
		// narrowed below, because a bill that is inactive now but was paid
		// this year - a one-time bill deactivates itself on payment - still
		// belongs in the year's picture (#375).
		$fetchActive = $billStatus === 'active' ? null : $isActive;
		if ($includeTransfers) {
			$bills = $this->mapper->findByType($userId, null, $fetchActive);
		} else {
			$bills = $this->mapper->findByType($userId, false, $fetchActive);
		}

		// Filter by account if specified (match source or destination account)
		if ($accountId !== null) {
			$bills = array_filter($bills, function ($bill) use ($accountId) {
				return $bill->getAccountId() === $accountId
					|| $bill->getDestinationAccountId() === $accountId;
			});
		}

		// What was actually paid this year, per bill. The cells used to be
		// guessed from last_paid_date - every month up to it counted as paid,
		// so a bill first paid in September showed January to August paid
		// too - and a one-time bill fell out of the calendar the moment it
		// was paid (#375). Only the debit leg counts: a transfer bill's
		// credit leg is the same payment arriving, not a second one. Every
		// leg is kept for the bill's own rows, which Mark Paid looks among.
		$paymentsByBill = [];
		$paymentRowsByBill = [];
		$rowsByBill = [];
		$billIds = array_map(fn (Bill $bill) => $bill->getId(), $bills);
		foreach ($this->transactionService->findBillPaymentsInYear($billIds, $year) as $payment) {
			$billId = (int)$payment->getBillId();
			$rowsByBill[$billId][] = $payment;
			if (($payment->getType() ?? 'debit') !== 'debit') {
				continue;
			}
			$paymentRowsByBill[$billId][] = $payment;
			$paymentsByBill[$billId][] = [
				'date' => $payment->getDate(),
				'amount' => (float)$payment->getAmount(),
			];
		}

		if ($billStatus === 'active') {
			$today = $this->today($userId);
			$bills = array_filter($bills, fn (Bill $bill) => $bill->getIsActive()
				|| isset($paymentsByBill[$bill->getId()])
				|| $this->settledInYear($bill, $year, $today));
		}
		$currencyMap = $this->withAccountsOf($currencyMap, array_map(fn (Bill $bill) => $bill->getAccountId(), $bills));

		// The rows of the bills due around the year, one query for them all:
		// the payment Mark Paid would use for the date such a bill is due on
		// can be the other year's (see dueAroundYear()). Only from where Mark
		// Paid starts looking, the earliest of them: every row of every bill
		// was years of history read to find one payment. Read once for both
		// passes over the bills (the projection's is the second).
		$unread = [];
		$from = null;
		foreach ($bills as $bill) {
			$billId = (int)$bill->getId();
			if ($this->dueAroundYear($bill, $year) && !array_key_exists($billId, $everyRow)) {
				$unread[] = $billId;
				$since = $this->pendingRowsFrom($bill);
				$from = ($from === null || $since < $from) ? $since : $from;
			}
		}
		if ($unread !== []) {
			foreach ($unread as $billId) {
				$everyRow[$billId] = [];
			}
			foreach ($this->transactionService->findRecordedBillTransactions($unread, $from) as $row) {
				$everyRow[(int)$row->getBillId()][] = $row;
			}
		}

		// Calculate monthly occurrences for each bill
		$billsData = [];
		$monthlyTotals = array_fill(1, 12, 0.0);

		foreach ($bills as $bill) {
			$datesByMonth = $this->occurrencesInYear($bill, $year);
			$occurrences = array_fill(1, 12, false);
			foreach (array_keys($datesByMonth) as $month) {
				$occurrences[$month] = true;
			}
			// The payment Mark Paid would use for the date a recurring bill is
			// due on, from the same rows: the owner's view, so anyone's account
			$pending = null;
			$paidElsewhere = [];
			$outOfSight = false;
			$nextDue = $bill->getNextDueDate();
			if ($bill->getFrequency() !== 'one-time') {
				$billId = (int)$bill->getId();
				$row = $this->pendingPaymentAmong($bill, $this->dueAroundYear($bill, $year) ? ($everyRow[$billId] ?? []) : ($rowsByBill[$billId] ?? []));
				foreach ($paymentRowsByBill[$billId] ?? [] as $index => $payment) {
					if ($row !== null && (int)$payment->getId() === (int)$row->getId()) {
						$pending = $index;
						break;
					}
				}
				// Paid in the other year, a date of this one is neither owed
				// nor counted again: 5 January paid on 28 December was owed
				// in January as well, and counted in both years (#399). Its
				// cell names the payment. The date is taken all the same, so
				// a row of this year near it is its second payment.
				// Whichever year the date is in, a payment of this year can be
				// its second, and must find it (#399)
				$outOfSight = $row !== null && $pending === null && (int)substr((string)$row->getDate(), 0, 4) !== $year;
				$month = ($nextDue === null || $nextDue === '') ? 0 : (int)substr($nextDue, 5, 2);
				if ($outOfSight
					&& (int)substr((string)$nextDue, 0, 4) === $year
					&& in_array(substr((string)$nextDue, 0, 10), $datesByMonth[$month] ?? [], true)) {
					$paidElsewhere[$month][] = ['date' => $row->getDate(), 'amount' => (float)$row->getAmount(), 'due' => substr((string)$nextDue, 0, 10)];
				}
			}
			[$occurrences, $paidMonths, $paidAmounts, $unrecordedMonths, $paidDetails, $paidMoreThanOnce] = $this->attributePayments(
				$occurrences,
				$bill,
				$paymentsByBill[$bill->getId()] ?? [],
				$year,
				$pending,
				$outOfSight
			);

			// A bill with nothing in this year - created after its only date
			// came round, or started next year - has no cell to draw, and an
			// empty row says nothing (#333)
			if (array_filter($occurrences) === []) {
				continue;
			}

			$billCurrency = ($bill->getAccountId() !== null && isset($currencyMap[$bill->getAccountId()]))
				? $currencyMap[$bill->getAccountId()]
				: $baseCurrency;

			// What each month is expected to cost, one amount per date the
			// bill falls on (a weekly bill pays four or five times a month),
			// and what of it is still owed: the dates from the bill's next
			// due date on, which the projection counts
			$amount = (float)$bill->getAmount();
			$expectedAmounts = [];
			foreach (array_keys(array_filter($occurrences)) as $month) {
				$expectedAmounts[$month] = $amount * max(1, count($datesByMonth[$month] ?? []));
			}
			$owedAmounts = [];
			if ($bill->getIsActive() && $nextDue !== null && $nextDue !== '') {
				// A date a payment paid is paid, not owed as well: one linked
				// to the bill before Mark Paid showed as both, 200 for one 100
				// invoice, or a monthly premium counted in two months (#399)
				$paidDates = array_column(array_merge(...array_values($paidDetails), ...array_values($paidElsewhere)), 'due');
				foreach ($datesByMonth as $month => $dates) {
					$owed = count(array_filter($dates, fn (string $d): bool => $d >= $nextDue && !in_array($d, $paidDates, true)));
					if ($owed > 0) {
						$owedAmounts[$month] = $amount * $owed;
					}
				}
			}

			$billData = [
				'id' => $bill->getId(),
				'name' => $bill->getName(),
				'amount' => $bill->getAmount(),
				'currency' => $billCurrency,
				'frequency' => $bill->getFrequency(),
				'categoryId' => $bill->getCategoryId(),
				'accountId' => $bill->getAccountId(),
				'isActive' => $bill->getIsActive(),
				'isTransfer' => $bill->getIsTransfer() ?? false,
				'destinationAccountId' => $bill->getDestinationAccountId(),
				'lastPaidDate' => $bill->getLastPaidDate(),
				'nextDueDate' => $bill->getNextDueDate(),
				'occurrences' => $occurrences, // Array with month numbers as keys
				// Months whose occurrence has a recorded payment, and what was
				// actually paid in each - the expected amount stands in for
				// the months still to come (#375)
				'paidMonths' => $paidMonths,
				'paidAmounts' => $paidAmounts,
				// The payments behind each paid month, each with the date it
				// paid, so a cell can say what it holds: two payments for one
				// invoice read as one large amount (#399)
				'paidDetails' => $paidDetails,
				// Months with a date paid more than once, and the most
				// payments one of its dates got
				'paidMoreThanOnce' => $paidMoreThanOnce,
				// A date of the year paid by a payment of the other year, by
				// month, as paidDetails lists payments: paid, so not owed, and
				// counted where the money went out, not here
				'paidElsewhere' => $paidElsewhere,
				// Occurrences the bill has moved past without a recorded
				// payment - marked paid with no transaction, or skipped. Not
				// paid, but not owed either, so they must not read as due (#333)
				'unrecordedMonths' => $unrecordedMonths,
				// What each occurring month is expected to cost. One per month
				// so that one-time bills sharing a name can be shown as one
				// row without losing each invoice's own amount (#375)
				'expectedAmounts' => $expectedAmounts,
				'owedAmounts' => $owedAmounts,
				// A transfer into the picked account is money arriving, not a
				// bill it pays: it stays in the table, but adding it to the
				// monthly totals gave a savings account a bill the size of
				// every transfer it receives. The projected balance counts it
				// as money in.
				'inTotals' => !($accountId !== null && ($bill->getIsTransfer() ?? false)
					&& $bill->getDestinationAccountId() === $accountId && $bill->getAccountId() !== $accountId),
			];

			$billsData[] = $billData;
			if (!$billData['inTotals']) {
				continue;
			}

			// Monthly totals: what was paid plus what is still owed. A month
			// the bill moved past with nothing recorded is neither, and adding
			// its amount counted money that never left the account (#399). A
			// month with nothing known either way (an active bill with no
			// next due date) counts what it is expected to cost.
			foreach ($occurrences as $month => $occurs) {
				if (!$occurs) {
					continue;
				}
				if (isset($paidAmounts[$month]) || isset($owedAmounts[$month])) {
					$total = self::sumOf($paidAmounts[$month] ?? 0.0, $owedAmounts[$month] ?? 0.0);
				} elseif (in_array($month, $unrecordedMonths, true) || isset($paidElsewhere[$month])) {
					continue;
				} else {
					$total = $expectedAmounts[$month] ?? $amount;
				}
				$monthlyTotals[$month] = self::sumOf($monthlyTotals[$month], $this->convertToBase($total, $billCurrency, $baseCurrency, $userId));
			}
		}

		return [$billsData, $monthlyTotals];
	}

	/**
	 * Whether an inactive bill went through one of this year's dates by
	 * today. Marked paid without a transaction, it left nothing for the
	 * calendar to find, so Active Only dropped an invoice settled this year
	 * (#399). A bill never marked paid went through none. A recurring bill
	 * last paid before the year began had stopped by then, whatever its
	 * schedule says; its dates this year run only as far as it went
	 * (stoppedOn()). A one-time bill belongs to the year of its date,
	 * whenever it was paid.
	 */
	private function settledInYear(Bill $bill, int $year, string $today): bool {
		$lastPaid = $bill->getLastPaidDate();
		if ($lastPaid === null || $lastPaid === '') {
			return false;
		}
		if ($bill->getFrequency() !== 'one-time' && $lastPaid < sprintf('%04d-01-01', $year)) {
			return false;
		}
		$dates = array_merge(...array_values($this->occurrencesInYear($bill, $year)));
		return $dates !== [] && $dates[0] <= $today;
	}

	/**
	 * Whether an active recurring bill is due in the year, the one before or
	 * the one after. The payment Mark Paid would use for that date may be
	 * dated in another year than the date, out of sight of the year's rows:
	 * a bill due on 5 January and paid on 28 December was still owed in
	 * January's calendar, and one due on 10 December and paid on 5 January
	 * was owed in December's (#399). Mark Paid puts no bound on how late
	 * the payment may be, so neither can a window around 1 January.
	 */
	private function dueAroundYear(Bill $bill, int $year): bool {
		$due = $bill->getNextDueDate();
		if (!$bill->getIsActive() || $due === null || $due === '' || $bill->getFrequency() === 'one-time') {
			return false;
		}
		return abs((int)substr($due, 0, 4) - $year) <= 1;
	}

	/** The start of the due window before the date the bill is due on (pendingPaymentAmong()) */
	private function dueWindowStart(Bill $bill): string {
		return (new \DateTimeImmutable((string)$bill->getNextDueDate()))
			->modify('-' . $this->dueDateToleranceDays($bill->getFrequency()) . ' days')->format('Y-m-d');
	}

	/**
	 * The first day a row of a recurring bill can be the payment Mark Paid
	 * would use for the date it is due on: the due window's start, or the
	 * day after it was last paid if later (pendingPaymentAmong())
	 */
	private function pendingRowsFrom(Bill $bill): string {
		$from = $this->dueWindowStart($bill);
		$lastPaid = $bill->getLastPaidDate();
		if ($lastPaid !== null && $lastPaid !== '') {
			$after = (new \DateTimeImmutable(substr($lastPaid, 0, 10)))->modify('+1 day')->format('Y-m-d');
			$from = max($from, $after);
		}
		return $from;
	}

	/** @param Account[] $accounts */
	private function accountAmong(array $accounts, int $accountId): ?Account {
		foreach ($accounts as $account) {
			if ($account->getId() === $accountId) {
				return $account;
			}
		}
		return null;
	}

	/**
	 * The account's running balance through the rest of this year, or the
	 * whole of a later one: bills out, transfers and recurring income in,
	 * carried month to month (#393).
	 *
	 * @param array[] $billsData ungrouped calendar rows
	 * @return array{balance: array<int, float|null>, flows: array<int, array{bills: float, transfersIn: float, income: float}|null>}
	 */
	private function projectBalance(string $userId, array $billsData, Account $account, float $balance, int $year): array {
		$scale = Currency::decimalsFor($account->getCurrency());
		$today = $this->today($userId);
		$projector = new BalanceProjector($this->frequencyCalculator);
		$incomes = $this->incomeMapper?->findActive($userId) ?? [];
		// Scheduled pension contributions paid from the account come out of it
		// like a bill nobody has paid yet
		$pensionDebits = $this->pensionRecurringService?->upcomingDebitsByMonth($account->getId(), $today, $year) ?? [];
		if ($pensionDebits !== []) {
			$billsData[] = [
				'accountId' => $account->getId(),
				'isTransfer' => false,
				'destinationAccountId' => null,
				'paidMonths' => [],
				'unrecordedMonths' => [],
				'expectedAmounts' => $pensionDebits,
			];
		}
		return $projector->project(
			$billsData,
			$account->getId(),
			$balance,
			$projector->incomeByMonth($incomes, $account->getId(), $today, $scale, $year),
			$year > (int)substr($today, 0, 4) ? 1 : (int)substr($today, 5, 2),
			$scale
		);
	}

	/**
	 * Fold one-time bills that share a name into a single calendar row.
	 *
	 * Every invoice from the same vendor is its own one-time bill, and once
	 * paid ones stay in the year's calendar (#375) a garage that sent three
	 * invoices showed as three rows with the same name, one cell each. One
	 * row with a cell per invoice reads the way the recurring rows do. Each
	 * month keeps its own expected and paid amount; two invoices in one
	 * month add up and their payments are listed together, and the month
	 * counts as paid more than once only when one of them was. Recurring
	 * bills are left alone.
	 *
	 * The row keeps the first invoice's amount, and says with mixedAmounts
	 * when the others' differ: the export printed that one amount for all of
	 * them (#399).
	 *
	 * @param array<int, array<string, mixed>> $rows
	 * @return array<int, array<string, mixed>>
	 */
	private function groupOneTimeBillsByName(array $rows): array {
		$grouped = [];
		$byName = [];
		foreach ($rows as $row) {
			if (($row['frequency'] ?? '') !== 'one-time') {
				$grouped[] = $row;
				continue;
			}
			$key = mb_strtolower(trim((string)$row['name'])) . '|' . ($row['currency'] ?? '');
			$row['unrecordedMonths'] = $row['unrecordedMonths'] ?? [];
			$row['paidDetails'] = $row['paidDetails'] ?? [];
			$row['paidMoreThanOnce'] = $row['paidMoreThanOnce'] ?? [];
			if (!isset($byName[$key])) {
				$row['billIds'] = [$row['id']];
				$byName[$key] = count($grouped);
				$grouped[] = $row;
				continue;
			}
			$index = $byName[$key];
			$grouped[$index]['billIds'][] = $row['id'];
			if (MoneyCalculator::compare((float)$grouped[$index]['amount'], (float)$row['amount'], Currency::decimalsFor($row['currency'] ?? null)) !== 0) {
				$grouped[$index]['mixedAmounts'] = true;
			}
			$grouped[$index]['isActive'] = $grouped[$index]['isActive'] || $row['isActive'];
			$grouped[$index]['inTotals'] = ($grouped[$index]['inTotals'] ?? true) !== false || ($row['inTotals'] ?? true) !== false;
			foreach ($row['occurrences'] as $month => $occurs) {
				if ($occurs) {
					$grouped[$index]['occurrences'][$month] = true;
				}
			}
			$unrecorded = array_unique(array_merge($grouped[$index]['unrecordedMonths'], $row['unrecordedMonths']));
			sort($unrecorded);
			$grouped[$index]['unrecordedMonths'] = array_values($unrecorded);
			foreach ($row['expectedAmounts'] as $month => $amount) {
				$grouped[$index]['expectedAmounts'][$month] = self::sumOf($grouped[$index]['expectedAmounts'][$month] ?? 0.0, $amount);
			}
			foreach ($row['owedAmounts'] ?? [] as $month => $amount) {
				$grouped[$index]['owedAmounts'][$month] = self::sumOf($grouped[$index]['owedAmounts'][$month] ?? 0.0, $amount);
			}
			foreach ($row['paidAmounts'] as $month => $amount) {
				$grouped[$index]['paidAmounts'][$month] = self::sumOf($grouped[$index]['paidAmounts'][$month] ?? 0.0, $amount);
			}
			$times = $grouped[$index]['paidMoreThanOnce'];
			foreach ($row['paidMoreThanOnce'] as $month => $count) {
				$times[$month] = max($times[$month] ?? 0, $count);
			}
			ksort($times);
			$grouped[$index]['paidMoreThanOnce'] = $times;
			$details = $grouped[$index]['paidDetails'] ?? [];
			foreach ($row['paidDetails'] as $month => $payments) {
				$details[$month] = array_merge($details[$month] ?? [], $payments);
				usort($details[$month], fn (array $a, array $b): int => strcmp($a['date'], $b['date']));
			}
			ksort($details);
			$grouped[$index]['paidDetails'] = $details;
			ksort($grouped[$index]['paidAmounts']);
			ksort($grouped[$index]['expectedAmounts']);
			$grouped[$index]['paidMonths'] = array_keys($grouped[$index]['paidAmounts']);
		}

		return $grouped;
	}

	/** How far a payment may sit from an occurrence's due date and still be that occurrence's. */
	private const PAYMENT_MATCH_WINDOW_DAYS = 45;

	/**
	 * Match a year's payments to the schedule's occurrences, by date - and
	 * never ahead of the bill itself.
	 *
	 * The bill already knows which occurrences are done: marking one paid
	 * advances next_due_date by a cycle, so every occurrence due before that
	 * date is closed and everything from it on is still owed. Payments are
	 * only ever placed on closed occurrences. Without that boundary a user
	 * who pays each cycle a few days before the next one is due - or pays
	 * one twice - had the row shift a month forward, and the calendar showed
	 * September paid while the Bills page showed the same occurrence as
	 * upcoming (#375).
	 *
	 * The one exception is the payment Mark Paid would use for the date the
	 * bill is due on ($pending, from pendingPaymentAmong()): it pays that
	 * date. Linked to the bill before Mark Paid, it had no date to go to and
	 * became a second payment of the date before, while the date it paid
	 * stayed owed and Monthly Totals counted it twice (#399). The date is
	 * then closed like the rest, so another payment near it is its double,
	 * never its payment. So it is when that payment is the other year's
	 * ($paidElsewhere): it is out of sight, but the date is paid all the
	 * same.
	 *
	 * Within the closed occurrences each one first takes the payment nearest
	 * its own date, the closest pairs first, so a payment only goes to an
	 * occurrence further away when its own has a nearer one. Matched one
	 * payment at a time in date order, the second of two payments at the end
	 * of August took September's place, September's own payment took
	 * October's, and a bill paid twice in August read as paid ahead (#399).
	 * Each date the bill falls on is an occurrence, so a weekly bill's last
	 * payments in January stay January's rather than going to February's
	 * first week. A payment left over (paid twice) adds to the nearest closed
	 * occurrence, so it shows as the larger amount rather than as a month that
	 * was never paid; a payment with no closed occurrence anywhere near it
	 * becomes an extra paid month, provided that month is itself before the
	 * next due date.
	 *
	 * A bill with a single date in the year (one-time, yearly) used to take
	 * every payment, whenever it was made (#375). A monthly bill switched to
	 * One-Time then put its whole history into the one-time month, drawn as
	 * September paid nine times, and an invoice paid a second time weeks
	 * later read as paid twice (#399). Its date now takes the payments made
	 * within its due window (dueDateToleranceDays()), a double payment
	 * included. With none that close it takes the nearest payment that can
	 * have paid it, however early or late: any, once the bill has moved past
	 * the date; for a one-time bill still due, one made since it was last
	 * marked paid. So a final invoice switched to One-Time stays due, the
	 * old schedule's payments staying put, while an invoice paid weeks early
	 * and linked to it is paid. Every other payment is a paid month of its
	 * own, the month it was made, and never a second payment of anything.
	 * It paid no date, except a one-time bill's made after the date: the
	 * invoice paid again, which the tooltip names (#399). One made before
	 * it paid another schedule (a monthly bill switched to One-Time), and a
	 * yearly bill's date has its own year to be paid in. That schedule
	 * isn't stored, so payments before the date made in one month within
	 * OneTimeSettlement::BESIDE_DAYS of each other count as one of its dates
	 * paid twice: the switch lost the marker of an August paid on the 29th
	 * and the 30th (#399). Instalments a week or more apart stay apart.
	 *
	 * A recurring bill's single date that it still owes takes no payment but
	 * Mark Paid's. It took every payment (#375), so a yearly premium paid
	 * weeks before its due window and linked to it read as paying the date,
	 * beside the amount still owed (#399). Every other payment is a paid
	 * month of its own, whichever month.
	 *
	 * The year's dates have neighbours outside it. A payment nearer the
	 * bill's last date of the year before, or its first of the year after,
	 * than to any date of this year paid that date: late for December, or
	 * early for January. It stays in the month the money went out, but it is
	 * no second payment for a date of this year, which it was taken for every
	 * January a bill was paid a few days late (#399). Only when that date is
	 * its nearest: the other year's own payment is out of sight, so the date
	 * would otherwise take a genuine second payment made near it.
	 *
	 * A closed occurrence that ends up with no payment is reported too. The
	 * bill was marked paid with "Don't create any transaction", or the
	 * occurrence was skipped: either way the bill has moved past it, so it is
	 * neither paid nor owed, and drawing it as due - which is what a cell
	 * without a payment used to mean - had a yearly premium paid in
	 * February still showing as outstanding in September (#333).
	 *
	 * Returns the occurrences (with the extra months), the paid months, the
	 * amount paid in each, the months the bill has moved past with no payment
	 * recorded, the payments behind each paid month in date order with the
	 * date each one paid (null for one that paid none), and for each
	 * month with a date paid more than once, the most payments one date got.
	 *
	 * @param array<int, bool> $occurrences month => occurs, 1..12
	 * @param array<int, array{date: string, amount: float}> $payments in date order
	 * @param int|null $pending the payment (key in $payments) Mark Paid would use for the date the bill is due on
	 * @param bool $paidElsewhere whether Mark Paid's payment for that date is the other year's, so not among $payments
	 * @return array{0: array<int, bool>, 1: int[], 2: array<int, float>, 3: int[], 4: array<int, list<array{date: string, amount: float, due: ?string}>>, 5: array<int, int>}
	 */
	private function attributePayments(array $occurrences, Bill $bill, array $payments, int $year, ?int $pending = null, bool $paidElsewhere = false): array {
		$dayOf = fn (string $date): int => intdiv((new \DateTimeImmutable($date, new \DateTimeZone('UTC')))->getTimestamp(), 86400);

		// Each date the bill falls on in an occurring month, as [month, date,
		// day number], in date order, between the bill's last date of the
		// year before and its first of the year after, which have no month
		$scheduled = $this->occurrencesInYear($bill, $year);
		$before = array_merge(...array_values($this->occurrencesInYear($bill, $year - 1)));
		$after = array_merge(...array_values($this->occurrencesInYear($bill, $year + 1)));
		$slots = [];
		$last = end($before);
		if ($last !== false) {
			$slots[] = [null, $last, $dayOf($last)];
		}
		$own = [];
		foreach (array_keys(array_filter($occurrences)) as $month) {
			foreach ($scheduled[$month] ?? [$this->occurrenceDate($bill, $year, $month)] as $date) {
				$own[] = count($slots);
				$slots[] = [$month, $date, $dayOf($date)];
			}
		}
		if ($after !== []) {
			$slots[] = [null, $after[0], $dayOf($after[0])];
		}
		// A recurring schedule that began this year had nothing due before
		// its first date
		$begins = ($before === [] && $own !== [] && $bill->getFrequency() !== 'one-time') ? $slots[$own[0]][1] : null;

		// Occurrences the bill itself still counts as owed are never paid
		// targets. An inactive bill (ended, or a one-time bill after its
		// payment) has nothing owed, so all of its occurrences are closed.
		$nextDue = $bill->getNextDueDate();
		$boundary = ($bill->getIsActive() && $nextDue !== null && $nextDue !== '' && $bill->getFrequency() !== 'one-time')
			? (new \DateTimeImmutable($nextDue))->format('Y-m-d')
			: null;
		// Due on an earlier date of the other year than its neighbour here,
		// and paid: that date has no slot, and a payment of this year for it
		// was in neither year (12 December paid on 2 January, with 19 and
		// 26 December still owed, #399). It gets one, in date order.
		if ($boundary !== null && (($pending !== null && isset($payments[$pending])) || $paidElsewhere)
			&& (int)substr($boundary, 0, 4) !== $year && !in_array($boundary, array_column($slots, 1), true)) {
			$at = 0;
			while ($at < count($slots) && $slots[$at][1] < $boundary) {
				$at++;
			}
			array_splice($slots, $at, 0, [[null, $boundary, $dayOf($boundary)]]);
			$own = array_map(fn (int $slot): int => $slot >= $at ? $slot + 1 : $slot, $own);
		}
		$isClosed = fn (int $slot): bool => $boundary === null || $slots[$slot][1] < $boundary;
		$closedSlots = array_values(array_filter($own, $isClosed));

		// What the bill has definitely moved past. An inactive bill owes
		// nothing; an active one-time bill owes its only occurrence, and an
		// active recurring bill owes everything from next_due_date on. Kept
		// apart from $closedSlots, which is deliberately wider for an active
		// one-time bill so that a payment made for it before it was marked
		// paid (one linked to it) still lands on its date.
		if (!$bill->getIsActive()) {
			$settledSlots = $own;
		} elseif ($boundary === null) {
			$settledSlots = [];
		} else {
			$settledSlots = $closedSlots;
		}

		// The date the bill is due on takes the payment Mark Paid would use
		// for it, whichever year's that date is (a January date paid in
		// December). Paid, it is closed to the rest like any date before it.
		// Paid in the other year ($paidElsewhere), it is taken just the same,
		// by a payment out of sight: one made near it in this year is its
		// double. Left open, such a payment had no date to go to and was in
		// neither year's totals (#399).
		$pendingSlot = null;
		if ((($pending !== null && isset($payments[$pending])) || $paidElsewhere) && $boundary !== null) {
			foreach ($slots as $slot => [, $date]) {
				if ($date === $boundary) {
					$pendingSlot = $slot;
					break;
				}
			}
		}
		if ($pendingSlot !== null) {
			$isClosed = fn (int $slot): bool => $slot === $pendingSlot || $slots[$slot][1] < $boundary;
			if (in_array($pendingSlot, $own, true)) {
				// Last in date order, as it is the latest of them
				$closedSlots[] = $pendingSlot;
			}
		}

		$paidOn = array_map(fn (array $payment) => new \DateTimeImmutable($payment['date']), $payments);
		$paidDay = array_map(fn (array $payment) => $dayOf($payment['date']), $payments);
		$nearest = function (int $payment, array $candidates, ?int $window) use ($slots, $paidDay): ?int {
			$best = null;
			foreach ($candidates as $slot) {
				$apart = abs($paidDay[$payment] - $slots[$slot][2]);
				// Nearest wins; on a tie the earlier date (a late payment)
				if (($window === null || $apart <= $window) && ($best === null || $apart < $best[0])) {
					$best = [$apart, $slot];
				}
			}
			return $best[1] ?? null;
		};

		$slotOf = [];   // payment => slot it paid
		$monthOf = [];  // payment => an extra month of its own
		// payment => the date of a single-date bill it didn't pay, so never a
		// second payment: null, or the one-time date it was made after (#399)
		$alone = [];
		if ($pending !== null && $pendingSlot !== null) {
			$slotOf[$pending] = $pendingSlot;
		}

		// Paid late for the year before's last date, or early for the year
		// after's first: nearer that date than to any of this year's
		foreach (array_keys($payments) as $payment) {
			if (isset($slotOf[$payment])) {
				continue;
			}
			$slot = $nearest($payment, array_keys($slots), self::PAYMENT_MATCH_WINDOW_DAYS);
			if ($slot !== null && $slots[$slot][0] === null && $isClosed($slot)) {
				$slotOf[$payment] = $slot;
			}
		}

		// A single date in the year: it takes the payments within its due
		// window, or with none that close the nearest one that can have paid
		// it, on a tie the earlier. The rest are months of their own.
		$single = (count($own) === 1 && $isClosed($own[0])) ? $own[0] : null;
		if ($single !== null) {
			$open = array_values(array_filter(array_keys($payments), fn (int $payment): bool => !isset($slotOf[$payment])));
			$apart = fn (int $payment): int => abs($paidDay[$payment] - $slots[$single][2]);
			$window = $this->dueDateToleranceDays($bill->getFrequency());
			$onDate = array_values(array_filter($open, fn (int $payment): bool => $apart($payment) <= $window));
			// Any payment, once the bill has moved past the date. A one-time
			// bill still due can only have been paid by one made since it was
			// last marked paid: those from before paid its old schedule.
			$lastPaid = $bill->getLastPaidDate();
			$since = ($lastPaid === null || $lastPaid === '') ? null : substr($lastPaid, 0, 10);
			$candidates = (in_array($single, $settledSlots, true) || $since === null)
				? $open
				: array_values(array_filter($open, fn (int $payment): bool => $paidOn[$payment]->format('Y-m-d') > $since));
			// Nor one from before a schedule that began this year: it paid
			// none of its dates (a payment linked from an earlier bill)
			if ($begins !== null) {
				$candidates = array_values(array_filter($candidates, fn (int $payment): bool => $paidOn[$payment]->format('Y-m-d') >= $begins));
			}
			// The date the bill is due on has Mark Paid's payment already
			if ($onDate === [] && $candidates !== [] && $single !== $pendingSlot) {
				$best = $candidates[0];
				foreach ($candidates as $payment) {
					if ($apart($payment) < $apart($best)) {
						$best = $payment;
					}
				}
				$onDate = [$best];
			}
			// A one-time invoice paid again after its date: the payment stays
			// in its month, but names the date it paid a second time. Its
			// tooltip read like an ordinary payment of that month (#399).
			$againAfter = $bill->getFrequency() === 'one-time' ? $slots[$single][1] : null;
			foreach ($open as $payment) {
				$month = (int)$paidOn[$payment]->format('n');
				if (in_array($payment, $onDate, true)) {
					$slotOf[$payment] = $single;
				} elseif ($single === $pendingSlot || $boundary === null || $this->occurrenceDate($bill, $year, $month) < $boundary) {
					// The date Mark Paid's payment pays, in this year or the
					// other, owes nothing more: a payment outside its due
					// window is a month of its own. March's went to a January
					// paid in December as its second payment (#399).
					$monthOf[$payment] = $month;
					$alone[$payment] = ($againAfter !== null && $paidOn[$payment]->format('Y-m-d') > $againAfter) ? $againAfter : null;
					$occurrences[$month] = true;
				} else {
					// A month the bill still owes can't hold it: it stays with the date
					$slotOf[$payment] = $single;
				}
			}
		}

		// Every closed occurrence and payment within reach of each other,
		// nearest first; on a tie the earlier occurrence, then the earlier
		// payment. Each pairing claims both.
		$pairs = [];
		foreach (array_keys($payments) as $payment) {
			if (isset($slotOf[$payment]) || isset($monthOf[$payment])) {
				continue;
			}
			foreach ($closedSlots as $slot) {
				$apart = abs($paidDay[$payment] - $slots[$slot][2]);
				if ($apart <= self::PAYMENT_MATCH_WINDOW_DAYS) {
					$pairs[] = [$apart, $slot, $payment];
				}
			}
		}
		sort($pairs);
		$claimed = $pendingSlot === null ? [] : [$pendingSlot => true];
		foreach ($pairs as [, $slot, $payment]) {
			if (!isset($slotOf[$payment]) && !isset($claimed[$slot])) {
				$slotOf[$payment] = $slot;
				$claimed[$slot] = true;
			}
		}

		// A recurring bill's only date this year, still owed and with no
		// payment Mark Paid would use: no payment pays it
		$owedSingle = count($own) === 1 && !$isClosed($own[0]);
		// What a payment left over can be the second payment of: the dates
		// closed this year, and the date the bill is due on when that is the
		// other year's. A second payment in January of a December date paid
		// in December had none, and was in neither year (#399).
		$doubleTargets = ($pendingSlot !== null && !in_array($pendingSlot, $closedSlots, true))
			? [...$closedSlots, $pendingSlot]
			: $closedSlots;
		foreach ($paidOn as $payment => $date) {
			if (isset($slotOf[$payment]) || isset($monthOf[$payment])) {
				continue;
			}
			// Paid twice: with the nearest closed occurrence. A payment from
			// before the schedule began paid none of its dates (one linked
			// from an earlier bill for the same thing), so it is no second
			// payment for the first of them (#399).
			if ($begins === null || $date->format('Y-m-d') >= $begins) {
				$slot = $nearest($payment, $doubleTargets, self::PAYMENT_MATCH_WINDOW_DAYS);
				if ($slot !== null) {
					$slotOf[$payment] = $slot;
					continue;
				}
			}
			// Real money with no occurrence near it, or from before the
			// schedule began: its own month, as long as the bill does not
			// still count that month as owed. A single-date bill's, whatever
			// the month: there is no other date to put it on.
			$month = (int)$date->format('n');
			if ($owedSingle) {
				$monthOf[$payment] = $month;
				$alone[$payment] = null;
				$occurrences[$month] = true;
			} elseif ($boundary === null || $this->occurrenceDate($bill, $year, $month) < $boundary) {
				$monthOf[$payment] = $month;
				$occurrences[$month] = true;
			} elseif (($slot = $nearest($payment, $doubleTargets, null)) !== null) {
				$slotOf[$payment] = $slot;
			}
			// else nothing the bill counts as paid to put it on
		}

		// A single-date bill's payments from before its date that paid no
		// date, made in one month within a few days of the first of them:
		// one date of a schedule the bill no longer has, paid twice. A
		// monthly bill switched to One-Time lost the marker of a month it
		// had paid twice (#399). Instalments a week apart stay apart.
		$besideKey = []; // payment => the key it shares with those beside it
		$singleDate = count($own) === 1 ? $slots[$own[0]][1] : null;
		if ($singleDate !== null) {
			$first = null;
			foreach (array_keys($payments) as $payment) {
				if (!isset($monthOf[$payment]) || !array_key_exists($payment, $alone) || $alone[$payment] !== null
					|| $paidOn[$payment]->format('Y-m-d') >= $singleDate) {
					continue;
				}
				if ($first === null || $monthOf[$first] !== $monthOf[$payment]
					|| $paidDay[$payment] - $paidDay[$first] > OneTimeSettlement::BESIDE_DAYS) {
					$first = $payment;
				}
				$besideKey[$payment] = 'beside' . $first;
			}
		}

		$paidAmounts = [];
		$paidDetails = [];
		$perDate = []; // month => what each date shown in it was paid, by how many payments
		// The other year's payment of the date counts towards it being paid twice
		if ($paidElsewhere && $pendingSlot !== null && $slots[$pendingSlot][0] !== null) {
			$perDate[$slots[$pendingSlot][0]][$pendingSlot] = 1;
		}
		$paidMoreThanOnce = [];
		foreach ($payments as $payment => $paid) {
			if (isset($slotOf[$payment])) {
				[$month, $due] = $slots[$slotOf[$payment]];
				$key = $slotOf[$payment];
				if ($month === null) {
					// The year before's or after's date: shown where the money went out
					$month = (int)$paidOn[$payment]->format('n');
					$occurrences[$month] = true;
				}
			} elseif (isset($monthOf[$payment])) {
				// Payments of a month with no date in it share one, except
				// those of a single-date bill, which paid nothing twice
				// unless they were made beside each other ($besideKey). One
				// that paid a one-time invoice again in the invoice's own
				// month counts with the date there, so the month reads as
				// paid twice.
				[$month, $due, $key] = array_key_exists($payment, $alone)
					? [$monthOf[$payment], $alone[$payment], $besideKey[$payment] ?? ('alone' . $payment)]
					: [$monthOf[$payment], null, 'month'];
				if ($due !== null && $single !== null && $slots[$single][0] === $month) {
					$key = $single;
				}
			} else {
				continue;
			}
			$paidAmounts[$month] = self::sumOf($paidAmounts[$month] ?? 0.0, $paid['amount']);
			$paidDetails[$month][] = ['date' => $paid['date'], 'amount' => $paid['amount'], 'due' => $due];
			$times = ($perDate[$month][$key] ?? 0) + 1;
			$perDate[$month][$key] = $times;
			if ($times > 1) {
				$paidMoreThanOnce[$month] = max($paidMoreThanOnce[$month] ?? 0, $times);
			}
		}
		ksort($paidAmounts);
		ksort($paidDetails);
		ksort($paidMoreThanOnce);

		$unrecorded = [];
		foreach ($settledSlots as $slot) {
			$month = $slots[$slot][0]; // always this year's: only those are settled
			if ($month !== null && !isset($paidAmounts[$month])) {
				$unrecorded[$month] = true;
			}
		}

		return [$occurrences, array_keys($paidAmounts), $paidAmounts, array_keys($unrecorded), $paidDetails, $paidMoreThanOnce];
	}

	/** Amounts added up without float drift (#274); scale 8 keeps a crypto amount whole. */
	private static function sumOf(float ...$amounts): float {
		return MoneyCalculator::toFloat(MoneyCalculator::sum($amounts, 8));
	}

	/**
	 * The date an occurrence in a given month falls due: the schedule's own
	 * date in that month. A month the schedule doesn't fall in (a payment
	 * with no occurrence near it) gets the due day, or mid-month for the
	 * frequencies that fall several times a month.
	 */
	private function occurrenceDate(Bill $bill, int $year, int $month): string {
		$dates = $this->occurrencesInYear($bill, $year)[$month] ?? [];
		if ($dates !== []) {
			return $dates[0];
		}

		$daysInMonth = (int)date('t', mktime(0, 0, 0, $month, 1, $year));
		$day = in_array($bill->getFrequency(), ['daily', 'weekly', 'biweekly'], true)
			? 15
			: min(max((int)($bill->getDueDay() ?? 1), 1), $daysInMonth);

		return sprintf('%04d-%02d-%02d', $year, $month, $day);
	}

	/**
	 * Every date a bill falls on between two dates, inclusive, from the same
	 * schedule the Bills page and its calendar use (occurrencesInYear()).
	 * The forecast places each payment in its month with it. With
	 * $sinceCreated false, a bill with no start date has dates before it
	 * was added too: the forecast looks for its payments in the history.
	 *
	 * @return string[] Y-m-d dates in order
	 */
	public function occurrencesBetween(Bill $bill, string $from, string $to, bool $sinceCreated = true): array {
		$dates = [];
		for ($year = (int)substr($from, 0, 4); $year <= (int)substr($to, 0, 4); $year++) {
			foreach ($this->occurrencesInYear($bill, $year, $sinceCreated) as $inMonth) {
				foreach ($inMonth as $date) {
					if ($date >= $from && $date <= $to) {
						$dates[] = $date;
					}
				}
			}
		}
		sort($dates);
		return $dates;
	}

	/**
	 * Every date a bill falls on in a year, by month, from the same schedule
	 * the Bills page pays against. The calendar used to keep its own rules:
	 * semi-monthly bills never appeared, a weekly bill counted once a month,
	 * a quarterly bill from November showed only in November, and a one-time
	 * bill came back in the same month of every later year.
	 *
	 *  - Nothing occurs before the start date or, without one, before the
	 *    bill existed (#333), unless $sinceCreated is false; nothing after
	 *    the end date.
	 *  - Nothing occurs after an inactive bill stopped (stoppedOn()).
	 *  - Remaining payments cap what is still to come from the next due date.
	 *  - A quarterly, half-yearly or yearly bill with no month stored takes
	 *    it from its next due date; a weekly one with no start date takes its
	 *    week from it too.
	 *
	 * @return array<int, string[]> month => Y-m-d dates in order
	 */
	private function occurrencesInYear(Bill $bill, int $year, bool $sinceCreated = true): array {
		$from = sprintf('%04d-01-01', $year);
		$to = sprintf('%04d-12-31', $year);
		$frequency = $bill->getFrequency();
		$nextDue = $bill->getNextDueDate() ?: null;
		$anchor = $bill->getStartDate() ?: null;

		if ($frequency === 'one-time' && $anchor === null) {
			// A one-time bill from before the date field: its due date is it,
			// or once paid, its day and month in the year it was paid
			$anchor = $nextDue;
			$lastPaid = $bill->getLastPaidDate() ?: null;
			if ($anchor === null && $lastPaid !== null && $bill->getDueMonth() !== null) {
				$paidYear = (int)substr($lastPaid, 0, 4);
				$anchor = $this->frequencyCalculator->occurrenceOnOrAfter(
					'monthly', $bill->getDueDay() ?? 1, null, sprintf('%04d-%02d-01', $paidYear, $bill->getDueMonth())
				);
			}
			if ($anchor === null) {
				return [];
			}
		}

		$dueMonth = $bill->getDueMonth();
		if ($dueMonth === null && $nextDue !== null && in_array($frequency, ['quarterly', 'semi-annually', 'yearly'], true)) {
			$dueMonth = (int)substr($nextDue, 5, 2);
		}

		if ($anchor === null && $sinceCreated && $bill->getCreatedAt()) {
			$from = max($from, substr((string)$bill->getCreatedAt(), 0, 10));
		}
		$endDate = $bill->getEndDate() ?: null;
		if ($endDate !== null) {
			$to = min($to, $endDate);
		}
		$stopped = $this->stoppedOn($bill);
		if ($stopped !== null) {
			$to = min($to, $stopped);
		}
		if ($from > $to) {
			return [];
		}

		if ($anchor === null && $nextDue !== null && in_array($frequency, ['weekly', 'biweekly'], true)) {
			// A step back far enough that the week comes from the due date
			$interval = $frequency === 'biweekly' ? 14 : 7;
			$back = (new \DateTimeImmutable($nextDue))->diff(new \DateTimeImmutable($from))->days;
			$anchor = (new \DateTimeImmutable($nextDue))
				->modify('-' . ((intdiv($back, $interval) + 1) * $interval) . ' days')->format('Y-m-d');
		}

		$dates = $this->frequencyCalculator->occurrencesBetween(
			$frequency, $bill->getDueDay(), $dueMonth, $from, $to, $bill->getCustomRecurrencePattern(), $anchor
		);

		$remaining = $bill->getRemainingPayments();
		if ($remaining !== null && $nextDue !== null) {
			if ($nextDue < $from) {
				// Payments still to come before this year starts use some up
				$remaining -= count($this->frequencyCalculator->occurrencesBetween(
					$frequency, $bill->getDueDay(), $dueMonth, $nextDue,
					(new \DateTimeImmutable($from))->modify('-1 day')->format('Y-m-d'),
					$bill->getCustomRecurrencePattern(), $anchor
				));
			}
			$kept = [];
			foreach ($dates as $date) {
				if ($date < $nextDue) {
					$kept[] = $date;
				} elseif ($remaining > 0) {
					$kept[] = $date;
					$remaining--;
				}
			}
			$dates = $kept;
		}

		$byMonth = [];
		foreach ($dates as $date) {
			$byMonth[(int)substr($date, 5, 2)][] = $date;
		}
		return $byMonth;
	}

	/**
	 * The last date an inactive recurring bill went through, or null when
	 * nothing but its schedule says where it ends. Its schedule runs on past
	 * the day it stopped, and a bill switched off after its March payment
	 * was drawn April to December as months it had moved past with no
	 * payment recorded (#399).
	 *
	 * Switched off by hand, or with its account closed, a bill keeps its
	 * next due date and never came to it: it went through every date before
	 * that one, skipped ones included. Out of payments, it stopped with its
	 * last one, which can come a little before its date. A bill past its end
	 * date stops there already.
	 */
	private function stoppedOn(Bill $bill): ?string {
		if ($bill->getIsActive() || $bill->getFrequency() === 'one-time') {
			return null;
		}
		$nextDue = $bill->getNextDueDate();
		if ($nextDue !== null && $nextDue !== '') {
			return (new \DateTimeImmutable($nextDue))->sub(new \DateInterval('P1D'))->format('Y-m-d');
		}
		$lastPaid = $bill->getLastPaidDate();
		$endDate = $bill->getEndDate();
		$remaining = $bill->getRemainingPayments();
		$ranOut = $remaining !== null && $remaining <= 0;
		if ($lastPaid === null || $lastPaid === '' || ($endDate !== null && $endDate !== '' && !$ranOut)) {
			return null;
		}
		return (new \DateTimeImmutable($lastPaid))
			->add(new \DateInterval('P' . $this->dueDateToleranceDays($bill->getFrequency()) . 'D'))->format('Y-m-d');
	}

	/**
	 * Calculate which months a bill occurs in for a given year
	 *
	 * @param Bill $bill The bill entity
	 * @param int $year The year to calculate for
	 * @return array Array with month numbers (1-12) as keys and boolean values
	 */
	private function calculateMonthlyOccurrences(Bill $bill, int $year): array {
		$occurrences = array_fill(1, 12, false);
		foreach (array_keys($this->occurrencesInYear($bill, $year)) as $month) {
			$occurrences[$month] = true;
		}
		return $occurrences;
	}
}
