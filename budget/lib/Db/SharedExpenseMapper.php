<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Db\QBMapper;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * @template-extends QBMapper<SharedExpense>
 */
class SharedExpenseMapper extends QBMapper {
	public function __construct(IDBConnection $db) {
		parent::__construct($db, 'budget_shared_expenses', SharedExpense::class);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function find(int $id, string $userId): SharedExpense {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)));

		return $this->findEntity($qb);
	}

	/**
	 * The expenses a contact has a split of. A contact has at most one split
	 * per expense, so none comes back twice.
	 *
	 * @return SharedExpense[]
	 */
	public function findByContact(int $contactId, string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('ex.*')
			->from($this->getTableName(), 'ex')
			->innerJoin('ex', 'budget_expense_shares', 'es', $qb->expr()->eq('es.expense_id', 'ex.id'))
			->where($qb->expr()->eq('es.contact_id', $qb->createNamedParameter($contactId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('es.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->eq('ex.user_id', $qb->createNamedParameter($userId)));

		return $this->findEntities($qb);
	}

	/**
	 * Delete the user's expenses that have no split left. An expense is only
	 * reachable through its splits, so one without any could never be seen or
	 * removed again.
	 *
	 * @return int how many were deleted
	 */
	public function deleteWithoutShares(string $userId): int {
		$qb = $this->db->getQueryBuilder();
		$qb->select('ex.id')
			->from($this->getTableName(), 'ex')
			->leftJoin('ex', 'budget_expense_shares', 'es', $qb->expr()->eq('es.expense_id', 'ex.id'))
			->where($qb->expr()->eq('ex.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->isNull('es.id'));

		$result = $qb->executeQuery();
		$ids = [];
		while ($row = $result->fetch()) {
			$ids[] = (int)$row['id'];
		}
		$result->closeCursor();

		$deleted = 0;
		foreach (array_chunk($ids, 500) as $chunk) {
			$del = $this->db->getQueryBuilder();
			$del->delete($this->getTableName())
				->where($del->expr()->in('id', $del->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)));
			$deleted += $del->executeStatement();
		}

		return $deleted;
	}
}
