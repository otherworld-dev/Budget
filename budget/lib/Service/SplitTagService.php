<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\SplitTagMapper;
use OCA\Budget\Db\Tag;
use OCA\Budget\Db\TagMapper;
use OCA\Budget\Db\TransactionSplit;

/**
 * The tags on the parts of a split transaction (#496, #515).
 *
 * A part follows the rules of a whole transaction: it may carry the account
 * owner's global tags, and the tags of its own category's tag sets
 * (TransactionTagService). What is particular to parts is that saving a split
 * deletes and re-inserts every one of them, so the tags have to be carried
 * from the old parts to the new: see planTags().
 */
class SplitTagService {
	public function __construct(
		private SplitTagMapper $splitTagMapper,
		private TagMapper $tagMapper,
		private TransactionTagService $transactionTagService,
		private GranularShareService $granularShareService,
	) {
	}

	/**
	 * The tags on each of the given parts. The caller must already know the
	 * user may see their transactions.
	 *
	 * @param int[] $splitIds
	 * @return array<int, Tag[]> splitId => its tags, for the parts that have any
	 */
	public function getTagsForSplits(array $splitIds): array {
		$idsBySplit = $this->splitTagMapper->findTagIdsBySplits($splitIds);
		if ($idsBySplit === []) {
			return [];
		}

		$tags = [];
		$allTagIds = array_values(array_unique(array_merge(...array_values($idsBySplit))));
		foreach (array_chunk($allTagIds, 500) as $chunk) {
			$tags += $this->tagMapper->findByIds($chunk);
		}

		$result = [];
		foreach ($idsBySplit as $splitId => $tagIds) {
			$found = array_values(array_intersect_key($tags, array_flip($tagIds)));
			if ($found !== []) {
				$result[$splitId] = $found;
			}
		}
		return $result;
	}

	/**
	 * Put each part's tags on it, for the web interface.
	 *
	 * @param TransactionSplit[] $splits
	 * @return TransactionSplit[] the same parts
	 */
	public function attachTags(array $splits): array {
		$tags = $this->getTagsForSplits(array_map(static fn (TransactionSplit $s): int => (int)$s->getId(), $splits));
		foreach ($splits as $split) {
			$split->setTags($tags[(int)$split->getId()] ?? []);
		}
		return $splits;
	}

	/**
	 * The tags each submitted part is to be saved with, worked out before the
	 * old parts are deleted.
	 *
	 * A part that names its tags ('tagIds') gets those: a tag that is new to
	 * the part must be one the caller can see and one its category allows,
	 * and is refused otherwise. A part that says nothing about tags keeps the
	 * ones it has: the public API and older clients send no 'tagIds', and
	 * saving a split through them must not strip tags they were never shown.
	 * Which old part a new one continues is matchParts()'s decision.
	 *
	 * Either way a part that has moved to another category loses the old
	 * category's tags, and on a shared account the owner's tags the caller
	 * cannot see stay on.
	 *
	 * @param TransactionSplit[] $oldParts
	 * @param array<int|string, array{id?: mixed, categoryId: ?int, amount: string, description: ?string, tagIds?: array|null}> $newParts
	 * @return array<int|string, int[]> tag ids, by the new part's key
	 * @throws \InvalidArgumentException naming why a tag was refused
	 */
	public function planTags(array $oldParts, array $newParts, string $actingUserId, string $ownerId): array {
		$oldTags = $oldParts === []
			? []
			: $this->splitTagMapper->findTagIdsBySplits(array_map(static fn (TransactionSplit $s): int => (int)$s->getId(), $oldParts));
		$matches = $oldTags === [] ? [] : self::matchParts($oldParts, $newParts);

		$plan = [];
		foreach ($newParts as $key => $part) {
			$old = $matches[$key] ?? null;
			$plan[$key] = $this->resolve(
				$old !== null ? ($oldTags[(int)$old->getId()] ?? []) : [],
				$old?->getCategoryId(),
				$part['categoryId'],
				$part['tagIds'] ?? null,
				$actingUserId,
				$ownerId
			);
		}
		return $plan;
	}

	/**
	 * One part's tags after a change to it.
	 *
	 * @param int[]|null $tagIds the tags asked for, or null to say nothing about them
	 * @return int[]
	 * @throws \InvalidArgumentException
	 */
	public function planTagsForPart(TransactionSplit $old, ?int $newCategoryId, ?array $tagIds, string $actingUserId, string $ownerId): array {
		$current = $this->splitTagMapper->findTagIdsBySplits([(int)$old->getId()])[(int)$old->getId()] ?? [];
		return $this->resolve($current, $old->getCategoryId(), $newCategoryId, $tagIds, $actingUserId, $ownerId);
	}

	/**
	 * Store exactly these tags on a part. No check: the plan decided them.
	 *
	 * @param int[] $tagIds
	 */
	public function replaceTags(int $splitId, array $tagIds, bool $isNew = false): void {
		if (!$isNew) {
			$this->splitTagMapper->deleteBySplit($splitId);
		}
		if ($tagIds !== []) {
			$this->splitTagMapper->addTags($splitId, $tagIds, date('Y-m-d H:i:s'));
		}
	}

