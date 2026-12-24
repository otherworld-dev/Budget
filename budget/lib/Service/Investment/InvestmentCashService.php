<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Investment;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\InvestmentLegQueries;
use OCA\Budget\Db\InvestmentPortfolio;
use OCA\Budget\Db\InvestmentPortfolioMapper;
use OCA\Budget\Db\InvestmentSecurityMapper;
use OCA\Budget\Db\InvestmentTransaction;
use OCA\Budget\Db\InvestmentTransactionMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Db\Transaction;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\TransactionService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IDBConnection;
use OCP\IL10N;

/**
 * The cash side of investment transactions (#500): the row in the linked
 * account that a buy, sale, dividend or fee booked there, or that the user
 * said is its bank record.
 *
 * A row the app booked follows its investment transaction: edits change it
 * and deleting removes it. A row that was already there (an import, or one
 * typed in) is the bank's record of money that really moved, so it is only
 * ever marked and unmarked.
 */
class InvestmentCashService {
	/** What to do about the cash when saving an investment transaction */
	public const NONE = 'none';
	public const CREATE = 'create';
	public const LINK = 'link';
	/** Leave it as it is, booked rows brought into step */
	public const KEEP = 'keep';
	public const MODES = [self::NONE, self::CREATE, self::LINK, self::KEEP];

	/**
	 * How far apart, in days, the bank's row and the investment transaction
	 * may be and still be the same money, as for pensions: the first when
	 * the row names the security, the second when it doesn't
	 */
	private const SAME_MONEY_DAYS = 5;
	private const UNNAMED_MONEY_DAYS = 3;

	/** The window and the margin the dialog offers rows from */
	private const OFFER_DAYS = 14;
	private const OFFER_MARGIN = '0.05';

	public function __construct(
		private TransactionService $transactionService,
		private TransactionMapper $transactionMapper,
		private AccountMapper $accountMapper,
		private InvestmentPortfolioMapper $portfolioMapper,
		private InvestmentSecurityMapper $securityMapper,
		private InvestmentTransactionMapper $investmentMapper,
		private InvestmentLegQueries $legQueries,
		private GranularShareService $granularShareService,
		private IDBConnection $db,
		private IL10N $l,
	) {
	}

	/**
	 * An account a portfolio may be linked to: the user's own or one shared
	 * with them that they can write to, in the portfolio's currency.
	 *
	 * @throws \InvalidArgumentException
	 */
	public function requireAccount(int $accountId, string $userId, string $currency): Account {
		try {
			$account = $this->accountMapper->findById($accountId);
		} catch (DoesNotExistException $e) {
			$account = null;
		}
		if ($account === null || ($account->getUserId() !== $userId
			&& !$this->granularShareService->canAccess($userId, ShareItem::TYPE_ACCOUNT, $accountId))) {
			throw new \InvalidArgumentException($this->l->t('The cash account no longer exists or is no longer shared with you'));
		}
		if ($account->getUserId() !== $userId && !$this->granularShareService->canWrite($userId, ShareItem::TYPE_ACCOUNT, $accountId)) {
			throw new \InvalidArgumentException($this->l->t('%1$s is shared with you read-only, so it cannot be used as the cash account', [$account->getName()]));
		}
		if (strtoupper((string)$account->getCurrency()) !== strtoupper($currency)) {
			throw new \InvalidArgumentException($this->l->t('The cash account must use the same currency as the portfolio (%1$s)', [$currency]));
		}
		return $account;
	}

