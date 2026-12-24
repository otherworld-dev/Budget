<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\QBMapper;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * Links between split parts and tags. Rows go with their part
 * (TransactionSplitMapper::deleteByTransaction()) and with their tag
 * (TransactionTagMapper::deleteByTag()), the two places those are removed.
 *
 * @template-extends QBMapper<SplitTag>
 */
class SplitTagMapper extends QBMapper {
	public function __construct(IDBConnection $db) {
		parent::__construct($db, 'budget_split_tags', SplitTag::class);
	}

	/**
	 * The tag ids on each of the given parts, 500 parts a query (old SQLite
	 * builds cap bound variables at 999).
	 *
	 * @param int[] $splitIds
	 * @return array<int, int[]> splitId => tagIds, for the parts that have any
	 */
	public function findTagIdsBySplits(array $splitIds): array {
		$ids = array_values(array_unique(array_map('intval', $splitIds)));
		$bySplit = [];
		foreach (array_chunk($ids, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('split_id', 'tag_id')
				->from($this->getTableName())
				->where($qb->expr()->in('split_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->orderBy('split_id')
				->addOrderBy('tag_id');

			$result = $qb->executeQuery();
			while ($row = $result->fetch()) {
				$bySplit[(int)$row['split_id']][] = (int)$row['tag_id'];
			}
			$result->closeCursor();
		}

		return $bySplit;
	}

	/** Remove every tag from one part. */
	public function deleteBySplit(int $splitId): int {
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('split_id', $qb->createNamedParameter($splitId, IQueryBuilder::PARAM_INT)));

		return $qb->executeStatement();
	}

	/**
	 * Put tags on a part that has none of them yet.
	 *
	 * @param int[] $tagIds
	 */
	public function addTags(int $splitId, array $tagIds, string $now): void {
		foreach (array_unique(array_map('intval', $tagIds)) as $tagId) {
			$link = new SplitTag();
			$link->setSplitId($splitId);
			$link->setTagId($tagId);
			$link->setCreatedAt($now);
			$this->insert($link);
		}
	}
}
