<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\QBMapper;
use OCP\DB\Exception as DbException;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * @template-extends QBMapper<MonthBudget>
 */
class MonthBudgetMapper extends QBMapper {
	public function __construct(IDBConnection $db) {
		parent::__construct($db, 'budget_month_bgts', MonthBudget::class);
	}

	/**
	 * Every one-month budget of the user's, or those of one month.
	 *
	 * @return MonthBudget[]
	 */
	public function findAll(string $userId, ?string $month = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)));
		if ($month !== null) {
			$qb->andWhere($qb->expr()->eq('month', $qb->createNamedParameter($month)));
		}
		return $this->findEntities($qb->orderBy('id'));
	}

	/** Set the category's amount for the month, in place of any it has. */
	public function put(string $userId, int $categoryId, string $month, string $amount): void {
		$budget = new MonthBudget();
		$budget->setUserId($userId);
		$budget->setCategoryId($categoryId);
		$budget->setMonth($month);
		$budget->setAmount($amount);
		if ($this->change($userId, $categoryId, $month, $amount) > 0) {
			return;
		}
		try {
			$this->insert($budget);
		} catch (DbException $e) {
			if ($e->getReason() !== DbException::REASON_UNIQUE_CONSTRAINT_VIOLATION) {
				throw $e;
			}
			// Set already: the same amount again (MySQL counts no change), or
			// an overlapping save got there first
			$this->change($userId, $categoryId, $month, $amount);
		}
	}

	private function change(string $userId, int $categoryId, string $month, string $amount): int {
		$qb = $this->db->getQueryBuilder();
		$qb->update($this->getTableName())
			->set('amount', $qb->createNamedParameter($amount))
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->eq('category_id', $qb->createNamedParameter($categoryId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('month', $qb->createNamedParameter($month)));
		return $qb->executeStatement();
	}

	/** Remove the category's amount for $month, or for every month. */
	public function remove(string $userId, int $categoryId, ?string $month = null): void {
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->eq('category_id', $qb->createNamedParameter($categoryId, IQueryBuilder::PARAM_INT)));
		if ($month !== null) {
			$qb->andWhere($qb->expr()->eq('month', $qb->createNamedParameter($month)));
		}
		$qb->executeStatement();
	}
}