	/**
	 * Bring the cash side of a saved investment transaction into line with
	 * what the user chose. Runs inside the caller's database transaction.
	 *
	 * @param string $securityName the security's name, or the portfolio's for a fee on the whole
	 * @throws \InvalidArgumentException when the choice can't be carried out
	 */
	public function sync(InvestmentPortfolio $portfolio, InvestmentTransaction $entry, string $securityName, string $mode, ?int $cashTransactionId, string $userId): void {
		$decimals = Currency::decimalsFor($portfolio->getCurrency());
		$effect = LotCalculator::cashEffect($entry->jsonSerialize(), $decimals);
		$current = $entry->getTransactionId();

		if ($mode === self::KEEP) {
			if ($current === null || !$entry->getCashCreated()) {
				return;
			}
			// A stock split has no cash, and the row of an entry that no
			// longer has any goes with it
			$mode = bccomp($effect, '0', $decimals) === 0 ? self::NONE : self::CREATE;
		}

		if ($mode === self::NONE) {
			$this->release($entry, $userId);
			$this->investmentMapper->update($entry);
			return;
		}

		if (bccomp($effect, '0', $decimals) === 0) {
			throw new \InvalidArgumentException($this->l->t('This moves no money, so it has no cash transaction'));
		}
		$type = bccomp($effect, '0', $decimals) < 0 ? 'debit' : 'credit';
		$amount = ltrim($effect, '-');

		if ($mode === self::LINK) {
			if ($cashTransactionId === null) {
				throw new \InvalidArgumentException($this->l->t('Choose the transaction to link'));
			}
			if ($cashTransactionId === $current) {
				return;
			}
			$row = $this->requireFreeRow($portfolio, $cashTransactionId, $type, $userId);
			$this->release($entry, $userId);
			$this->attach($entry, $row->getId(), false);
			return;
		}

		if ($current !== null && $entry->getCashCreated()) {
			$this->updateBookedRow($current, $entry, $securityName, $amount, $type, $userId);
			return;
		}

		if ($portfolio->getAccountId() === null) {
			throw new \InvalidArgumentException($this->l->t('Choose a cash account for this portfolio first'));
		}
		$account = $this->requireAccount($portfolio->getAccountId(), $userId, $portfolio->getCurrency());
		if ($account->getClosed()) {
			throw new \InvalidArgumentException($this->l->t('The cash account is closed. Reopen it first'));
		}
		$this->release($entry, $userId);

		// When a statement import or bank sync already brought the money in,
		// that row is the cash side: booking another would count it twice
		$existing = $this->banksOwnRecord($portfolio, $entry, $account->getId(), $type, $amount);
		if ($existing !== null) {
			$this->attach($entry, $existing, false);
			return;
		}
		$row = $this->transactionService->create(
			// A row in a shared account belongs to the account's owner (#334)
			userId: $account->getUserId(),
			accountId: $account->getId(),
			date: $entry->getDate(),
			description: $this->describe($entry, $securityName),
			amount: (float)$amount,
			type: $type,
			vendor: $portfolio->getName(),
		);
		$this->attach($entry, $row->getId(), true);
	}

	/**
	 * Rows in the linked account that could be the cash side, for the user
	 * to pick from: nearest in amount first, then in date. A broker's own
	 * rounding or a charge can put the bank's amount a little off, so it
	 * needn't match exactly.
	 *
	 * @param string $effect signed cash amount, see LotCalculator::cashEffect()
	 * @return list<array{id: int, date: string, description: string, vendor: ?string, amount: string}>
	 */
	public function offerRows(InvestmentPortfolio $portfolio, string $effect, string $date, string $userId): array {
		$decimals = Currency::decimalsFor($portfolio->getCurrency());
		if ($portfolio->getAccountId() === null || bccomp($effect, '0', $decimals) === 0) {
			return [];
		}
		$account = $this->requireAccount($portfolio->getAccountId(), $userId, $portfolio->getCurrency());
		$amount = ltrim($effect, '-');
		$margin = bcmul($amount, self::OFFER_MARGIN, 8);
		$rows = $this->legQueries->findFree(
			$account->getId(),
			bccomp($effect, '0', $decimals) < 0 ? 'debit' : 'credit',
			bcsub($amount, $margin, 8), bcadd($amount, $margin, 8),
			self::shiftDays($date, -self::OFFER_DAYS), self::shiftDays($date, self::OFFER_DAYS),
			false
		);
		usort($rows, static fn (array $a, array $b) => [round(abs((float)$a['amount'] - (float)$amount), 8), abs(self::daysBetween($a['date'], $date))]
			<=> [round(abs((float)$b['amount'] - (float)$amount), 8), abs(self::daysBetween($b['date'], $date))]);
		return array_map(static fn (array $row) => [
			'id' => $row['id'],
			'date' => $row['date'],
			'description' => $row['description'],
			'vendor' => $row['vendor'],
			'amount' => LotCalculator::dec($row['amount'], $decimals),
		], array_slice($rows, 0, 20));
	}

