<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use DateTime;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Contact;
use OCA\Budget\Db\ContactMapper;
use OCA\Budget\Db\ExpenseShare;
use OCA\Budget\Db\ExpenseShareMapper;
use OCA\Budget\Db\Settlement;
use OCA\Budget\Db\SettlementMapper;
use OCA\Budget\Db\SharedExpense;
use OCA\Budget\Db\SharedExpenseMapper;
use OCA\Budget\Db\Transaction;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Exception\DuplicateSplitException;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IDBConnection;
use OCP\IL10N;
use OCP\IUserManager;

class SharedExpenseService {
	/** Why setTransactionShares() or savePaidExpense() refused, as the exception code */
	public const SPLIT_ERR_DUPLICATE = 1;
	public const SPLIT_ERR_SETTLED = 2;
	public const SPLIT_ERR_AMOUNT = 3;
	public const SPLIT_ERR_OVER_TOTAL = 4;
	public const SPLIT_ERR_PAYER_ONLY = 5;
	public const SPLIT_ERR_PAYER_INCOME = 6;
	public const SPLIT_ERR_NO_PAYER = 7;
	public const SPLIT_ERR_DESCRIPTION = 8;
	public const SPLIT_ERR_DATE = 9;
	public const SPLIT_ERR_CURRENCY = 10;
	public const SPLIT_ERR_TOTAL = 11;

	/** How far apart two people's dates for the same expense may be (refuseDuplicate()) */
	private const DUPLICATE_DAYS = 3;

	private ContactMapper $contactMapper;
	private ExpenseShareMapper $expenseShareMapper;
	private SettlementMapper $settlementMapper;
	private TransactionMapper $transactionMapper;
	private AccountMapper $accountMapper;
	private IUserManager $userManager;
	private IDBConnection $db;

	public function __construct(
		ContactMapper $contactMapper,
		ExpenseShareMapper $expenseShareMapper,
		SettlementMapper $settlementMapper,
		TransactionMapper $transactionMapper,
		AccountMapper $accountMapper,
		IUserManager $userManager,
		IDBConnection $db,
		private SharedExpenseMapper $sharedExpenseMapper,
		private ?IL10N $l = null,
	) {
		$this->contactMapper = $contactMapper;
		$this->expenseShareMapper = $expenseShareMapper;
		$this->settlementMapper = $settlementMapper;
		$this->transactionMapper = $transactionMapper;
		$this->accountMapper = $accountMapper;
		$this->userManager = $userManager;
		$this->db = $db;
	}

	/**
	 * Get expenses that other users have shared with the current user — i.e.
	 * splits assigned to a contact linked to this Nextcloud account (#248).
	 * Read-only from the recipient's side; the owner manages settlement.
	 *
	 * @return array[] Each: {id, ownerUserId, ownerName, transactionId,
	 *                 transactionDescription, transactionDate, transactionAmount,
	 *                 transactionType, amount, isSettled, currency, notes, paidByMe}
	 */
	public function getExpensesSharedWithMe(string $userId): array {
		$rows = $this->expenseShareMapper->findSharedWithNextcloudUser($userId);

		$nameCache = [];
		$result = [];
		foreach ($rows as $row) {
			$ownerId = $row['owner_user_id'];
			if (!array_key_exists($ownerId, $nameCache)) {
				$user = $this->userManager->get($ownerId);
				$nameCache[$ownerId] = $user !== null ? $user->getDisplayName() : $ownerId;
			}

			$result[] = [
				'id' => (int)$row['id'],
				'ownerUserId' => $ownerId,
				'ownerName' => $nameCache[$ownerId],
				'transactionId' => $row['transaction_id'] === null ? null : (int)$row['transaction_id'],
				// Gone, or no longer visible to whoever split it: the split
				// keeps its own note or a neutral label, never the row's text
				'transactionDescription' => $row['transaction_date'] === null
					? $this->splitLabel($row['notes'] ?? null)
					: ($row['transaction_description'] ?? null),
				'transactionDate' => $row['transaction_date'] ?? null,
				'transactionAmount' => $row['transaction_amount'] !== null ? (float)$row['transaction_amount'] : null,
				'transactionType' => $row['transaction_type'] ?? null,
				'amount' => (float)$row['amount'],
				'isSettled' => (bool)$row['is_settled'],
				'currency' => $row['currency'] ?? null,
				'notes' => $row['notes'] ?? null,
				'paidByMe' => ($row['payer_share'] ?? null) !== null,
			];
		}

		return $result;
	}

	// ==================== Contact Methods ====================

	/**
	 * Get all contacts for a user.
	 *
	 * @return Contact[]
	 */
	public function getContacts(string $userId): array {
		return $this->contactMapper->findAll($userId);
	}

	/**
	 * Get a contact by ID.
	 *
	 * @throws DoesNotExistException
	 */
	public function getContact(int $id, string $userId): Contact {
		return $this->contactMapper->find($id, $userId);
	}

	/**
	 * Create a new contact.
	 */
	public function createContact(string $userId, string $name, ?string $email = null, ?string $nextcloudUserId = null): Contact {
		// Check if a contact already exists for this Nextcloud user
		if ($nextcloudUserId) {
			$existing = $this->contactMapper->findByNextcloudUserId($nextcloudUserId, $userId);
			if ($existing) {
				return $existing;
			}
		}

		$contact = new Contact();
		$contact->setUserId($userId);
		$contact->setName($name);
		$contact->setEmail($email);
		$contact->setNextcloudUserId($nextcloudUserId);
		$contact->setCreatedAt((new DateTime())->format('Y-m-d H:i:s'));

		return $this->contactMapper->insert($contact);
	}

