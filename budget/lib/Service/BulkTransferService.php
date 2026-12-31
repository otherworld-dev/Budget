<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Transaction;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;

/**
 * Turns many transactions into transfers with one other account (#510): each
 * is linked to its other side where that account already has it, and
 * otherwise, when asked, gets one created there. The single-transaction
 * dialog's two actions, for a whole selection.
 */
class BulkTransferService {
	/** Rows one call takes. The page sends a bigger selection in several calls. */
	public const MAX_ROWS = 100;

	public const MAX_WINDOW_DAYS = 30;

	public function __construct(
		private TransactionService $transactionService,
		private IL10N $l,
	) {
	}

	/**
	 * A row that can't become a transfer is skipped with a reason and the
	 * rest carry on.
	 *
	 * @param int[] $ids
	 * @param int[] $writableAccountIds the accounts $userId may write to
	 * @return array{linked: int, created: int, skipped: list<array{id: int, reason: string}>}
	 * @throws \InvalidArgumentException when the target account can't be used at all
	 */
	public function transferTo(string $userId, array $ids, int $targetAccountId, bool $createMissing, int $dateWindowDays, array $writableAccountIds): array {
		if (!in_array($targetAccountId, $writableAccountIds, true)) {
			throw new \InvalidArgumentException($this->l->t('%1$s not found', [$this->l->t('Account')]));
		}
		$target = $this->transactionService->findAccountById($targetAccountId);
		// A closed account takes no new rows (#372), but the ones it already
		// has may still be linked
		$canCreate = $createMissing && !$target->getClosed();
		$window = max(0, min(self::MAX_WINDOW_DAYS, $dateWindowDays));

		$result = ['linked' => 0, 'created' => 0, 'skipped' => []];
		foreach ($this->oldestFirst($ids, $writableAccountIds, $result['skipped']) as $row) {
			$id = (int)$row->getId();
			try {
				$reason = $this->reasonToSkip($row, $targetAccountId, $target->getCurrency());
				if ($reason !== null) {
					$result['skipped'][] = ['id' => $id, 'reason' => $reason];
					continue;
				}

				$match = $this->nearestMatch($row, $userId, $targetAccountId, $window, $writableAccountIds);
				if ($match !== null) {
					$this->transactionService->linkTransactions($id, (int)$match->getId(), $userId, $writableAccountIds);
					$result['linked']++;
				} elseif ($canCreate) {
					$this->transactionService->convertToTransfer($id, $targetAccountId, $userId, $writableAccountIds);
					$result['created']++;
				} else {
					$result['skipped'][] = ['id' => $id, 'reason' => $createMissing
						? $this->l->t('No match found, and the account is closed')
						: $this->l->t('No match found')];
				}
			} catch (\Exception $e) {
				$result['skipped'][] = ['id' => $id, 'reason' => $this->l->t('Could not be linked')];
			}
		}

		return $result;
	}

	/**
	 * The rows as they are now, oldest first, so several equal payments pair
	 * off with their other sides in order.
	 *
	 * @param int[] $ids
	 * @param int[] $accountIds
	 * @param list<array{id: int, reason: string}> $skipped
	 * @return Transaction[]
	 */
	private function oldestFirst(array $ids, array $accountIds, array &$skipped): array {
		$rows = [];
		foreach (array_unique(array_map('intval', $ids)) as $id) {
			try {
				$rows[] = $this->transactionService->findForAccounts($id, $accountIds);
			} catch (DoesNotExistException $e) {
				$skipped[] = ['id' => $id, 'reason' => $this->l->t('Not found, or in an account you can only view')];
			}
		}
		usort($rows, static fn (Transaction $a, Transaction $b) => [$a->getDate(), $a->getId()] <=> [$b->getDate(), $b->getId()]);
		return $rows;
	}

	private function reasonToSkip(Transaction $row, int $targetAccountId, ?string $targetCurrency): ?string {
		if ((int)$row->getAccountId() === $targetAccountId) {
			return $this->l->t('Already in that account');
		}
		if ($row->getLinkedTransactionId() !== null) {
			return $this->l->t('Already part of a transfer');
		}
		if ($row->getPensionContribId() !== null) {
			return $this->l->t('Already a pension contribution');
		}
		if ($row->isBookedLeg()) {
			return $this->l->t('Belongs to an investment');
		}
		if (($row->getStatus() ?? 'cleared') === 'scheduled') {
			return $this->l->t('Not paid yet');
		}
		$currency = $this->transactionService->findAccountById((int)$row->getAccountId())->getCurrency();
		if ($currency !== $targetCurrency) {
			return $this->l->t('The accounts use different currencies');
		}
		return null;
	}

	/**
	 * The row's other side in the target account: same amount, opposite
	 * direction, the nearest date. Rows a bill or an income booked count too,
	 * as in the match dialog, because the user named both ends.
	 *
	 * @param int[] $accountIds
	 */
	private function nearestMatch(Transaction $row, string $userId, int $targetAccountId, int $window, array $accountIds): ?Transaction {
		$best = null;
		$bestDays = null;
		$date = new \DateTimeImmutable((string)$row->getDate());
		foreach ($this->transactionService->findPotentialMatches((int)$row->getId(), $userId, $window, false, $accountIds, true) as $candidate) {
			if ((int)$candidate->getAccountId() !== $targetAccountId || $candidate->isBookedLeg()) {
				continue;
			}
			$days = (int)$date->diff(new \DateTimeImmutable((string)$candidate->getDate()))->days;
			if ($bestDays === null || $days < $bestDays) {
				$best = $candidate;
				$bestDays = $days;
			}
		}
		return $best;
	}
}
