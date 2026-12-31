<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Import;

use OCA\Budget\Db\ImportRule;
use OCA\Budget\Db\Transaction;
use OCA\Budget\Db\TransactionSplit;
use OCA\Budget\Db\TransactionSplitMapper;
use OCA\Budget\Service\SplitTagService;
use OCA\Budget\Service\TransactionTagService;

/**
 * Import rules run over the parts of split transactions (#506).
 *
 * A rule is tested against a part's own description and amount, with
 * everything else (vendor, account, date, type, notes, reference) taken from
 * the transaction. A part without a description has none: it is not lent the
 * transaction's, or a rule on that text would put every part, and with it the
 * whole split, back into one category.
 *
 * The same goes for a rule that matches on the shared fields alone ("vendor
 * is Tesco"): it says nothing about one part rather than another. It fills in
 * a part that has no category yet, and leaves one the user has filed alone.
 *
 * On a part a rule can set the category and the description, and add tags.
 * Vendor, notes, account, type and the rest belong to the whole transaction
 * and are only ever changed by a match on the transaction itself. No action
 * touches a part's amount, so the parts always still add up.
 */
class SplitPartRules {
	/** The part's description column */
	private const DESCRIPTION_LENGTH = 255;

	public function __construct(
		private CriteriaEvaluator $criteriaEvaluator,
		private RuleActionApplicator $actionApplicator,
		private TransactionSplitMapper $splitMapper,
		private SplitTagService $splitTagService,
		private TransactionTagService $transactionTagService,
	) {
	}

	/**
	 * The parts of the split transactions among these.
	 *
	 * @param Transaction[] $transactions
	 * @return array<int, TransactionSplit[]> transactionId => parts, for those that have any
	 */
	public function partsOf(array $transactions): array {
		$ids = [];
		foreach ($transactions as $transaction) {
			// NULL predates the column: the parts settle it (#360)
			if ($transaction->getIsSplit() !== false) {
				$ids[] = (int)$transaction->getId();
			}
		}

		$parts = [];
		foreach ($this->splitMapper->findByTransactionIds($ids) as $transactionId => $rows) {
			foreach ($rows as $row) {
				$part = new TransactionSplit();
				$part->setId((int)$row['id']);
				$part->setTransactionId((int)$transactionId);
				$part->setCategoryId($row['categoryId']);
				$part->setAmount((string)$row['amount']);
				$part->setDescription($row['description']);
				$part->resetUpdatedFields();
				$parts[(int)$transactionId][] = $part;
			}
		}
		return $parts;
	}

	/**
	 * Whether criteria pick out this part.
	 *
	 * @param array|string|null $criteria
	 * @param array $transactionData the whole transaction's fields
	 */
	public function matches(array|string|null $criteria, int $schemaVersion, TransactionSplit $part, array $transactionData): bool {
		$description = (string)$part->getDescription();
		$data = ['description' => $description, 'amount' => (float)$part->getAmount()] + $transactionData;
		if (!$this->criteriaEvaluator->evaluate($criteria, $data, $schemaVersion)) {
			return false;
		}

		return $part->getCategoryId() === null || $this->isAboutThePart($criteria, $schemaVersion, $description, $data);
	}

	/**
	 * What the rules would do to a part, or null for nothing. Nothing is saved.
	 *
	 * @param ImportRule[] $rules highest priority first
	 * @param array $transactionData the whole transaction's fields, before any rule changed them
	 * @param int[] $wholeTagIds tags on the whole transaction, not to be repeated on a part
	 * @return array{categoryId: ?int, description: ?string, tagIds: ?int[], changes: array<string, array{old: mixed, new: mixed}>, rules: ImportRule[]}|null
	 */
	public function plan(Transaction $transaction, TransactionSplit $part, array $transactionData, array $rules, string $userId, array $wholeTagIds): ?array {
		$matching = [];
		foreach ($rules as $rule) {
			[$criteria, $version] = self::criteriaOf($rule);
			if ($this->matches($criteria, $version, $part, $transactionData)) {
				$matching[] = $rule;
				if ($rule->getStopProcessing() ?? true) {
					break;
				}
			}
		}
		if ($matching === []) {
			return null;
		}

		// The applicator works on a transaction: priority, "only if empty"
		// and stop processing then mean what they mean everywhere else
		$standIn = new Transaction();
		$standIn->setAccountId((int)$transaction->getAccountId());
		$standIn->setDescription((string)$part->getDescription());
		$standIn->setAmount((float)$part->getAmount());
		$standIn->setCategoryId($part->getCategoryId());
		$standIn->setIsSplit(false);
		$applied = $this->actionApplicator->applyRules($standIn, $matching, $userId, self::isPartAction(...));

		$changes = [];
		$categoryId = $standIn->getCategoryId();
		if ($categoryId !== $part->getCategoryId()) {
			$changes['category'] = ['old' => $part->getCategoryId(), 'new' => $categoryId];
		}
		$description = mb_substr((string)$standIn->getDescription(), 0, self::DESCRIPTION_LENGTH);
		if ($description !== (string)$part->getDescription()) {
			$changes['description'] = ['old' => $part->getDescription(), 'new' => $description];
		}

		$tagIds = null;
		if (isset($applied['_deferred_tags']) || isset($changes['category'])) {
			$partId = (int)$part->getId();
			$current = $this->splitTagService->tagIdsBySplit([$partId])[$partId] ?? [];
			$wanted = $this->splitTagService->applyRuleTags(
				$current, $part->getCategoryId(), $categoryId, $wholeTagIds, $applied['_deferred_tags'] ?? [], $userId
			);
			if (array_diff($wanted, $current) !== [] || array_diff($current, $wanted) !== []) {
				$tagIds = $wanted;
				$changes['tags'] = ['old' => $current, 'new' => $wanted];
			}
		}

		return $changes === [] ? null : [
			'categoryId' => $categoryId,
			'description' => isset($changes['description']) ? $description : $part->getDescription(),
			'tagIds' => $tagIds,
			'changes' => $changes,
			'rules' => $matching,
		];
	}