	/**
	 * An investment transaction is being deleted: its booked row goes too, a
	 * linked one becomes an ordinary transaction again.
	 */
	public function remove(InvestmentTransaction $entry, string $userId): void {
		$this->release($entry, $userId);
	}

	/**
	 * A portfolio is being deleted with its whole history. The cash rows
	 * stay in their accounts, as a deleted pension's do: the money did move.
	 *
	 * @param InvestmentTransaction[] $entries
	 */
	public function detachAll(array $entries): void {
		$this->legQueries->detach(array_map(static fn (InvestmentTransaction $entry) => (int)$entry->getId(), $entries));
	}

	/**
	 * Replace the cash rows the app booked with the bank's own rows of the
	 * same money, among rows an import or bank sync has just created, so it
	 * is counted once and a re-import recognises it.
	 *
	 * The test is the one PensionService::adoptImportedDuplicates() uses, for
	 * its reasons: the exact amount, and either the row names the security or
	 * the portfolio within SAME_MONEY_DAYS, or it is uncategorised and within
	 * UNNAMED_MONEY_DAYS. Rows that can't be told apart are left alone.
	 *
	 * @param Transaction[] $transactions freshly imported rows
	 * @return int rows replaced
	 */
	public function adoptImportedDuplicates(array $transactions): int {
		$byAccount = [];
		foreach ($transactions as $tx) {
			if (($tx->getImportId() ?? '') === '' || ($tx->getStatus() ?? 'cleared') === 'scheduled') {
				continue;
			}
			$byAccount[$tx->getAccountId()][] = $tx;
		}

		$replaced = 0;
		foreach ($byAccount as $accountId => $imported) {
			$dates = array_map(static fn (Transaction $tx) => substr((string)$tx->getDate(), 0, 10), $imported);
			$legs = $this->legQueries->findAppCreated(
				$accountId, self::shiftDays(min($dates), -self::SAME_MONEY_DAYS), self::shiftDays(max($dates), self::SAME_MONEY_DAYS)
			);
			$taken = [];
			foreach ($legs as $leg) {
				$entry = $this->investmentMapper->findById($leg['investTxId']);
				if ($entry === null) {
					continue;
				}
				try {
					$portfolio = $this->portfolioMapper->find($entry->getPortfolioId(), $entry->getUserId());
				} catch (DoesNotExistException $e) {
					continue;
				}
				$candidates = [];
				foreach ($imported as $tx) {
					if (isset($taken[$tx->getId()]) || $tx->getType() !== $leg['type']
						|| abs((float)$tx->getAmount() - (float)$leg['amount']) >= 0.000000005) {
						continue;
					}
					// A bill, pension or transfer may have claimed it since it was imported
					$fresh = $this->transactionMapper->findById($tx->getId());
					if ($fresh === null || $fresh->isBookedLeg() || $fresh->getLinkedTransactionId() !== null
						|| (int)($fresh->getBillId() ?? 0) !== 0) {
						continue;
					}
					$candidates[] = [
						'id' => $fresh->getId(),
						'date' => substr((string)$fresh->getDate(), 0, 10),
						'description' => (string)$fresh->getDescription(),
						'vendor' => $fresh->getVendor(),
						'categorised' => $fresh->getCategoryId() !== null || $fresh->getIsSplit() === true,
					];
				}
				$pick = $this->pickSameMoney($candidates, $this->namesFor($portfolio, $entry), $leg['date']);
				if ($pick !== null) {
					$this->swap($entry, $leg['id'], $pick);
					$taken[$pick] = true;
					$replaced++;
				}
			}
		}
		return $replaced;
	}

	// ==================== The row itself ====================