	/**
	 * What an import rule's add_tags actions leave on a part. As on a whole
	 * transaction, a tag the part's category doesn't allow is skipped rather
	 * than refused. A tag the whole transaction carries is not repeated on
	 * its parts: it already counts for them.
	 *
	 * @param int[] $current the part's tags now
	 * @param int[] $wholeTagIds the tags on the whole transaction
	 * @param array<int, array{tagIds?: array, behavior?: string}> $tagActions
	 * @return int[]
	 */
	public function applyRuleTags(array $current, ?int $oldCategoryId, ?int $newCategoryId, array $wholeTagIds, array $tagActions, string $userId): array {
		$kept = $this->stillAllowed($current, $oldCategoryId, $newCategoryId, $userId);
		$final = $kept;
		foreach ($tagActions as $action) {
			$tagIds = array_map('intval', (array)($action['tagIds'] ?? []));
			$final = ($action['behavior'] ?? 'merge') === 'merge' ? array_merge($final, $tagIds) : $tagIds;
		}
		$final = array_values(array_unique($final));
		$added = array_values(array_diff($final, $kept, $wholeTagIds));
		$usable = $this->transactionTagService->tagsUsableOn($newCategoryId, $added, $userId);

		return array_values(array_intersect($final, array_merge($kept, $usable)));
	}

	/**
	 * @param int[] $splitIds
	 * @return array<int, int[]>
	 */
	public function tagIdsBySplit(array $splitIds): array {
		return $this->splitTagMapper->findTagIdsBySplits($splitIds);
	}

	/**
	 * Which old part each submitted part continues, by the new part's key.
	 *
	 * The part's own id settles it when it is sent. Without one, the closest
	 * match wins: category, description and amount all the same; then the
	 * same category and description (the amount was changed); then the same
	 * category and amount (it was reworded). The last two only count when
	 * they single out one old part and one new, so tags never land on a part
	 * by guesswork. An old part is matched once.
	 *
	 * @param TransactionSplit[] $oldParts
	 * @param array<int|string, array{id?: mixed, categoryId: ?int, amount: string, description: ?string, tagIds?: array|null}> $newParts
	 * @return array<int|string, TransactionSplit>
	 */
	public static function matchParts(array $oldParts, array $newParts): array {
		$old = [];
		foreach ($oldParts as $part) {
			$old[(int)$part->getId()] = $part;
		}

		$matches = [];
		foreach ($newParts as $key => $part) {
			$id = (int)($part['id'] ?? 0);
			if (isset($old[$id])) {
				$matches[$key] = $old[$id];
				unset($old[$id]);
			}
		}

		$category = static fn (?int $id): string => $id === null ? '-' : (string)$id;
		$amount = static fn (?string $value): string => MoneyCalculator::add((string)$value, '0', 8);
		$passes = [
			[false, static fn (?int $c, ?string $d, ?string $a): string => $category($c) . '|' . $amount($a) . '|' . $d],
			[true, static fn (?int $c, ?string $d, ?string $a): string => $category($c) . '|' . $d],
			[true, static fn (?int $c, ?string $d, ?string $a): string => $category($c) . '|' . $amount($a)],
		];
		foreach ($passes as [$mustBeUnique, $keyOf]) {
			$oldByKey = [];
			foreach ($old as $id => $part) {
				$oldByKey[$keyOf($part->getCategoryId(), (string)$part->getDescription(), $part->getAmount())][] = $id;
			}
			$newByKey = [];
			foreach ($newParts as $key => $part) {
				if (!isset($matches[$key])) {
					$newByKey[$keyOf($part['categoryId'], (string)$part['description'], $part['amount'])][] = $key;
				}
			}
			foreach ($newByKey as $partKey => $keys) {
				$ids = $oldByKey[$partKey] ?? [];
				if ($mustBeUnique && (count($ids) !== 1 || count($keys) !== 1)) {
					continue;
				}
				foreach ($keys as $i => $key) {
					if (isset($ids[$i])) {
						$matches[$key] = $old[$ids[$i]];
						unset($old[$ids[$i]]);
					}
				}
			}
		}

		return $matches;
	}

	/**
	 * @param int[] $current
	 * @param int[]|null $wanted
	 * @return int[]
	 */
	private function resolve(array $current, ?int $oldCategoryId, ?int $newCategoryId, ?array $wanted, string $actingUserId, string $ownerId): array {
		$kept = $this->stillAllowed($current, $oldCategoryId, $newCategoryId, $ownerId);
		if ($wanted === null) {
			return $kept;
		}

		$wanted = array_values(array_unique(array_map('intval', $wanted)));
		$added = array_values(array_diff($wanted, $kept));
		if ($added !== []) {
			$this->granularShareService->requireUsableTags($actingUserId, $added);
			$this->transactionTagService->validateTagsForTransaction($newCategoryId, $added, $ownerId);
		}

		return array_values(array_unique(array_merge(
			$wanted,
			$this->transactionTagService->ownersTagsHiddenFrom($actingUserId, $ownerId, $kept)
		)));
	}

	/**
	 * The part's tags that survive its category: all of them while it stays
	 * put, only the ones the new category allows once it moves.
	 *
	 * @param int[] $current
	 * @return int[]
	 */
	private function stillAllowed(array $current, ?int $oldCategoryId, ?int $newCategoryId, string $ownerId): array {
		if ($current === [] || $oldCategoryId === $newCategoryId) {
			return $current;
		}
		return array_values(array_intersect($current, $this->transactionTagService->tagsUsableOn($newCategoryId, $current, $ownerId)));
	}
}