	/** Save a plan() on its part. */
	public function save(TransactionSplit $part, array $plan): void {
		$part->setCategoryId($plan['categoryId']);
		$part->setDescription($plan['description']);
		if ($part->getUpdatedFields() !== []) {
			$this->splitMapper->update($part);
		}
		if ($plan['tagIds'] !== null) {
			$this->splitTagService->replaceTags((int)$part->getId(), $plan['tagIds']);
		}
	}

	/** @return int[] the tags on the whole transaction */
	public function wholeTagIds(Transaction $transaction): array {
		$id = (int)$transaction->getId();
		return array_map(
			static fn ($tag): int => (int)$tag->getId(),
			$this->transactionTagService->getTagsForTransactions([$id])[$id] ?? []
		);
	}

	/**
	 * The tags a run would have put on the whole transaction by the time it
	 * reaches the parts, for a preview, which saves nothing.
	 *
	 * @param ImportRule[] $matchingRules the rules matching the transaction itself
	 * @return int[]
	 */
	public function wholeTagIdsAfter(Transaction $transaction, array $matchingRules, string $userId): array {
		$added = [];
		foreach ($matchingRules as $rule) {
			foreach ($rule->getParsedActions()['actions'] ?? [] as $action) {
				if (is_array($action) && ($action['type'] ?? null) === 'add_tags') {
					array_push($added, ...array_map('intval', (array)($action['value'] ?? [])));
				}
			}
		}
		return array_merge(
			$this->wholeTagIds($transaction),
			$this->transactionTagService->tagsUsableOn($transaction->getCategoryId(), $added, $userId)
		);
	}

	/** Whether an action makes sense for one part of a transaction. */
	private static function isPartAction(array $action): bool {
		$field = $action['field'] ?? 'description';
		return match ($action['type'] ?? null) {
			'set_category', 'set_description', 'add_tags' => true,
			'change_case', 'replace_text' => $field === 'description',
			'regex_replace' => $field === 'description' && ($action['target'] ?? $field) === 'description',
			default => false,
		};
	}

	/** @return array{0: array|string|null, 1: int} what a rule matches on, and its format */
	private static function criteriaOf(ImportRule $rule): array {
		return ($rule->getSchemaVersion() ?? 1) === 2
			? [$rule->getCriteria(), 2]
			: [['field' => $rule->getField(), 'pattern' => $rule->getPattern(), 'matchType' => $rule->getMatchType()], 1];
	}

	/**
	 * Whether matching criteria owe the match to the part itself: with the
	 * conditions on its amount and description taken as unmet, they no longer
	 * match. A part with no description has nothing for a condition on it to
	 * be about, so "description doesn't contain X" is no exception.
	 *
	 * @param array|string|null $criteria
	 */
	private function isAboutThePart(array|string|null $criteria, int $schemaVersion, string $description, array $data): bool {
		$ownFields = $description === '' ? ['amount'] : ['amount', 'description'];
		if ($schemaVersion !== 2) {
			return is_array($criteria) && in_array($criteria['field'] ?? null, $ownFields, true);
		}

		$tree = is_string($criteria) ? json_decode($criteria, true) : $criteria;
		if (!is_array($tree) || !is_array($tree['root'] ?? null)) {
			return false;
		}
		$shared = self::withoutConditionsOn($ownFields, $tree['root']);

		return $shared === null || !$this->criteriaEvaluator->evaluate(['root' => $shared] + $tree, $data, 2);
	}

	/**
	 * A criteria tree with the conditions on these fields taken as unmet, or
	 * null when that alone makes it impossible to match.
	 *
	 * @param string[] $fields
	 */
	private static function withoutConditionsOn(array $fields, array $node): ?array {
		if (!isset($node['operator'])) {
			return in_array($node['field'] ?? null, $fields, true) ? null : $node;
		}
		$children = is_array($node['conditions'] ?? null) ? $node['conditions'] : [];
		$kept = array_map(static fn ($child): ?array => is_array($child) ? self::withoutConditionsOn($fields, $child) : null, $children);
		if ($node['operator'] === 'AND') {
			return in_array(null, $kept, true) ? null : $node;
		}
		$kept = array_values(array_filter($kept, static fn (?array $child): bool => $child !== null));
		return $kept === [] ? null : ['conditions' => $kept] + $node;
	}
}