	/**
	 * Update a contact.
	 *
	 * @throws DoesNotExistException
	 */
	public function updateContact(int $id, string $userId, string $name, ?string $email = null): Contact {
		$contact = $this->contactMapper->find($id, $userId);
		$contact->setName($name);
		$contact->setEmail($email);

		return $this->contactMapper->update($contact);
	}

	/**
	 * Delete a contact.
	 *
	 * @throws DoesNotExistException
	 */
	public function deleteContact(int $id, string $userId): Contact {
		$contact = $this->contactMapper->find($id, $userId);

		// Their splits and settlements go too. Nothing can reach a split whose
		// contact is gone, so left behind it dropped out of every balance and
		// kept a Shared badge on its transaction that nothing could clear.
		// When they paid an expense, what the others owe for it stays: that
		// is still owed to the user. An expense nobody is left in goes.
		$this->db->beginTransaction();
		try {
			$this->expenseShareMapper->deleteByContact($id, $userId);
			$this->settlementMapper->deleteByContact($id, $userId);
			$this->sharedExpenseMapper->deleteWithoutShares($userId);
			$deleted = $this->contactMapper->delete($contact);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return $deleted;
	}

	// ==================== Expense Share Methods ====================

	/**
	 * Share an expense with a contact.
	 *
	 * @param int $transactionId The transaction to share
	 * @param int $contactId The contact who owes/is owed
	 * @param float $amount Positive = they owe you, negative = you owe them
	 * @param string|null $notes Optional notes
	 */
	public function shareExpense(
		string $userId,
		int $transactionId,
		int $contactId,
		float $amount,
		?string $notes = null,
		?array $visibleAccountIds = null,
	): ExpenseShare {
		// Verify the transaction exists and is accessible to user
		$transaction = $this->findShareableTransaction($transactionId, $userId, $visibleAccountIds);
		// Verify the contact exists and belongs to user
		$this->contactMapper->find($contactId, $userId);

		// Check for existing share with this contact on this transaction
		$existingShares = $this->expenseShareMapper->findByTransaction($transactionId, $userId);
		foreach ($existingShares as $existing) {
			if ($existing->getContactId() === $contactId) {
				throw new \InvalidArgumentException('This transaction is already shared with this contact');
			}
		}

		// By the account's id: a transaction in an account shared with the
		// user is its owner's, and a user-scoped lookup stored no currency,
		// which every balance then showed as US dollars
		$currency = $this->accountCurrency($transaction);

		$share = new ExpenseShare();
		$share->setUserId($userId);
		$share->setTransactionId($transactionId);
		$share->setContactId($contactId);
		$share->setAmount($amount);
		$share->setCurrency($currency);
		$share->setIsSettled(false);
		$share->setNotes($notes);
		$share->setCreatedAt((new DateTime())->format('Y-m-d H:i:s'));

		return $this->expenseShareMapper->insert($share);
	}

	/**
	 * Split a transaction 50/50 with a contact.
	 */
	public function splitFiftyFifty(
		string $userId,
		int $transactionId,
		int $contactId,
		?string $notes = null,
		?array $visibleAccountIds = null,
	): ExpenseShare {
		// Try own accounts first, fall back to shared accounts
		try {
			$transaction = $this->transactionMapper->find($transactionId, $userId);
		} catch (DoesNotExistException $e) {
			if (!empty($visibleAccountIds)) {
				$transaction = $this->transactionMapper->findForAccounts($transactionId, $visibleAccountIds);
			} else {
				throw $e;
			}
		}

		$amount = abs((float)$transaction->getAmount()) / 2;

		// Debit = you paid (expense), so they owe you half (positive share)
		// Credit = you received (income), so you owe them half (negative share)
		if ($transaction->getType() === 'debit') {
			return $this->shareExpense($userId, $transactionId, $contactId, $amount, $notes, $visibleAccountIds);
		} else {
			return $this->shareExpense($userId, $transactionId, $contactId, -$amount, $notes, $visibleAccountIds);
		}
	}

	/**
	 * Set everyone a transaction is split with in one go (#391).
	 *
	 * $splits is the complete list of open splits the transaction should end
	 * up with, one per contact: positive when they owe you, negative when you
	 * owe them. An open split whose contact is missing from the list is
	 * removed. Settled splits belong to a recorded settlement, so they are
	 * never changed and their contacts cannot be listed, but they still count
	 * towards the transaction's amount, which the splits together may not
	 * exceed.
	 *
	 * With $payerContactId the contact paid rather than the user (#477,
	 * #489), and $splits are the parts people took, all positive: see
	 * planSplits(). An empty list then means the whole of it was the user's.
	 *
	 * @param array<array{contactId: int, amount: float|int|string}> $splits
	 * @param int[]|null $visibleAccountIds also reach a transaction in an account shared with the user
	 * @param bool $allowDuplicate save even if a linked contact seems to have recorded the same expense
	 * @return ExpenseShare[] every split on the transaction afterwards, settled ones included
	 * @throws \InvalidArgumentException coded with a SPLIT_ERR_* constant
	 * @throws DuplicateSplitException
	 * @throws DoesNotExistException when the transaction or a contact is not the user's
	 */
	public function setTransactionShares(
		string $userId,
		int $transactionId,
		array $splits,
		?string $notes = null,
		?array $visibleAccountIds = null,
		?int $payerContactId = null,
		bool $allowDuplicate = false,
	): array {
		$transaction = $this->findShareableTransaction($transactionId, $userId, $visibleAccountIds);
		if ($payerContactId !== null && $transaction->getType() === 'credit') {
			throw new \InvalidArgumentException('Money that came in was not paid by a contact', self::SPLIT_ERR_PAYER_INCOME);
		}

		$existing = $this->expenseShareMapper->findByTransaction($transactionId, $userId);
		$currency = $this->accountCurrency($transaction);
		$total = MoneyCalculator::abs((float)$transaction->getAmount(), self::scale($currency));
		$plan = $this->planSplits($userId, $existing, $total, $currency, $splits, $payerContactId);
		if (!$allowDuplicate) {
			$this->refuseDuplicate($userId, $plan, $transactionId, $total, $currency, $transaction->getDate());
		}

		$this->db->beginTransaction();
		try {
			$result = $this->writeSplits($userId, $plan, $transactionId, null, $currency, $notes);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return $result;
	}

	/**
	 * Check a complete set of open splits against what is already there and
	 * work out the row each contact should end up with. Changes nothing.
	 *
	 * With no payer the amounts are taken as they are, signed. With a payer,
	 * $splits are the parts people took (all positive, the payer's own part
	 * among them if they took part). Everyone else owes the user their part
	 * and the user owes the payer the whole expense less the payer's part, so
	 * the user's own part is whatever nobody listed. The payer's row keeps
	 * their part in payer_share, which also marks them as the payer.
	 *
	 * Settled splits are never changed. Once the payer's own row is settled
	 * the payer can't change either; the rest can still be split.
	 *
	 * @param ExpenseShare[] $existing
	 * @param string $total what there is to split, positive
	 * @return array{open: array<int, ExpenseShare>, settled: array<int, ExpenseShare>, rows: array<int, array{amount: string, payerShare: ?string}>}
	 * @throws \InvalidArgumentException coded with a SPLIT_ERR_* constant
	 * @throws DoesNotExistException when a contact is not the user's
	 */
	private function planSplits(string $userId, array $existing, string $total, ?string $currency, array $splits, ?int $payerId): array {
		$scale = self::scale($currency);
		$open = [];
		$settled = [];
		$settledPayer = null;
		foreach ($existing as $share) {
			if ($share->getIsSettled()) {
				$settled[$share->getContactId()] = $share;
				$settledPayer = $share->isPayer() ? $share : $settledPayer;
			} else {
				$open[$share->getContactId()] = $share;
			}
		}
		if ($payerId !== null) {
			$settledId = $settledPayer?->getContactId() ?? (isset($settled[$payerId]) ? 0 : $payerId);
			if ($settledId !== $payerId) {
				throw new \InvalidArgumentException('A settled split cannot be changed', self::SPLIT_ERR_SETTLED);
			}
			$this->contactMapper->find($payerId, $userId);
		}

		$rows = [];
		$sum = '0';
		foreach ($splits as $split) {
			$split = is_array($split) ? $split : [];
			$contactId = (int)($split['contactId'] ?? 0);
			$amount = $split['amount'] ?? null;
			$sign = is_numeric($amount) ? MoneyCalculator::compare((float)$amount, '0', $scale) : 0;
			if ($sign === 0 || ($payerId !== null && $sign < 0)) {
				throw new \InvalidArgumentException('Every split needs an amount', self::SPLIT_ERR_AMOUNT);
			}
			if (isset($rows[$contactId])) {
				throw new \InvalidArgumentException('A contact can only be in a split once', self::SPLIT_ERR_DUPLICATE);
			}
			if (isset($settled[$contactId])) {
				throw new \InvalidArgumentException('A settled split cannot be changed', self::SPLIT_ERR_SETTLED);
			}
			$this->contactMapper->find($contactId, $userId);

			$rows[$contactId] = ['amount' => MoneyCalculator::add((float)$amount, '0', $scale), 'payerShare' => null];
			$sum = MoneyCalculator::add($sum, MoneyCalculator::abs($rows[$contactId]['amount'], $scale), $scale);
		}
		foreach ($settled as $share) {
			$sum = MoneyCalculator::add($sum, MoneyCalculator::abs($share->getPayerShare() ?? (float)$share->getAmount(), $scale), $scale);
		}
		if (MoneyCalculator::compare($sum, $total, $scale) > 0) {
			throw new \InvalidArgumentException('The splits add up to more than the transaction', self::SPLIT_ERR_OVER_TOTAL);
		}

		if ($payerId !== null && $settledPayer === null) {
			$ownPart = $rows[$payerId]['amount'] ?? '0';
			$fronted = MoneyCalculator::subtract($total, $ownPart, $scale);
			if (MoneyCalculator::compare($fronted, '0', $scale) <= 0) {
				throw new \InvalidArgumentException('Nobody but the payer takes part', self::SPLIT_ERR_PAYER_ONLY);
			}
			$rows[$payerId] = ['amount' => MoneyCalculator::negate($fronted, $scale), 'payerShare' => $ownPart];
		}

		return ['open' => $open, 'settled' => $settled, 'rows' => $rows];
	}

	/**
	 * Bring the open splits of a transaction, or of an expense without one,
	 * in line with a plan. Runs inside the caller's database transaction.
	 *
	 * @param array{open: array<int, ExpenseShare>, settled: array<int, ExpenseShare>, rows: array<int, array{amount: string, payerShare: ?string}>} $plan
	 * @return ExpenseShare[] every split afterwards, settled ones included
	 */
	private function writeSplits(string $userId, array $plan, ?int $transactionId, ?int $expenseId, ?string $currency, ?string $notes): array {
		$result = array_values($plan['settled']);
		foreach ($plan['open'] as $contactId => $share) {
			if (!isset($plan['rows'][$contactId])) {
				$this->expenseShareMapper->delete($share);
			}
		}
		foreach ($plan['rows'] as $contactId => $row) {
			$payerShare = $row['payerShare'] === null ? null : MoneyCalculator::toFloat($row['payerShare']);
			$share = $plan['open'][$contactId] ?? null;
			if ($share !== null) {
				$share->setAmount(MoneyCalculator::toFloat($row['amount']));
				$share->setPayerShare($payerShare);
				$share->setNotes($notes);
				if ($expenseId !== null) {
					// The user can change its currency; a transaction's is its account's
					$share->setCurrency($currency);
				}
				$result[] = $this->expenseShareMapper->update($share);
				continue;
			}

			$share = new ExpenseShare();
			$share->setUserId($userId);
			$share->setTransactionId($transactionId);
			$share->setExpenseId($expenseId);
			$share->setContactId($contactId);
			$share->setAmount(MoneyCalculator::toFloat($row['amount']));
			$share->setPayerShare($payerShare);
			$share->setCurrency($currency);
			$share->setIsSettled(false);
			$share->setNotes($notes);
			$share->setCreatedAt((new DateTime())->format('Y-m-d H:i:s'));
			$result[] = $this->expenseShareMapper->insert($share);
		}

		return $result;
	}

	/**
	 * Refuse a split that a linked contact has already recorded on their side.
	 *
	 * A linked contact's splits with the user count on the user's side too
	 * (#390), so an expense belongs to whichever of them entered it first.
	 * When the contact paid, both can record it: the contact as an ordinary
	 * split, the user as paid by them. That would be the same debt twice.
	 *
	 * Only looks where one side says a contact paid, only at rows being added
	 * or changing payer, and only counts the other side's split as the same
	 * expense when it moves the debt the same way and is of the same
	 * transaction, or of the same total, currency and nearly the same date.
	 * Two real expenses can still match, so the caller may insist.
	 *
	 * @throws DuplicateSplitException
	 */
	private function refuseDuplicate(string $userId, array $plan, ?int $transactionId, string $total, ?string $currency, ?string $date): void {
		$scale = self::scale($currency);
		foreach ($plan['rows'] as $contactId => $row) {
			$before = $plan['open'][$contactId] ?? null;
			if ($before !== null && $before->isPayer() === ($row['payerShare'] !== null)) {
				continue;
			}
			$contact = $this->contactMapper->find($contactId, $userId);
			$sharer = $this->linkedSharer($contact, $userId);
			if ($sharer === null) {
				continue;
			}
			foreach ($this->expenseShareMapper->findSharedWithNextcloudUser($userId, $sharer) as $theirs) {
				if ($row['payerShare'] === null && ($theirs['payer_share'] ?? null) === null) {
					continue;
				}
				// Amounts are each from their own side, so the same debt has opposite signs
				if (((float)$theirs['amount'] > 0) === ((float)$row['amount'] > 0)) {
					continue;
				}
				$sameTransaction = $transactionId !== null && ($theirs['transaction_id'] ?? null) !== null
					&& (int)$theirs['transaction_id'] === $transactionId;
				$sameLooking = ($theirs['currency'] ?? null) === $currency
					&& ($theirs['transaction_amount'] ?? null) !== null
					&& MoneyCalculator::compare(MoneyCalculator::abs((float)$theirs['transaction_amount'], $scale), $total, $scale) === 0
					&& self::daysApart($theirs['transaction_date'] ?? null, $date) <= self::DUPLICATE_DAYS;
				if ($sameTransaction || $sameLooking) {
					throw new DuplicateSplitException(
						$contact->getName(),
						(string)($theirs['transaction_description'] ?? '') ?: $this->splitLabel($theirs['notes'] ?? null),
						(string)($theirs['transaction_date'] ?? '')
					);
				}
			}
		}
	}

	private static function daysApart(?string $a, ?string $b): int {
		if (!$a || !$b) {
			return PHP_INT_MAX;
		}
		return (int)(new DateTime(substr($a, 0, 10)))->diff(new DateTime(substr($b, 0, 10)))->days;
	}

	/** Whether this is a real day written as Y-m-d */
	public static function isDate(string $date): bool {
		$parsed = DateTime::createFromFormat('!Y-m-d', $date);
		return $parsed !== false && $parsed->format('Y-m-d') === $date;
	}

	/** An expense's amount at its currency's decimals, or null when it isn't one above zero that fits the column */
	public static function expenseTotal(string $amount, string $currency): ?string {
		$scale = self::scale($currency);
		$total = is_numeric($amount) ? MoneyCalculator::add($amount, '0', $scale) : '0';
		// The column holds 16 digits before the point
		return MoneyCalculator::compare($total, '0', $scale) > 0 && MoneyCalculator::compare($total, '10000000000000000', $scale) < 0
			? $total
			: null;
	}

	/**
	 * The code of a currency the app knows, crypto included.
	 *
	 * @throws \InvalidArgumentException coded SPLIT_ERR_CURRENCY
	 */
	private static function knownCurrency(string $currency): string {
		return Currency::tryFromString($currency)?->value
			?? throw new \InvalidArgumentException('Unknown currency', self::SPLIT_ERR_CURRENCY);
	}

	/** Decimals a currency's splits are worked out to: at least two, up to 8 for crypto */
	private static function scale(?string $currency): int {
		return max(2, Currency::decimalsFor($currency));
	}

	// ==================== Expenses without a transaction (#477) ====================

	/**
	 * An expense a contact paid, with its splits.
	 *
	 * @return array{expense: SharedExpense, shares: ExpenseShare[]}
	 * @throws DoesNotExistException
	 */
	public function getPaidExpense(int $id, string $userId): array {
		return [
			'expense' => $this->sharedExpenseMapper->find($id, $userId),
			'shares' => $this->expenseShareMapper->findByExpense($id, $userId),
		];
	}

	/**
	 * Record, or change, an expense a contact paid out of their own pocket.
	 * There is no transaction: it counts in the shared expense balances and
	 * nowhere else.
	 *
	 * $splits as in setTransactionShares() with a payer: the part each person
	 * took. Once the payer has been paid back, what they fronted is fixed, so
	 * the amount can't change; the currency can't once anything is settled.
	 *
	 * @param int|null $id null to add one
	 * @param array<array{contactId: int, amount: float|int|string}> $splits
	 * @return array{expense: SharedExpense, shares: ExpenseShare[]}
	 * @throws \InvalidArgumentException coded with a SPLIT_ERR_* constant
	 * @throws DuplicateSplitException
	 * @throws DoesNotExistException when the expense or a contact is not the user's
	 */
	public function savePaidExpense(
		string $userId,
		?int $id,
		string $description,
		string $date,
		string $amount,
		string $currency,
		array $splits,
		?int $payerContactId,
		?string $notes = null,
		bool $allowDuplicate = false,
	): array {
		$expense = $id === null ? new SharedExpense() : $this->sharedExpenseMapper->find($id, $userId);
		$existing = $id === null ? [] : $this->expenseShareMapper->findByExpense($id, $userId);

		$description = trim($description);
		if ($description === '') {
			throw new \InvalidArgumentException('An expense needs a description', self::SPLIT_ERR_DESCRIPTION);
		}
		if (!self::isDate($date)) {
			throw new \InvalidArgumentException('Not a date', self::SPLIT_ERR_DATE);
		}
		$currency = self::knownCurrency($currency);
		$scale = self::scale($currency);
		$total = self::expenseTotal($amount, $currency);
		if ($total === null) {
			throw new \InvalidArgumentException('An expense needs an amount', self::SPLIT_ERR_TOTAL);
		}

		$payerSettled = false;
		foreach ($existing as $share) {
			if (!$share->getIsSettled()) {
				continue;
			}
			$payerSettled = $payerSettled || $share->isPayer();
			$amountChanged = $share->isPayer() && MoneyCalculator::compare($expense->getAmount(), $total, $scale) !== 0;
			if ($amountChanged || $expense->getCurrency() !== $currency) {
				throw new \InvalidArgumentException('A settled split cannot be changed', self::SPLIT_ERR_SETTLED);
			}
		}
		if ($payerContactId === null && !$payerSettled) {
			throw new \InvalidArgumentException('Nobody paid', self::SPLIT_ERR_NO_PAYER);
		}

		$plan = $this->planSplits($userId, $existing, $total, $currency, $splits, $payerContactId);
		if (!$allowDuplicate) {
			$this->refuseDuplicate($userId, $plan, null, $total, $currency, $date);
		}

		$now = (new DateTime())->format('Y-m-d H:i:s');
		$expense->setUserId($userId);
		$expense->setDescription(mb_substr($description, 0, 255));
		$expense->setDate($date);
		$expense->setAmount($total);
		$expense->setCurrency($currency);
		$expense->setNotes($notes);

		$this->db->beginTransaction();
		try {
			if ($id === null) {
				$expense->setCreatedAt($now);
				$expense = $this->sharedExpenseMapper->insert($expense);
			} else {
				$expense->setUpdatedAt($now);
				$expense = $this->sharedExpenseMapper->update($expense);
			}
			// The note is the expense's own, so the splits don't repeat it
			$shares = $this->writeSplits($userId, $plan, null, $expense->getId(), $currency, null);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return ['expense' => $expense, 'shares' => $shares];
	}

	/**
	 * Delete an expense a contact paid with every split of it, settled ones
	 * too. Settlements already recorded stay in the history, as they do when
	 * a split transaction is deleted.
	 *
	 * @throws DoesNotExistException
	 */
	public function deletePaidExpense(int $id, string $userId): void {
		$expense = $this->sharedExpenseMapper->find($id, $userId);

		$this->db->beginTransaction();
		try {
			$this->expenseShareMapper->deleteByExpense($id, $userId);
			$this->sharedExpenseMapper->delete($expense);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}
	}

	/**
	 * The user's own transaction, or failing that one in an account shared
	 * with them.
	 *
	 * @param int[]|null $visibleAccountIds
	 * @throws DoesNotExistException
	 */
	private function findShareableTransaction(int $transactionId, string $userId, ?array $visibleAccountIds): Transaction {
		try {
			return $this->transactionMapper->find($transactionId, $userId);
		} catch (DoesNotExistException $e) {
			if (empty($visibleAccountIds)) {
				throw $e;
			}
			return $this->transactionMapper->findForAccounts($transactionId, $visibleAccountIds);
		}
	}

	/**
	 * The currency of the account a transaction is in, looked up by id so a
	 * transaction in a shared account gets its owner's currency too.
	 */
	private function accountCurrency(Transaction $transaction): ?string {
		try {
			return $this->accountMapper->findById($transaction->getAccountId())->getCurrency() ?: null;
		} catch (\Exception $e) {
			return null;
		}
	}

	/**
	 * Get all expense shares for a user.
	 *
	 * @return ExpenseShare[]
	 */
	public function getExpenseShares(string $userId): array {
		return $this->expenseShareMapper->findAll($userId);
	}

	/**
	 * Get shares for a specific transaction.
	 *
	 * @return ExpenseShare[]
	 */
	public function getSharesByTransaction(int $transactionId, string $userId): array {
		return $this->expenseShareMapper->findByTransaction($transactionId, $userId);
	}

	/**
	 * Get all unsettled shares.
	 *
	 * @return ExpenseShare[]
	 */
	public function getUnsettledShares(string $userId): array {
		return $this->expenseShareMapper->findUnsettled($userId);
	}

	/**
	 * Update an expense share.
	 *
	 * @throws DoesNotExistException
	 */
	public function updateExpenseShare(
		int $id,
		string $userId,
		float $amount,
		?string $notes = null,
	): ExpenseShare {
		$share = $this->expenseShareMapper->find($id, $userId);
		$share->setAmount($amount);
		$share->setNotes($notes);

		return $this->expenseShareMapper->update($share);
	}

	/**
	 * Mark a share as settled.
	 *
	 * @throws DoesNotExistException
	 */
	public function markShareSettled(int $id, string $userId): ExpenseShare {
		$share = $this->expenseShareMapper->find($id, $userId);
		$share->setIsSettled(true);

		return $this->expenseShareMapper->update($share);
	}

	/**
	 * Delete an expense share.
	 *
	 * @throws DoesNotExistException
	 */
	public function deleteExpenseShare(int $id, string $userId): ExpenseShare {
		$share = $this->expenseShareMapper->find($id, $userId);
		$deleted = $this->expenseShareMapper->delete($share);
		if ($share->getExpenseId() !== null) {
			$this->sharedExpenseMapper->deleteWithoutShares($userId);
		}
		return $deleted;
	}

	/**
	 * Remove all shares for a transaction.
	 */
	public function removeTransactionShares(int $transactionId, string $userId): void {
		$this->expenseShareMapper->deleteByTransaction($transactionId, $userId);
	}

	// ==================== Settlement Methods ====================

	/**
	 * Record a settlement payment.
	 *
	 * @param float $amount Positive = they paid you, negative = you paid them
	 * @throws \InvalidArgumentException coded SPLIT_ERR_CURRENCY for a currency the app doesn't know
	 */
	public function recordSettlement(
		string $userId,
		int $contactId,
		float $amount,
		string $date,
		?string $notes = null,
		?string $currency = null,
	): Settlement {
		// Verify contact exists
		$this->contactMapper->find($contactId, $userId);
		$currency = $currency === null || trim($currency) === '' ? null : self::knownCurrency($currency);

		return $this->insertSettlement($userId, $contactId, $amount, $date, $notes, $currency);
	}

	/** $currency as it is on the splits being settled, so an odd one from before can still be settled */
	private function insertSettlement(string $userId, int $contactId, float $amount, string $date, ?string $notes, ?string $currency): Settlement {
		$settlement = new Settlement();
		$settlement->setUserId($userId);
		$settlement->setContactId($contactId);
		$settlement->setAmount($amount);
		$settlement->setCurrency($currency);
		$settlement->setDate($date);
		$settlement->setNotes($notes);
		$settlement->setCreatedAt((new DateTime())->format('Y-m-d H:i:s'));

		return $this->settlementMapper->insert($settlement);
	}

	/**
	 * Settle selected shares by ID, creating one settlement per person and
	 * currency.
	 *
	 * A selection spanning two people was recorded in one sum against the
	 * first of them. Every id is looked up before anything changes: one that
	 * wasn't the user's came after the shares before it were already marked
	 * settled. A share already settled, or picked twice, counts once.
	 *
	 * @param int[] $shareIds
	 * @return Settlement[] One settlement per person and currency
	 * @throws DoesNotExistException when a share is not the user's
	 */
	public function settleSelectedShares(
		string $userId,
		array $shareIds,
		string $date,
		?string $notes = null,
	): array {
		$shares = [];
		foreach (array_unique(array_map('intval', $shareIds)) as $shareId) {
			$share = $this->expenseShareMapper->find($shareId, $userId);
			if (!$share->getIsSettled()) {
				$shares[] = $share;
			}
		}

		$totals = [];
		foreach ($shares as $share) {
			$currency = $share->getCurrency() ?? 'USD';
			$contactId = $share->getContactId();
			$totals[$contactId][$currency] = MoneyCalculator::add($totals[$contactId][$currency] ?? '0', (float)$share->getAmount(), self::scale($currency));
		}

		$settlements = [];
		$this->db->beginTransaction();
		try {
			$madeFor = [];
			foreach ($totals as $contactId => $byCurrency) {
				foreach ($byCurrency as $currency => $total) {
					$settlement = $this->insertSettlement($userId, (int)$contactId, MoneyCalculator::toFloat($total), $date, $notes, (string)$currency);
					$madeFor[$contactId][$currency] = $settlement->getId();
					$settlements[] = $settlement;
				}
			}
			foreach ($shares as $share) {
				$this->settleShare($share, $madeFor[$share->getContactId()][$share->getCurrency() ?? 'USD']);
			}
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return $settlements;
	}

	/**
	 * Settle all unsettled shares with a contact, creating per-currency settlements.
	 *
	 * @return Settlement[] One settlement per currency
	 */
	public function settleWithContact(
		string $userId,
		int $contactId,
		string $date,
		?string $notes = null,
	): array {
		// Someone else's contact id was answered as settled with nothing done
		$this->contactMapper->find($contactId, $userId);
		$shares = $this->expenseShareMapper->findUnsettledByContact($contactId, $userId);

		$byCurrency = [];
		foreach ($shares as $share) {
			$currency = $share->getCurrency() ?? 'USD';
			$byCurrency[$currency] = MoneyCalculator::add($byCurrency[$currency] ?? '0', (float)$share->getAmount(), self::scale($currency));
		}

		$settlements = [];
		$this->db->beginTransaction();
		try {
			$madeFor = [];
			foreach ($byCurrency as $currency => $total) {
				$settlement = $this->insertSettlement($userId, $contactId, MoneyCalculator::toFloat($total), $date, $notes, (string)$currency);
				$madeFor[$currency] = $settlement->getId();
				$settlements[] = $settlement;
			}
			foreach ($shares as $share) {
				$this->settleShare($share, $madeFor[$share->getCurrency() ?? 'USD']);
			}
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return $settlements;
	}

	/**
	 * Get all settlements for a user.
	 *
	 * @return Settlement[]
	 */
	public function getSettlements(string $userId): array {
		return $this->settlementMapper->findAll($userId);
	}

	/**
	 * Get settlements for a specific contact.
	 *
	 * @return Settlement[]
	 */
	public function getSettlementsByContact(int $contactId, string $userId): array {
		return $this->settlementMapper->findByContact($contactId, $userId);
	}

	/**
	 * Undo a settlement: delete it and open the splits it settled again. One
	 * made before 3.6.0 doesn't know its splits, which then stay settled.
	 *
	 * @return int the number of splits opened again
	 * @throws DoesNotExistException
	 */
	public function deleteSettlement(int $id, string $userId): int {
		$settlement = $this->settlementMapper->find($id, $userId);
		$shares = $this->expenseShareMapper->findBySettlement($id, $userId);

		$this->db->beginTransaction();
		try {
			foreach ($shares as $share) {
				$share->setIsSettled(false);
				$share->setSettlementId(null);
				$this->expenseShareMapper->update($share);
			}
			$this->settlementMapper->delete($settlement);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}

		return count($shares);
	}

	private function settleShare(ExpenseShare $share, int $settlementId): void {
		$share->setIsSettled(true);
		$share->setSettlementId($settlementId);
		$this->expenseShareMapper->update($share);
	}

	/**
	 * Get shared transaction statuses.
	 *
	 * @return array<int, string> transaction_id => 'shared' or 'settled'
	 */
	public function getSharedTransactionStatuses(string $userId): array {
		return $this->expenseShareMapper->getSharedTransactionStatuses($userId);
	}

	// ==================== Balance Methods ====================

	/**
	 * Get balance summary for all contacts, grouped by currency.
	 */
	public function getBalanceSummary(string $userId): array {
		$contacts = $this->contactMapper->findAll($userId);
		$balances = $this->expenseShareMapper->getBalancesByContact($userId);
		$incoming = $this->expenseShareMapper->getIncomingBalancesByOwner($userId);

		$contactBalances = [];
		$totalsByCurrency = []; // currency => {owed, owing}

		foreach ($contacts as $contact) {
			$currencyBalances = $balances[$contact->getId()] ?? [];

			// What the linked user split with me is owed the other way round (#390)
			$sharer = $this->linkedSharer($contact, $userId);
			foreach ($sharer !== null ? ($incoming[$sharer] ?? []) : [] as $currency => $amount) {
				$currencyBalances[$currency] = MoneyCalculator::toFloat(
					MoneyCalculator::subtract($currencyBalances[$currency] ?? 0.0, $amount, self::scale($currency))
				);
			}

			// Build per-currency balance lines
			$balanceLines = [];
			$hasBalance = false;
			foreach ($currencyBalances as $currency => $amount) {
				if (abs($amount) < 0.5 / 10 ** self::scale($currency)) {
					continue;
				}
				$hasBalance = true;
				$balanceLines[] = [
					'currency' => $currency,
					'amount' => $amount,
					'direction' => $amount > 0 ? 'owed' : 'owing',
				];

				if (!isset($totalsByCurrency[$currency])) {
					$totalsByCurrency[$currency] = ['owed' => 0.0, 'owing' => 0.0];
				}
				if ($amount > 0) {
					$totalsByCurrency[$currency]['owed'] += $amount;
				} else {
					$totalsByCurrency[$currency]['owing'] += abs($amount);
				}
			}

			$contactBalances[] = [
				'contact' => $contact->jsonSerialize(),
				'balances' => $balanceLines,
				// Legacy single-currency field for backward compat (sum of all currencies)
				'balance' => array_sum($currencyBalances),
				'direction' => !$hasBalance ? 'settled' : (array_sum($currencyBalances) > 0 ? 'owed' : 'owing'),
			];
		}

		return [
			'contacts' => $contactBalances,
			'totalsByCurrency' => $totalsByCurrency,
			// Legacy single-currency totals for backward compat
			'totalOwed' => array_sum(array_column($totalsByCurrency, 'owed')),
			'totalOwing' => array_sum(array_column($totalsByCurrency, 'owing')),
			'netBalance' => array_sum(array_column($totalsByCurrency, 'owed')) - array_sum(array_column($totalsByCurrency, 'owing')),
		];
	}

	/**
	 * Get detailed balance for a specific contact including transaction history.
	 *
	 * @param int[]|null $visibleAccountIds also list splits of transactions in
	 *                                      accounts shared with the user: they can be split, so they have to be
	 *                                      listed to be settled one by one
	 */
	public function getContactDetails(int $contactId, string $userId, ?array $visibleAccountIds = null): array {
		$contact = $this->contactMapper->find($contactId, $userId);
		$shares = $this->expenseShareMapper->findByContact($contactId, $userId);
		$settlements = $this->settlementMapper->findByContact($contactId, $userId);

		$payers = $this->expenseShareMapper->findPayers($userId);
		$expenses = [];
		foreach ($this->sharedExpenseMapper->findByContact($contactId, $userId) as $expense) {
			$expenses[$expense->getId()] = $expense;
		}

		// Enrich shares with transaction data
		$enrichedShares = [];
		foreach ($shares as $share) {
			$expense = $expenses[$share->getExpenseId() ?? 0] ?? null;
			if ($expense !== null) {
				$enrichedShares[] = [
					'share' => $share->jsonSerialize(),
					'transaction' => [
						'id' => null,
						'date' => $expense->getDate(),
						'description' => $expense->getDescription(),
						'amount' => (float)$expense->getAmount(),
					],
					'notes' => $expense->getNotes(),
					'paidByContactId' => $payers['expenses'][$expense->getId()] ?? null,
					'incoming' => false,
				];
				continue;
			}
			try {
				$transaction = $this->findShareableTransaction($share->getTransactionId() ?? 0, $userId, $visibleAccountIds);
				$details = [
					'id' => $transaction->getId(),
					'date' => $transaction->getDate(),
					'description' => $transaction->getDescription(),
					'amount' => $transaction->getAmount(),
				];
			} catch (DoesNotExistException $e) {
				// Deleted, or in an account no longer shared with the user.
				// The split is their own record of what is owed, so it stays
				// listed, to be settled; it was left out while still counting
				// in the balance.
				$details = $this->unavailableTransaction($share->getTransactionId(), $share->getNotes());
			}
			$enrichedShares[] = [
				'share' => $share->jsonSerialize(),
				'transaction' => $details,
				'paidByContactId' => $payers['transactions'][$share->getTransactionId() ?? 0] ?? null,
				'incoming' => false,
			];
		}

		// Calculate per-currency balances from unsettled shares
		$balancesByCurrency = [];
		foreach ($shares as $share) {
			if (!$share->getIsSettled()) {
				$currency = $share->getCurrency() ?? 'USD';
				$balancesByCurrency[$currency] = MoneyCalculator::toFloat(
					MoneyCalculator::add($balancesByCurrency[$currency] ?? 0.0, (float)$share->getAmount(), self::scale($currency))
				);
			}
		}

		$settlementRows = array_map(fn ($s) => $s->jsonSerialize() + ['incoming' => false], $settlements);

		// A contact linked to a Nextcloud user also carries what that user split
		// with me, flipped to my side of the ledger. Read-only here: the user who
		// split it settles it (#248, #390).
		$sharer = $this->linkedSharer($contact, $userId);
		if ($sharer !== null) {
			foreach ($this->expenseShareMapper->findSharedWithNextcloudUser($userId, $sharer) as $row) {
				$amount = -(float)$row['amount'];
				$isSettled = (bool)$row['is_settled'];
				if (!$isSettled) {
					$currency = $row['currency'] ?? 'USD';
					$balancesByCurrency[$currency] = MoneyCalculator::toFloat(
						MoneyCalculator::add($balancesByCurrency[$currency] ?? 0.0, $amount, self::scale($currency))
					);
				}
				$incomingTransactionId = $row['transaction_id'] === null ? null : (int)$row['transaction_id'];
				$enrichedShares[] = [
					'share' => [
						'id' => (int)$row['id'],
						'userId' => $sharer,
						'transactionId' => $incomingTransactionId,
						'contactId' => $contactId,
						'amount' => $amount,
						'isSettled' => $isSettled,
						'notes' => $row['notes'] ?? null,
						'createdAt' => $row['created_at'],
						'currency' => $row['currency'] ?? null,
					],
					// Gone, or no longer visible to whoever split it (the
					// query leaves its fields empty): listed all the same
					'transaction' => $row['transaction_date'] === null
						? $this->unavailableTransaction($incomingTransactionId, $row['notes'] ?? null)
						: [
							'id' => $incomingTransactionId,
							'date' => $row['transaction_date'],
							'description' => $row['transaction_description'],
							'amount' => (float)$row['transaction_amount'],
						],
					// They recorded that the user paid this one
					'paidByMe' => ($row['payer_share'] ?? null) !== null,
					'incoming' => true,
				];
			}

			foreach ($this->settlementMapper->findSharedWithNextcloudUser($userId, $sharer) as $settlement) {
				$row = $settlement->jsonSerialize();
				$row['contactId'] = $contactId;
				$row['amount'] = -(float)$row['amount'];
				$row['incoming'] = true;
				$settlementRows[] = $row;
			}

			// Newest first across both sides, as each list is on its own
			usort($enrichedShares, fn ($a, $b) => strcmp((string)$b['share']['createdAt'], (string)$a['share']['createdAt']));
			usort($settlementRows, fn ($a, $b) => strcmp((string)$b['date'], (string)$a['date']));
		}

		$totalBalance = array_sum($balancesByCurrency);

		return [
			'contact' => $contact->jsonSerialize(),
			'shares' => $enrichedShares,
			'settlements' => $settlementRows,
			'balances' => $balancesByCurrency,
			// Legacy
			'balance' => $totalBalance,
			'direction' => abs($totalBalance) < 0.005 ? 'settled' : ($totalBalance > 0 ? 'owed' : 'owing'),
		];
	}

	/**
	 * What a split shows for a transaction that can't be read: deleted, or in
	 * an account the person who split it can no longer see. Nothing of the
	 * transaction: the split's own note, or a neutral label, and no date or
	 * amount, so the split still lists, counts and settles by its own amount.
	 *
	 * @return array{id: ?int, date: string, description: string, amount: null}
	 */
	private function unavailableTransaction(?int $transactionId, ?string $notes): array {
		return [
			'id' => $transactionId,
			'date' => '',
			'description' => $this->splitLabel($notes),
			'amount' => null,
		];
	}

	/** A split's own note, or a neutral label when it has none */
	private function splitLabel(?string $notes): string {
		$notes = trim((string)$notes);
		if ($notes !== '') {
			return $notes;
		}
		return $this->l !== null ? $this->l->t('Shared expense') : 'Shared expense';
	}

	/**
	 * The Nextcloud user whose splits with $userId belong on this contact's
	 * card: the linked user, or null for a manual contact (#390).
	 */
	private function linkedSharer(Contact $contact, string $userId): ?string {
		$linked = $contact->getNextcloudUserId();
		return ($linked !== null && $linked !== '' && $linked !== $userId) ? $linked : null;
	}
}
