<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\EnvelopeMove;
use OCA\Budget\Db\EnvelopeMoveMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCP\IL10N;

/**
 * Moving money between envelope budgets (#495).
 *
 * A move is a row in its own ledger. It changes what two envelopes hold
 * (BudgetCarryoverService reads it into the carryover) and nothing else: no
 * transaction, no budget, no report. Both sides belong to one user, the
 * ledger's owner; someone the owner gave Full control of both categories can
 * move between them, as they can change those budgets.
 */
class EnvelopeMoveService {
	public function __construct(
		private EnvelopeMoveMapper $mapper,
		private CategoryMapper $categoryMapper,
		private BudgetCarryoverService $carryoverService,
		private GranularShareService $shareService,
		private CurrencyConversionService $currencyConversion,
		private IL10N $l,
	) {
	}

	/**
	 * The envelopes $userId can move money between in $month, with what is
	 * left in each, and every move they may see, newest first.
	 *
	 * @return array{month: string, envelopes: list<array<string, mixed>>, moves: list<array<string, mixed>>}
	 */
	public function overview(string $userId, string $month): array {
		$envelopes = [];
		$moves = [];
		foreach ($this->ledgers($userId) as $owner => $shared) {
			$owner = (string)$owner;
			$categories = $this->categoryMapper->findAll($owner);
			$byId = [];
			foreach ($categories as $category) {
				$byId[$category->getId()] = $category;
			}
			$sharedBy = $shared === null ? null : $this->shareService->ownerDisplayName($owner);

			$balances = $this->carryoverService->envelopeBalances(
				$owner, $month, $categories, $this->shareService->getVisibleAccountIds($owner)
			);
			foreach ($categories as $category) {
				$id = $category->getId();
				if (!isset($balances[$id]) || ($shared !== null && !$this->mayMove($userId, $id, $shared))) {
					continue;
				}
				$envelopes[] = [
					'categoryId' => $id,
					'name' => $category->getName(),
					'owner' => $owner,
					'sharedBy' => $sharedBy,
					'available' => $balances[$id],
				];
			}

			$running = [];
			foreach ($this->mapper->findAll($owner) as $move) {
				$running[$move->getMonth()] ??= $this->carryoverService->runningEnvelopes($categories, $move->getMonth());
				$row = $this->describe($userId, $move, $byId, $running[$move->getMonth()], $shared, $sharedBy);
				if ($row !== null) {
					$moves[] = $row;
				}
			}
		}
		usort($moves, static fn (array $a, array $b): int => [$b['month'], $b['id']] <=> [$a['month'], $a['id']]);

		return ['month' => $month, 'envelopes' => $envelopes, 'moves' => $moves];
	}

	/**
	 * @throws \InvalidArgumentException|ReadOnlyShareException
	 */
	public function create(string $userId, int $fromCategoryId, int $toCategoryId, float $amount, string $month, ?string $note = null): EnvelopeMove {
		if ($fromCategoryId === $toCategoryId) {
			throw new \InvalidArgumentException($this->l->t('Choose two different envelopes'));
		}
		$owner = $this->shareService->resolveOwner($userId, ShareItem::TYPE_CATEGORY, $fromCategoryId);
		$toOwner = $this->shareService->resolveOwner($userId, ShareItem::TYPE_CATEGORY, $toCategoryId);
		if ($owner === null || $toOwner === null) {
			throw new \InvalidArgumentException($this->l->t('Category not found'));
		}
		if ($owner !== $toOwner) {
			throw new \InvalidArgumentException($this->l->t('Money can only be moved between envelopes with the same owner'));
		}
		foreach ([$fromCategoryId, $toCategoryId] as $categoryId) {
			if (!$this->shareService->canManage($userId, ShareItem::TYPE_CATEGORY, $categoryId)) {
				throw new ReadOnlyShareException();
			}
		}

		$decimals = Currency::decimalsFor($this->currencyConversion->getBaseCurrency($owner));
		$rounded = is_finite($amount) ? MoneyCalculator::add('0', round($amount, $decimals), 8) : '0';
		if (MoneyCalculator::compare($rounded, '0', 8) <= 0 || MoneyCalculator::compare($rounded, '999999999999', 8) > 0) {
			throw new \InvalidArgumentException($this->l->t('Enter an amount above zero'));
		}

		$running = $this->carryoverService->runningEnvelopes($this->categoryMapper->findAll($owner), $month);
		if (!isset($running[$fromCategoryId], $running[$toCategoryId])) {
			throw new \InvalidArgumentException($this->l->t('Both categories need envelope budgeting turned on in that month'));
		}

		$note = trim((string)$note);
		$move = new EnvelopeMove();
		$move->setUserId($owner);
		$move->setFromCategoryId($fromCategoryId);
		$move->setToCategoryId($toCategoryId);
		$move->setAmount($rounded);
		$move->setMonth($month);
		$move->setNote($note === '' ? null : mb_substr($note, 0, 255));
		$move->setCreatedAt(date('Y-m-d H:i:s'));

		return $this->mapper->insert($move);
	}

	/**
	 * Delete a move: the money is back where it was.
	 *
	 * @throws \OCP\AppFramework\Db\DoesNotExistException|ReadOnlyShareException
	 */
	public function delete(string $userId, int $id): void {
		$move = $this->mapper->findById($id);
		if ($move->getUserId() !== $userId) {
			$sides = [$move->getFromCategoryId(), $move->getToCategoryId()];
			$visible = array_filter($sides, fn (?int $categoryId): bool => $categoryId !== null
				&& $this->shareService->resolveOwner($userId, ShareItem::TYPE_CATEGORY, $categoryId) === $move->getUserId());
			if ($visible === []) {
				throw new \OCP\AppFramework\Db\DoesNotExistException('Envelope move not found');
			}
			if (!$this->mayDelete($userId, $move)) {
				throw new ReadOnlyShareException();
			}
		}
		$this->mapper->delete($move);
	}

