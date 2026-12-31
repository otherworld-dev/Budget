<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCA\Budget\Service\MoneyCalculator;
use OCP\AppFramework\Db\QBMapper;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * @template-extends QBMapper<TransactionTag>
 */
class TransactionTagMapper extends QBMapper {
	public function __construct(IDBConnection $db) {
		parent::__construct($db, 'budget_transaction_tags', TransactionTag::class);
	}

	/**
	 * Find all transaction tags for a specific transaction
	 *
	 * @return TransactionTag[]
	 */
	public function findByTransaction(int $transactionId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('transaction_id', $qb->createNamedParameter($transactionId, IQueryBuilder::PARAM_INT)));

		return $this->findEntities($qb);
	}

	/**
	 * The tag ids on each of the given transactions: one query per 500
	 * transactions (old SQLite builds cap bound variables at 999) rather than
	 * one per transaction.
	 *
	 * @param int[] $transactionIds
	 * @return array<int, int[]> transactionId => tagIds, for the transactions that have any
	 */
	public function findTagIdsByTransactions(array $transactionIds): array {
		$ids = array_values(array_unique(array_map('intval', $transactionIds)));
		$byTransaction = [];
		foreach (array_chunk($ids, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('transaction_id', 'tag_id')
				->from($this->getTableName())
				->where($qb->expr()->in('transaction_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->orderBy('transaction_id')
				->addOrderBy('tag_id');

			$result = $qb->executeQuery();
			while ($row = $result->fetch()) {
				$byTransaction[(int)$row['transaction_id']][] = (int)$row['tag_id'];
			}
			$result->closeCursor();
		}

		return $byTransaction;
	}

	/**
	 * Find all transaction IDs that have any of the specified tags
	 * Used for filtering transactions by tags
	 *
	 * @param int[] $tagIds
	 * @param string $userId
	 * @return int[] Transaction IDs
	 */
	public function findTransactionIdsByTags(array $tagIds, string $userId): array {
		if (empty($tagIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();
		$qb->select('DISTINCT tt.transaction_id')
			->from($this->getTableName(), 'tt')
			->innerJoin('tt', 'budget_transactions', 't', $qb->expr()->eq('tt.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('tt.tag_id', $qb->createNamedParameter($tagIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

		$result = $qb->executeQuery();
		$transactionIds = $result->fetchAll(\PDO::FETCH_COLUMN);
		$result->closeCursor();

		return array_map('intval', $transactionIds);
	}

	/**
	 * Delete all tags for a specific transaction
	 *
	 * @param int $transactionId
	 * @return int Number of deleted rows
	 */
	public function deleteByTransaction(int $transactionId): int {
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('transaction_id', $qb->createNamedParameter($transactionId, IQueryBuilder::PARAM_INT)));

		return $qb->executeStatement();
	}

	/**
	 * Which of $tagIds each transaction already carries.
	 *
	 * Lets a bulk add skip the rows that are already tagged instead of
	 * inserting a duplicate join row. Chunked at 500 for the same reason as
	 * every other bulk query here -- a "select all matching" selection can
	 * hand us thousands of transaction ids and old SQLite builds cap bound
	 * variables at 999.
	 *
	 * @param int[] $transactionIds
	 * @param int[] $tagIds
	 * @return array<int, int[]> transactionId => tagIds already attached
	 */
	public function findExistingTagIdsByTransaction(array $transactionIds, array $tagIds): array {
		if (empty($transactionIds) || empty($tagIds)) {
			return [];
		}

		$existing = [];
		foreach (array_chunk($transactionIds, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('transaction_id', 'tag_id')
				->from($this->getTableName())
				->where($qb->expr()->in('transaction_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->andWhere($qb->expr()->in('tag_id', $qb->createNamedParameter($tagIds, IQueryBuilder::PARAM_INT_ARRAY)));

			$result = $qb->executeQuery();
			while ($row = $result->fetch()) {
				$existing[(int)$row['transaction_id']][] = (int)$row['tag_id'];
			}
			$result->closeCursor();
		}

		return $existing;
	}

	/**
	 * Detach a set of tags from a set of transactions, and from the parts of
	 * the ones that are split (#496): the tag filter finds a split by its
	 * parts, so it would stay in the list the tag was removed from.
	 *
	 * @param int[] $transactionIds
	 * @param int[] $tagIds
	 * @return int Number of deleted rows
	 */
	public function deleteByTransactionsAndTags(array $transactionIds, array $tagIds): int {
		if (empty($transactionIds) || empty($tagIds)) {
			return 0;
		}

		$deleted = 0;
		foreach (array_chunk($transactionIds, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->delete($this->getTableName())
				->where($qb->expr()->in('transaction_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->andWhere($qb->expr()->in('tag_id', $qb->createNamedParameter($tagIds, IQueryBuilder::PARAM_INT_ARRAY)));

			$deleted += $qb->executeStatement();

			$parts = $this->db->getQueryBuilder();
			$parts->select('id')
				->from('budget_tx_splits')
				->where($parts->expr()->in('transaction_id', $parts->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)));
			$result = $parts->executeQuery();
			$partIds = array_map(static fn (array $row) => (int)$row['id'], $result->fetchAll());
			$result->closeCursor();
			foreach (array_chunk($partIds, 500) as $partChunk) {
				$qb = $this->db->getQueryBuilder();
				$qb->delete('budget_split_tags')
					->where($qb->expr()->in('split_id', $qb->createNamedParameter($partChunk, IQueryBuilder::PARAM_INT_ARRAY)))
					->andWhere($qb->expr()->in('tag_id', $qb->createNamedParameter($tagIds, IQueryBuilder::PARAM_INT_ARRAY)));
				$deleted += $qb->executeStatement();
			}
		}

		return $deleted;
	}

	/**
	 * Take a tag that is being deleted off everything it is on: whole
	 * transactions and split parts.
	 *
	 * @param int $tagId
	 * @return int Number of whole transactions it was on
	 */
	public function deleteByTag(int $tagId): int {
		$this->db->executeStatement('DELETE FROM *PREFIX*budget_split_tags WHERE tag_id = ?', [$tagId]);

		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('tag_id', $qb->createNamedParameter($tagId, IQueryBuilder::PARAM_INT)));

		return $qb->executeStatement();
	}

	/**
	 * Batch insert transaction tags
	 *
	 * @param TransactionTag[] $transactionTags
	 * @return void
	 */
	public function insertBatch(array $transactionTags): void {
		if (empty($transactionTags)) {
			return;
		}

		foreach ($transactionTags as $transactionTag) {
			$this->insert($transactionTag);
		}
	}

	/**
	 * Get tag usage statistics (how many transactions use each tag, on the
	 * transaction itself or on a part of its split)
	 *
	 * @param string $userId
	 * @return array<int, int> tagId => count
	 */
	public function getTagUsageStats(string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('tt.tag_id', $qb->func()->count('tt.id', 'usage_count'))
			->from($this->getTableName(), 'tt')
			->innerJoin('tt', 'budget_transactions', 't', $qb->expr()->eq('tt.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->groupBy('tt.tag_id');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		$stats = [];
		foreach ($rows as $row) {
			$stats[(int)$row['tag_id']] = (int)$row['usage_count'];
		}

		// On a part only: a tag on both the parts and the transaction is one use
		$qb = $this->db->getQueryBuilder();
		$qb->select('st.tag_id')
			->selectAlias($qb->createFunction('COUNT(DISTINCT s.transaction_id)'), 'usage_count')
			->from('budget_split_tags', 'st')
			->innerJoin('st', 'budget_tx_splits', 's', $qb->expr()->eq('st.split_id', 's.id'))
			->innerJoin('s', 'budget_transactions', 't', $qb->expr()->eq('s.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			// From s: a join is written before the joins that hang off its left side
			->leftJoin('s', $this->getTableName(), 'tt', $qb->expr()->andX(
				$qb->expr()->eq('tt.transaction_id', 's.transaction_id'),
				$qb->expr()->eq('tt.tag_id', 'st.tag_id')
			))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->isNull('tt.id'))
			->groupBy('st.tag_id');

		$result = $qb->executeQuery();
		foreach ($result->fetchAll() as $row) {
			$tagId = (int)$row['tag_id'];
			$stats[$tagId] = ($stats[$tagId] ?? 0) + (int)$row['usage_count'];
		}
		$result->closeCursor();

		return $stats;
	}

	/**
	 * Delete all transaction tags for a user
	 *
	 * @param string $userId
	 * @return int Number of deleted rows
	 */
	public function deleteAll(string $userId): int {
		$qb = $this->db->getQueryBuilder();

		// Get all transaction tag IDs for this user first
		$qb->select('tt.id')
			->from($this->getTableName(), 'tt')
			->innerJoin('tt', 'budget_transactions', 't', $qb->expr()->eq('tt.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

		$result = $qb->executeQuery();
		$ids = $result->fetchAll(\PDO::FETCH_COLUMN);
		$result->closeCursor();

		if (empty($ids)) {
			return 0;
		}

		// Delete transaction tags
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->in('id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)));

		return $qb->executeStatement();
	}

	/** Account types a goal's money sits in, as against the ones it is paid from. */
	private const SAVINGS_TYPES = "('savings', 'money_market', 'investment', 'cryptocurrency')";

	/**
	 * Hold a savings goal's tag sum to what the goal is owed.
	 *
	 * With the goal's account linked, it is the tagged money that went in
	 * and out of that account. Without one, a linked transfer whose two legs
	 * both carry the tag counts once: a recurring transfer puts its tags on
	 * both legs, and the net of the two came to nothing, so a goal fed by
	 * monthly transfers stayed at 0.
	 *
	 * The leg that counts is the one on the savings side, as a linked
	 * account would hold it: money arriving in savings adds, money leaving
	 * savings comes off. Keeping the credit leg whatever the direction made
	 * a withdrawal from savings, arriving in the current account, raise the
	 * goal. When both accounts or neither are savings-type there is no
	 * savings side, and the money arriving counts, as before.
	 */
	private function scopeGoalContribution(IQueryBuilder $qb, ?int $accountId): void {
		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
			return;
		}
		$sav = self::SAVINGS_TYPES;
		$goalSide = "((a.type IN {$sav} AND la.type NOT IN {$sav})"
			. " OR (a.type IN {$sav} AND la.type IN {$sav} AND t.type = 'credit')"
			. " OR (a.type NOT IN {$sav} AND la.type NOT IN {$sav} AND t.type = 'credit'))";
		// Drop this row when it is the other half of a transfer whose linked
		// leg carries the same tag, as a whole or on one of its parts
		$qb->andWhere(
			'NOT EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_transactions') . ' lt'
			. ' INNER JOIN ' . $qb->getTableName('budget_accounts') . ' la ON la.id = lt.account_id'
			. " WHERE lt.id = t.linked_transaction_id AND NOT {$goalSide} AND ("
			. 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_transaction_tags') . ' ttl'
			. ' WHERE ttl.transaction_id = lt.id AND ttl.tag_id = tt.tag_id)'
			. ' OR EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_split_tags') . ' stl'
			. ' INNER JOIN ' . $qb->getTableName('budget_tx_splits') . ' sl ON sl.id = stl.split_id'
			. ' WHERE sl.transaction_id = lt.id AND stl.tag_id = tt.tag_id)))'
		);
	}

	/**
	 * What a savings goal linked to a tag has been paid: the net of
	 * everything carrying the tag.
	 *
	 * @param int $tagId
	 * @param string $userId
	 * @param int|null $accountId the goal's linked account, see scopeGoalContribution()
	 * @return float
	 */
	public function sumTransactionAmountsByTag(int $tagId, string $userId, ?int $accountId = null): float {
		return $this->sumByTag([$tagId], $userId, $accountId)[$tagId] ?? 0.0;
	}

	/**
	 * The part of that dated after the given day: what was saved lately.
	 */
	public function sumTransactionAmountsByTagSince(int $tagId, string $userId, ?int $accountId, string $after): float {
		return $this->sumByTag([$tagId], $userId, $accountId, $after)[$tagId] ?? 0.0;
	}

	/**
	 * The same for multiple tags at once, with no account linked.
	 *
	 * @param int[] $tagIds
	 * @param string $userId
	 * @return array<int, float> tagId => sum, for the tags on anything
	 */
	public function sumTransactionAmountsByTags(array $tagIds, string $userId): array {
		if (empty($tagIds)) {
			return [];
		}

		return $this->sumByTag($tagIds, $userId, null);
	}

	/**
	 * A transaction carrying the tag counts whole, and once, whatever its
	 * parts carry. Where only parts of a split carry it, those parts count
	 * (#496): two queries added up, never one join, which would repeat the
	 * transaction per part.
	 *
	 * @param int[] $tagIds
	 * @return array<int, float>
	 */
	private function sumByTag(array $tagIds, string $userId, ?int $accountId, ?string $after = null): array {
		$sums = [];
		foreach ([false, true] as $ofParts) {
			$qb = $this->db->getQueryBuilder();
			$alloc = $ofParts ? 's' : 't';
			// Net contribution per tag: credits add, debits subtract. Amounts
			// are stored as absolute values + a type, so summing raw amounts
			// counts deposits and withdrawals both as positive and over-states
			// the total (#264).
			$qb->select('tt.tag_id')
				->selectAlias($qb->createFunction("COALESCE(SUM(CASE WHEN t.type = 'credit' THEN {$alloc}.amount ELSE -{$alloc}.amount END), 0)"), 'amount_sum');
			if ($ofParts) {
				$qb->from('budget_split_tags', 'tt')
					->innerJoin('tt', 'budget_tx_splits', 's', $qb->expr()->eq('tt.split_id', 's.id'))
					->innerJoin('s', 'budget_transactions', 't', $qb->expr()->eq('s.transaction_id', 't.id'));
			} else {
				$qb->from($this->getTableName(), 'tt')
					->innerJoin('tt', 'budget_transactions', 't', $qb->expr()->eq('tt.transaction_id', 't.id'));
			}
			$qb->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
				->where($qb->expr()->in('tt.tag_id', $qb->createNamedParameter($tagIds, IQueryBuilder::PARAM_INT_ARRAY)))
				->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
				// Only count realized money — exclude not-yet-happened scheduled items.
				->andWhere($qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				));
			if ($ofParts) {
				$qb->andWhere(ReportScope::splitParentPredicate($qb))
					->andWhere('NOT EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_transaction_tags') . ' ttw'
						. ' WHERE ttw.transaction_id = t.id AND ttw.tag_id = tt.tag_id)');
			}
			if ($after !== null) {
				$qb->andWhere($qb->expr()->gt('t.date', $qb->createNamedParameter($after)));
			}
			$this->scopeGoalContribution($qb, $accountId);
			$qb->groupBy('tt.tag_id');

			$result = $qb->executeQuery();
			foreach ($result->fetchAll() as $row) {
				$tagId = (int)$row['tag_id'];
				$sums[$tagId] = MoneyCalculator::add($sums[$tagId] ?? '0', ReportScope::sqlMoney($row['amount_sum']), ReportScope::MERGE_SCALE);
			}
			$result->closeCursor();
		}

		return array_map([MoneyCalculator::class, 'toFloat'], $sums);
	}
}