	private function attach(InvestmentTransaction $entry, int $rowId, bool $created): void {
		$entry->setTransactionId($rowId);
		$entry->setCashCreated($created);
		$this->investmentMapper->update($entry);
		$row = $this->transactionMapper->findById($rowId);
		if ($row !== null) {
			$this->transactionService->markInvestmentCash($rowId, $this->ownerOf($row), $entry->getId(), $entry->movesMoney());
		}
	}

	/**
	 * Let go of the current row, changing $entry but not saving it. A row in
	 * an account the user can no longer write to stays in that ledger as it
	 * is: it isn't theirs to change, and still counts as money moved to or
	 * from an investment there.
	 */
	private function release(InvestmentTransaction $entry, string $userId): void {
		$rowId = $entry->getTransactionId();
		$created = (bool)$entry->getCashCreated();
		$entry->setTransactionId(null);
		$entry->setCashCreated(false);
		$row = $rowId !== null ? $this->transactionMapper->findById($rowId) : null;
		if ($row === null) {
			return;
		}
		if (!$this->granularShareService->canWrite($userId, ShareItem::TYPE_ACCOUNT, $row->getAccountId())) {
			$this->legQueries->detach([(int)$entry->getId()]);
			return;
		}
		if ($created) {
			$this->transactionService->deleteAsAccountOwner($row->getId());
			return;
		}
		$this->transactionService->markInvestmentCash($row->getId(), $this->ownerOf($row), null, false);
	}

	private function updateBookedRow(int $rowId, InvestmentTransaction $entry, string $securityName, string $amount, string $type, string $userId): void {
		$row = $this->transactionMapper->findById($rowId);
		if ($row === null) {
			return;
		}
		if (!$this->granularShareService->canWrite($userId, ShareItem::TYPE_ACCOUNT, $row->getAccountId())) {
			throw new \InvalidArgumentException($this->l->t('The cash transaction is in an account you can no longer change. Remove the link to save this'));
		}
		// Only what differs: a note edit must not log a change to a
		// reconciled row, or undo a description the user gave it
		$decimals = LotCalculator::UNIT_SCALE;
		$updates = [];
		if (LotCalculator::dec($row->getAmount(), $decimals) !== LotCalculator::dec($amount, $decimals)) {
			$updates['amount'] = (float)$amount;
		}
		if ($row->getType() !== $type) {
			$updates['type'] = $type;
		}
		if (substr((string)$row->getDate(), 0, 10) !== $entry->getDate()) {
			$updates['date'] = $entry->getDate();
		}
		$description = $this->describe($entry, $securityName);
		if ($updates !== [] && $row->getDescription() !== $description) {
			$updates['description'] = $description;
		}
		if ($updates !== []) {
			$this->transactionService->update($rowId, $this->ownerOf($row), $updates, $userId);
		}
	}

	/**
	 * @throws \InvalidArgumentException
	 */
	private function requireFreeRow(InvestmentPortfolio $portfolio, int $rowId, string $type, string $userId): Transaction {
		if ($portfolio->getAccountId() === null) {
			throw new \InvalidArgumentException($this->l->t('Choose a cash account for this portfolio first'));
		}
		$account = $this->requireAccount($portfolio->getAccountId(), $userId, $portfolio->getCurrency());
		$row = $this->transactionMapper->findById($rowId);
		if ($row === null || $row->getAccountId() !== $account->getId()) {
			throw new \InvalidArgumentException($this->l->t('That transaction is not in the portfolio\'s cash account'));
		}
		if ($row->getType() !== $type) {
			throw new \InvalidArgumentException($this->l->t('That transaction moves money the other way'));
		}
		if ($row->getInvestTxId() !== null || $row->getPensionContribId() !== null || $row->getLinkedTransactionId() !== null
			|| (int)($row->getBillId() ?? 0) !== 0 || ($row->getStatus() ?? 'cleared') === 'scheduled') {
			throw new \InvalidArgumentException($this->l->t('That transaction already belongs to a bill, a transfer, a pension or another investment'));
		}
		return $row;
	}