	/** Whether any move, by anyone, went in or out of the category. */
	public function hasMoves(int $categoryId, string $ownerId): bool {
		foreach ($this->mapper->findAll($ownerId) as $move) {
			if ($move->getFromCategoryId() === $categoryId || $move->getToCategoryId() === $categoryId) {
				return true;
			}
		}
		return false;
	}

	/**
	 * A category is being deleted. What it moved out stays where it went.
	 * What was moved in and not passed on goes back to the envelopes it came
	 * from, the latest first; the passed-on part stays spent by its source,
	 * so the money moved around always adds up.
	 */
	public function releaseCategory(int $categoryId, string $ownerId): void {
		$in = [];
		$out = [];
		foreach ($this->mapper->findAll($ownerId) as $move) {
			if ($move->getToCategoryId() === $categoryId) {
				$in[] = $move;
			} elseif ($move->getFromCategoryId() === $categoryId) {
				$out[] = $move;
			}
		}
		$total = static fn (array $moves): string => MoneyCalculator::sum(
			array_map(static fn (EnvelopeMove $move): string => (string)$move->getAmount(), $moves), 8
		);
		$toReturn = MoneyCalculator::subtract($total($in), $total($out), 8);

		foreach ($in as $move) {
			$amount = (string)$move->getAmount();
			if (MoneyCalculator::compare($toReturn, '0', 8) > 0) {
				$back = MoneyCalculator::compare($toReturn, $amount, 8) < 0 ? $toReturn : $amount;
				$toReturn = MoneyCalculator::subtract($toReturn, $back, 8);
				$amount = MoneyCalculator::subtract($amount, $back, 8);
			}
			if (MoneyCalculator::compare($amount, '0', 8) <= 0 || $move->getFromCategoryId() === null) {
				$this->mapper->delete($move);
				continue;
			}
			$move->setAmount($amount);
			$move->setToCategoryId(null);
			$this->mapper->update($move);
		}
		foreach ($out as $move) {
			if ($move->getToCategoryId() === null) {
				$this->mapper->delete($move);
				continue;
			}
			$move->setFromCategoryId(null);
			$this->mapper->update($move);
		}
	}

	/**
	 * Whose moves $userId sees: their own, all of them (null), and those of
	 * each person sharing categories with them, over the shared ones only.
	 *
	 * @return array<string, array<int, true>|null> owner => shared category ids
	 */
	private function ledgers(string $userId): array {
		$ledgers = [$userId => null];
		foreach ($this->shareService->getSharedCategories($userId) as $category) {
			$ledgers[(string)$category['userId']][(int)$category['id']] = true;
		}
		return $ledgers;
	}

	/** @param array<int, true> $shared */
	private function mayMove(string $userId, int $categoryId, array $shared): bool {
		return isset($shared[$categoryId]) && $this->shareService->canManage($userId, ShareItem::TYPE_CATEGORY, $categoryId);
	}

	private function mayDelete(string $userId, EnvelopeMove $move): bool {
		foreach ([$move->getFromCategoryId(), $move->getToCategoryId()] as $categoryId) {
			if ($categoryId !== null && !$this->shareService->canManage($userId, ShareItem::TYPE_CATEGORY, $categoryId)) {
				return false;
			}
		}
		return true;
	}

	/**
	 * A move as the list shows it, or null when $userId can see neither side.
	 * A side they can't see is marked hidden, not named.
	 *
	 * @param array<int, Category> $byId
	 * @param array<int, true> $running envelopes running in the move's month
	 * @param array<int, true>|null $shared
	 * @return array<string, mixed>|null
	 */
	private function describe(string $userId, EnvelopeMove $move, array $byId, array $running, ?array $shared, ?string $sharedBy): ?array {
		$sides = [];
		$seen = false;
		foreach (['from' => $move->getFromCategoryId(), 'to' => $move->getToCategoryId()] as $side => $categoryId) {
			$hidden = $categoryId !== null && $shared !== null && !isset($shared[$categoryId]);
			$seen = $seen || ($categoryId !== null && !$hidden);
			$sides[$side . 'CategoryId'] = $hidden ? null : $categoryId;
			$sides[$side . 'Name'] = $categoryId === null || $hidden ? null : ($byId[$categoryId] ?? null)?->getName();
			$sides[$side . 'Hidden'] = $hidden;
			// Its envelope was switched off, or on again later: the category
			// holds none of this money now
			$sides[$side . 'Counts'] = $categoryId === null || $hidden || isset($running[$categoryId]);
		}
		if ($shared !== null && !$seen) {
			return null;
		}

		return [
			'id' => $move->getId(),
			'date' => substr((string)$move->getCreatedAt(), 0, 10),
			'month' => $move->getMonth(),
			'amount' => MoneyCalculator::toFloat((string)$move->getAmount()),
			// Whoever wrote it may have named a category in it, so a recipient
			// reads it only with both sides shared with them: a deleted side
			// (null) may have been one they never saw
			'note' => $shared === null || ($sides['fromCategoryId'] !== null && $sides['toCategoryId'] !== null)
				? $move->getNote()
				: null,
			'sharedBy' => $sharedBy,
			'canDelete' => $shared === null || $this->mayDelete($userId, $move),
		] + $sides;
	}
}