	private function swap(InvestmentTransaction $entry, int $oldId, int $newId): void {
		$this->db->beginTransaction();
		try {
			$old = $this->transactionMapper->findById($oldId);
			$new = $this->transactionMapper->findById($newId);
			if ($old === null || $new === null) {
				throw new DoesNotExistException("Cash row {$oldId} or {$newId} no longer exists");
			}
			// What the user added to the booked row (a receipt, tags, a
			// category) moves over before it is deleted
			$this->transactionService->replaceBookedRow($old, $new);
			$this->attach($entry, $newId, false);
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}
	}

	private function ownerOf(Transaction $row): string {
		return $this->accountMapper->findById($row->getAccountId())->getUserId();
	}

	private function describe(InvestmentTransaction $entry, string $securityName): string {
		// Stored text, in English like a pension's bank leg
		$label = match ($entry->getType()) {
			InvestmentTransaction::TYPE_BUY => 'Buy',
			InvestmentTransaction::TYPE_SELL => 'Sell',
			InvestmentTransaction::TYPE_DIVIDEND => 'Dividend',
			default => 'Investment fee',
		};
		return mb_substr($label . ': ' . $securityName, 0, 255);
	}

	// ==================== Telling the bank's row apart ====================

	private function banksOwnRecord(InvestmentPortfolio $portfolio, InvestmentTransaction $entry, int $accountId, string $type, string $amount): ?int {
		$rows = $this->legQueries->findFree(
			$accountId, $type, $amount, $amount,
			self::shiftDays($entry->getDate(), -self::SAME_MONEY_DAYS), self::shiftDays($entry->getDate(), self::SAME_MONEY_DAYS),
			true
		);
		return $this->pickSameMoney($rows, $this->namesFor($portfolio, $entry), $entry->getDate());
	}

	/**
	 * What the bank may call it: the security's name, ISIN and ticker, and
	 * the portfolio's name.
	 *
	 * @return string[]
	 */
	private function namesFor(InvestmentPortfolio $portfolio, InvestmentTransaction $entry): array {
		$names = [$portfolio->getName()];
		if ($entry->getSecurityId() !== null) {
			try {
				$security = $this->securityMapper->find($entry->getSecurityId(), $entry->getUserId());
				array_push($names, $security->getName(), (string)$security->getIsin(), (string)$security->getTicker());
			} catch (DoesNotExistException $e) {
				// The portfolio's name is enough
			}
		}
		return array_values(array_filter(
			array_map(static fn (string $name) => mb_strtolower(trim($name)), $names),
			static fn (string $name) => mb_strlen($name) >= 3
		));
	}

	/**
	 * @param list<array{id: int, date: string, description: string, vendor: ?string, categorised: bool, ...}> $candidates
	 * @param string[] $names
	 */
	private function pickSameMoney(array $candidates, array $names, string $date): ?int {
		$named = $unnamed = [];
		foreach ($candidates as $row) {
			$days = abs(self::daysBetween($row['date'], $date));
			$text = mb_strtolower($row['description'] . ' ' . ($row['vendor'] ?? ''));
			$isNamed = false;
			foreach ($names as $name) {
				// As a word of its own, so "AXA" isn't found in "TAXATION"
				if (preg_match('/(?<!\p{L})' . preg_quote($name, '/') . '(?!\p{L})/u', $text) === 1) {
					$isNamed = true;
					break;
				}
			}
			if ($isNamed && $days <= self::SAME_MONEY_DAYS) {
				$named[] = [$days, $row['id']];
			} elseif (!$isNamed && !$row['categorised'] && $days <= self::UNNAMED_MONEY_DAYS) {
				$unnamed[] = [$days, $row['id']];
			}
		}
		$pool = $named !== [] ? $named : $unnamed;
		sort($pool);
		if ($pool === [] || (count($pool) > 1 && $pool[0][0] === $pool[1][0])) {
			return null;
		}
		return $pool[0][1];
	}

	private static function shiftDays(string $date, int $days): string {
		return (new \DateTimeImmutable($date))->modify(sprintf('%+d days', $days))->format('Y-m-d');
	}

	private static function daysBetween(string $from, string $to): int {
		return (int)(new \DateTimeImmutable($from))->diff(new \DateTimeImmutable($to))->format('%r%a');
	}
}
