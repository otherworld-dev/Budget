<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCA\Budget\Service\MoneyCalculator;
use OCA\Budget\Service\UserClock;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Db\QBMapper;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * @template-extends QBMapper<Transaction>
 */
class TransactionMapper extends QBMapper {
	private QueryFilterBuilder $filterBuilder;

	public function __construct(
		IDBConnection $db,
		?QueryFilterBuilder $filterBuilder = null,
		private ?UserClock $userClock = null,
	) {
		parent::__construct($db, 'budget_transactions', Transaction::class);
		$this->filterBuilder = $filterBuilder ?? new QueryFilterBuilder($db);
	}

	/**
	 * The date a report judges "arrived" by: the user's own (UserClock),
	 * null for ReportScope's server-date fallback when there is no user.
	 */
	private function reportToday(?string $userId): ?string {
		return $userId !== null && $userId !== '' ? $this->userClock?->today($userId) : null;
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function find(int $id, string $userId): Transaction {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

		return $this->findEntity($qb);
	}

	/**
	 * Map a caller-supplied set of transaction IDs to the categories of the
	 * ones the user actually owns.
	 *
	 * Bulk actions receive their IDs from the client, and "select all matching"
	 * materialises every matching ID browser-side -- so the list can run to
	 * thousands and must never be trusted. The keys of the result are the
	 * owned IDs (anything absent was not the user's), and the values gate
	 * category tags, which only apply to rows in the tag set's own category.
	 * A NULL value is a row with no category -- an uncategorised transaction,
	 * or a split parent, whose category is nulled when it is split.
	 *
	 * One scoped query beats find()-per-row; ids are chunked at 500 because
	 * old SQLite builds cap bound variables at 999.
	 *
	 * @param int[] $ids
	 * @return array<int, int|null> transactionId => categoryId, owned rows only
	 */
	public function findOwnedCategoryIds(array $ids, string $userId): array {
		if (empty($ids)) {
			return [];
		}

		$owned = [];
		foreach (array_chunk($ids, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('t.id', 't.category_id')
				->from($this->getTableName(), 't')
				->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
				->where($qb->expr()->in('t.id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

			$result = $qb->executeQuery();
			while ($row = $result->fetch()) {
				$owned[(int)$row['id']] = isset($row['category_id']) ? (int)$row['category_id'] : null;
			}
			$result->closeCursor();
		}

		return $owned;
	}

	/**
	 * The account each of a caller-supplied set of transactions sits in,
	 * for the ones in $accountIds (the accounts the caller can see).
	 *
	 * A bulk action on a shared account has to run as each row's account
	 * owner, so it needs the account of every row before it can group them;
	 * one query per 500 ids rather than a find per row. Ids outside
	 * $accountIds are simply absent from the result.
	 *
	 * @param int[] $ids
	 * @param int[] $accountIds
	 * @return array<int, int> transactionId => accountId
	 */
	public function findAccountIdsWithin(array $ids, array $accountIds): array {
		if (empty($ids) || empty($accountIds)) {
			return [];
		}

		$found = [];
		foreach (array_chunk($ids, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('id', 'account_id')
				->from($this->getTableName())
				->where($qb->expr()->in('id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
				->andWhere($qb->expr()->in('account_id', $qb->createNamedParameter(array_values($accountIds), IQueryBuilder::PARAM_INT_ARRAY)));

			$result = $qb->executeQuery();
			while ($row = $result->fetch()) {
				$found[(int)$row['id']] = (int)$row['account_id'];
			}
			$result->closeCursor();
		}

		return $found;
	}

	/**
	 * Find a transaction by ID without user scoping (for internal repair operations).
	 */
	public function findById(int $id): ?Transaction {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)));

		try {
			return $this->findEntity($qb);
		} catch (\OCP\AppFramework\Db\DoesNotExistException $e) {
			return null;
		}
	}

	/**
	 * Find all auto-generated cleared bill transactions for an account.
	 *
	 * @return Transaction[]
	 */
	public function findAutoGeneratedBillTransactions(int $accountId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->like('notes', $qb->createNamedParameter('Auto-generated from bill:%')))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('status')
				)
			)
			->orderBy('created_at', 'ASC')
			->addOrderBy('date', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Find credit-side transfer transactions that have a category assigned.
	 */
	public function findLinkedCreditsWithCategory(int $accountId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter('credit')))
			->andWhere($qb->expr()->isNotNull('linked_transaction_id'))
			->andWhere($qb->expr()->isNotNull('category_id'));

		return $this->findEntities($qb);
	}

	/**
	 * Split transactions that also carry a category of their own (#360).
	 *
	 * A split's categories belong on its parts and its own category_id must be
	 * NULL. The pre-#356 bulk edit, and every rule run until #360, wrote one
	 * anyway and left the parts in place — leaving a row that both claims a
	 * category and carries its own breakdown. Aggregates now count such a row
	 * once, through its parts, but the stale category is still there to be
	 * cleaned up, which is what RepairService uses this for.
	 *
	 * "Is a split" follows the same rule as everywhere else: the flag set, or
	 * unset on a row old enough to predate it — never a row explicitly marked
	 * unsplit, whose stray parts are not its own (#356).
	 *
	 * @return Transaction[]
	 */
	public function findCategorisedSplitParents(string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->isNotNull('t.category_id'))
			->andWhere(ReportScope::splitParentPredicate($qb))
			->andWhere(ReportScope::hasSplitPartsExpr($qb, 't'))
			->orderBy('t.date', 'DESC');

		return $this->findEntities($qb);
	}

	/**
	 * Bulk set reconciled flag for transactions in a specific account.
	 */
	public function bulkSetReconciled(int $accountId, array $transactionIds, bool $reconciled): int {
		if (empty($transactionIds)) {
			return 0;
		}

		$qb = $this->db->getQueryBuilder();
		$qb->update($this->getTableName())
			->set('reconciled', $qb->createNamedParameter($reconciled, IQueryBuilder::PARAM_BOOL))
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->in('id', $qb->createNamedParameter($transactionIds, IQueryBuilder::PARAM_INT_ARRAY)));

		return $qb->executeStatement();
	}

	/**
	 * Move every transaction in the given categories to No Category (null).
	 * Category assignment does not affect account balances, so this is a plain
	 * bulk UPDATE with no balance recompute. Used when deleting a category that
	 * still has transactions (#332). Returns the number of rows changed.
	 *
	 * No user scoping is applied (and none is possible in a single-table UPDATE
	 * — transactions are scoped by their account's owner via a join elsewhere):
	 * the ids are always the deleting owner's own categories, and category ids
	 * are globally unique, so this matches exactly the references that must be
	 * cleared before the category can be removed.
	 *
	 * @param int[] $categoryIds
	 */
	public function clearCategory(array $categoryIds): int {
		if (empty($categoryIds)) {
			return 0;
		}

		$qb = $this->db->getQueryBuilder();
		$qb->update($this->getTableName())
			->set('category_id', $qb->createNamedParameter(null, IQueryBuilder::PARAM_NULL))
			->where($qb->expr()->in('category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)));

		return $qb->executeStatement();
	}

	/**
	 * Find a transaction by ID scoped to visible account IDs (for shared access).
	 *
	 * @param int[] $visibleAccountIds
	 * @throws DoesNotExistException
	 */
	public function findForAccounts(int $id, array $visibleAccountIds): Transaction {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->in('t.account_id', $qb->createNamedParameter($visibleAccountIds, IQueryBuilder::PARAM_INT_ARRAY)));

		return $this->findEntity($qb);
	}

	/**
	 * @return Transaction[]
	 */
	public function findByAccount(int $accountId, string $userId, int $limit = 100, int $offset = 0): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC')
			->setMaxResults($limit)
			->setFirstResult($offset);

		return $this->findEntities($qb);
	}

	/**
	 * How many transactions belong to an account. Reported alongside the
	 * "account still has transactions" conflict so the client can name the
	 * number before offering to delete them too (#336).
	 */
	public function countByAccount(int $accountId, string $userId): int {
		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->createFunction('COUNT(*)'), 'cnt')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

		$result = $qb->executeQuery();
		$count = (int)$result->fetchOne();
		$result->closeCursor();

		return $count;
	}

	/**
	 * How an account's existing ledger splits between credit and debit, so an
	 * import preview can tell whether an all-one-way batch matches the account's
	 * habits or is a sign the direction got read wrong (#333).
	 *
	 * @return array{credit: int, debit: int}
	 */
	public function countByTypeForAccount(int $accountId, string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.type')
			->selectAlias($qb->createFunction('COUNT(*)'), 'cnt')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->groupBy('t.type');

		$result = $qb->executeQuery();
		$counts = ['credit' => 0, 'debit' => 0];
		while ($row = $result->fetch()) {
			$type = $row['type'] ?? '';
			if (isset($counts[$type])) {
				$counts[$type] = (int)$row['cnt'];
			}
		}
		$result->closeCursor();

		return $counts;
	}

	/**
	 * IDs of every transaction in an account, so the whole ledger can be
	 * deleted along with the account (#336). User-scoped through the account
	 * ownership join, like findByAccount().
	 *
	 * @return int[]
	 */
	public function findIdsByAccount(int $accountId, string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));

		$result = $qb->executeQuery();
		$ids = array_map('intval', array_column($result->fetchAll(), 'id'));
		$result->closeCursor();

		return $ids;
	}

	/**
	 * @return Transaction[]
	 */
	/**
	 * Get all cleared transactions for an account in chronological order.
	 * User-scoped through account ownership join.
	 *
	 * @return Transaction[]
	 */
	public function findAllClearedByAccount(int $accountId, string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			// "Cleared" here means balance-affecting: everything except scheduled.
			// Pending bank-sync holds count toward the balance like cleared ones.
			->andWhere($qb->expr()->orX(
				$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
				$qb->expr()->isNull('t.status')
			))
			->orderBy('t.date', 'ASC')
			->addOrderBy('t.id', 'ASC');

		return $this->findEntities($qb);
	}

	public function findByDateRange(int $accountId, string $startDate, string $endDate): array {
		return $this->findEntities($this->dateRangeQuery($accountId, $startDate, $endDate));
	}

	/**
	 * findByDateRange() as plain rows, newest first, for a caller that makes
	 * entities (Transaction::fromRow()) of only the few rows it needs.
	 *
	 * @return list<array<string, mixed>>
	 */
	public function findRowsByDateRange(int $accountId, string $startDate, string $endDate): array {
		$result = $this->dateRangeQuery($accountId, $startDate, $endDate)->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		return $rows;
	}

	private function dateRangeQuery(int $accountId, string $startDate, string $endDate): IQueryBuilder {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($endDate)))
			->orderBy('date', 'DESC')
			->addOrderBy('id', 'DESC');

		return $qb;
	}

	/**
	 * Find all transactions for a user (across all accounts)
	 * @return Transaction[]
	 */
	public function findAll(string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC');

		return $this->findEntities($qb);
	}

	/**
	 * Find all transactions for a user within a date range (across all accounts)
	 * @return Transaction[]
	 */
	public function findAllByUserAndDateRange(string $userId, string $startDate, string $endDate, ?int $accountId = null, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, $accountId !== null);
		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC');

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}

		return $this->findEntities($qb);
	}

	/**
	 * The date of each account's first transaction (Y-m-d), keyed by account
	 * id. Accounts without transactions are left out. The forecast reads it
	 * to know from when an account's history is complete.
	 *
	 * @param int[] $accountIds
	 * @return array<int, string>
	 */
	public function getFirstTransactionDates(array $accountIds): array {
		if ($accountIds === []) {
			return [];
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('account_id')
			->selectAlias($qb->func()->min('date'), 'first_date')
			->from($this->getTableName())
			->where($qb->expr()->in('account_id', $qb->createNamedParameter(array_map('intval', $accountIds), IQueryBuilder::PARAM_INT_ARRAY)))
			->groupBy('account_id');
		$result = $qb->executeQuery();
		$dates = [];
		while ($row = $result->fetch()) {
			$dates[(int)$row['account_id']] = substr((string)$row['first_date'], 0, 10);
		}
		$result->closeCursor();
		return $dates;
	}

	/**
	 * Whether any transaction or split part, in anyone's account, uses this
	 * category. Deliberately unscoped: a shared category can be used from the
	 * owner's accounts and every recipient's, and the one delete this guards
	 * (a Full control recipient removing a subcategory they added) must never
	 * leave any of them pointing at a deleted category.
	 */
	public function categoryInUseAnywhere(int $categoryId): bool {
		foreach (['budget_transactions', 'budget_tx_splits'] as $table) {
			$qb = $this->db->getQueryBuilder();
			$qb->select('id')
				->from($table)
				->where($qb->expr()->eq('category_id', $qb->createNamedParameter($categoryId, IQueryBuilder::PARAM_INT)))
				->setMaxResults(1);
			$result = $qb->executeQuery();
			$found = $result->fetchOne() !== false;
			$result->closeCursor();
			if ($found) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Every caller is a category-delete guard, so this sees every row on the
	 * category - scheduled ones and pension-funding legs included. It used
	 * the report scope, which hides those: a category used only by a bill's
	 * pre-booked payment or a future-dated row was deleted with no prompt,
	 * and the rows kept the dead id. Split-blind on purpose: a category used
	 * only by split parts stays deletable, and the delete clears those parts.
	 *
	 * @return Transaction[]
	 */
	public function findByCategory(int $categoryId, string $userId, int $limit = 100): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('t.category_id', $qb->createNamedParameter($categoryId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->orderBy('t.date', 'DESC')
			->setMaxResults($limit);

		return $this->findEntities($qb);
	}

	/**
	 * Get aggregate summary (count + total) for a single category.
	 *
	 * Split allocations count too. A split transaction carries no category of
	 * its own — its categories live on its budget_tx_splits rows — so without
	 * the second branch a category funded entirely by splits read as zero here
	 * while the budget and the reports showed the real figure (#359). The two
	 * branches are disjoint (a split parent's category_id is NULL), so nothing
	 * is counted twice, and each counts a transaction once however many of its
	 * parts land in the category.
	 *
	 * With $visibleAccountIds the rows are those in the accounts the viewer
	 * can see, whoever owns them, instead of $userId's own accounts: see
	 * scopeCategoryDetail().
	 *
	 * The total is positive in the category's natural direction, as
	 * getCategoryMonthlySpending() reports it: debits for an expense
	 * category, credits for an income one. Counting debits for both showed an
	 * income category's earnings as a negative total beside a positive chart
	 * (#422).
	 *
	 * @param int[]|null $visibleAccountIds
	 * @return array{count: int, total: float}
	 */
	public function getCategorySummary(string $userId, int $categoryId, ?array $categoryIds = null, ?array $visibleAccountIds = null, string $categoryType = 'expense'): array {
		// Use array of IDs (parent + children) if provided, otherwise single ID
		$ids = $categoryIds ?? [$categoryId];

		if ($visibleAccountIds === []) {
			return ['count' => 0, 'total' => 0.0];
		}

		// ($primaryType is strictly 'credit' or 'debit' — safe to interpolate.)
		$primaryType = $categoryType === 'income' ? 'credit' : 'debit';
		$direct = $this->getCategoryDirectSummary($userId, $ids, $primaryType, $visibleAccountIds);
		$split = $this->getCategorySplitSummary($userId, $ids, $primaryType, $visibleAccountIds);

		return [
			'count' => $direct['count'] + $split['count'],
			'total' => $direct['total'] + $split['total'],
		];
	}

	/**
	 * The account scope of the Category Details queries.
	 *
	 * A category shared with someone is read as its owner ($userId), and
	 * scoping to the owner's accounts showed the person it was shared with
	 * every one of them, including accounts never shared with them (their
	 * rows, totals and monthly figures). Given the viewer's visible
	 * accounts, the rows are the ones in those accounts, as on the
	 * transactions list the panel's View All opens.
	 *
	 * @param int[]|null $visibleAccountIds never empty here: callers return early
	 */
	private function scopeCategoryDetail(IQueryBuilder $qb, string $userId, ?array $visibleAccountIds): void {
		if ($visibleAccountIds !== null) {
			$qb->andWhere($qb->expr()->in('a.id', $qb->createNamedParameter(array_map('intval', $visibleAccountIds), IQueryBuilder::PARAM_INT_ARRAY)));
		} else {
			$qb->andWhere($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)));
		}
	}

	/**
	 * @param int[] $ids
	 * @param 'credit'|'debit' $primaryType the direction counted as positive
	 * @param int[]|null $visibleAccountIds
	 * @return array{count: int, total: float}
	 */
	private function getCategoryDirectSummary(string $userId, array $ids, string $primaryType, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->func()->count('t.id'), 'count')
			->selectAlias($qb->createFunction(
				"SUM(CASE WHEN t.type = '{$primaryType}' THEN t.amount ELSE -t.amount END)"
			), 'total')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		$qb->andWhere($qb->expr()->in('t.category_id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		// Leave a transaction whose parts speak for it to the companion query
		// below — the direct/split partition directRowPredicate() explains (#360).
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		$result = $qb->executeQuery();
		$row = $result->fetch();
		$result->closeCursor();

		return [
			'count' => (int)($row['count'] ?? 0),
			'total' => (float)($row['total'] ?? 0),
		];
	}

	/**
	 * The same summary drawn from split allocations. Companion to
	 * getCategoryDirectSummary — see getCategorySummary (#359).
	 *
	 * @param int[] $ids
	 * @param 'credit'|'debit' $primaryType the direction counted as positive
	 * @param int[]|null $visibleAccountIds
	 * @return array{count: int, total: float}
	 */
	private function getCategorySplitSummary(string $userId, array $ids, string $primaryType, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->selectAlias($qb->createFunction(
				"SUM(CASE WHEN t.type = '{$primaryType}' THEN s.amount ELSE -s.amount END)"
			), 'total')
			->from('budget_tx_splits', 's')
			->innerJoin('s', $this->getTableName(), 't', $qb->expr()->eq('s.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		$qb->andWhere($qb->expr()->in('s.category_id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere(ReportScope::splitParentPredicate($qb));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		$result = $qb->executeQuery();
		$row = $result->fetch();
		$result->closeCursor();

		return [
			'count' => (int)($row['count'] ?? 0),
			'total' => (float)($row['total'] ?? 0),
		];
	}

	/**
	 * Get monthly spending breakdown for a single category.
	 *
	 * Split allocations are added month by month, for the reason spelled out on
	 * getCategorySummary: the categories of a split live on its parts, so a
	 * chart drawn from category_id alone leaves them out (#359).
	 *
	 * With $byDay the rows are per day instead ('month' holds Y-m-d), for a
	 * caller that folds them into budget months under a custom start day.
	 * $visibleAccountIds scopes like getCategorySummary().
	 *
	 * @param int[]|null $visibleAccountIds
	 * @return array<array{month: string, total: float, count: int, splitCount: int}>
	 */
	public function getCategoryMonthlySpending(string $userId, int $categoryId, int $months = 6, ?array $categoryIds = null, ?string $startDate = null, ?string $endDate = null, ?int $accountId = null, string $categoryType = 'expense', bool $byDay = false, ?array $visibleAccountIds = null): array {
		if (!$startDate) {
			$startDate = date('Y-m-01', strtotime("-{$months} months"));
		}
		if (!$endDate) {
			$endDate = date('Y-m-d');
		}

		$ids = $categoryIds ?? [$categoryId];

		if ($visibleAccountIds === []) {
			return [];
		}

		// Report the magnitude in the category's natural direction as positive:
		// expense categories sum debits, income categories sum credits (#265).
		// ($primaryType is strictly 'credit' or 'debit' — safe to interpolate.)
		$primaryType = $categoryType === 'income' ? 'credit' : 'debit';
		$bucketExpr = $byDay ? 'CAST(t.date AS CHAR(10))' : ReportScope::monthExpr();

		$qb = $this->db->getQueryBuilder();
		$qb->select($qb->createFunction($bucketExpr . ' as month'))
			->selectAlias($qb->createFunction(
				"SUM(CASE WHEN t.type = '{$primaryType}' THEN t.amount ELSE -t.amount END)"
			), 'total')
			->selectAlias($qb->func()->count('t.id'), 'count')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('t.category_id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}

		// Leave a transaction whose parts speak for it to the companion query
		// below — the direct/split partition directRowPredicate() explains (#360).
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		$qb->groupBy($qb->createFunction($bucketExpr))
			->orderBy($qb->createFunction($bucketExpr), 'ASC');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$direct = array_map(fn ($row) => [
			'month' => $row['month'],
			'total' => (float)($row['total'] ?? 0),
			'count' => (int)($row['count'] ?? 0),
			'splitCount' => 0,
		], $data);

		$split = $this->getCategorySplitMonthlySpending(
			$userId, $ids, $startDate, $endDate, $accountId, $primaryType, $bucketExpr, $visibleAccountIds
		);

		return $this->mergeCategoryMonthlySeries($direct, $split);
	}

	/**
	 * The monthly series drawn from split allocations. Companion to
	 * getCategoryMonthlySpending (#359).
	 *
	 * @param int[] $ids
	 * @param int[]|null $visibleAccountIds
	 * @return array<array{month: string, total: float, count: int, splitCount: int}>
	 */
	private function getCategorySplitMonthlySpending(
		string $userId,
		array $ids,
		string $startDate,
		string $endDate,
		?int $accountId,
		string $primaryType,
		string $bucketExpr,
		?array $visibleAccountIds = null,
	): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select($qb->createFunction($bucketExpr . ' as month'))
			->selectAlias($qb->createFunction(
				"SUM(CASE WHEN t.type = '{$primaryType}' THEN s.amount ELSE -s.amount END)"
			), 'total')
			->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->from('budget_tx_splits', 's')
			->innerJoin('s', $this->getTableName(), 't', $qb->expr()->eq('s.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('s.category_id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere(ReportScope::splitParentPredicate($qb));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		$qb->groupBy($qb->createFunction($bucketExpr));

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		return array_map(fn ($row) => [
			'month' => $row['month'],
			'total' => (float)($row['total'] ?? 0),
			'count' => (int)($row['count'] ?? 0),
			'splitCount' => (int)($row['count'] ?? 0),
		], $data);
	}

	/**
	 * Merge the direct and split monthly series by month, summing totals and
	 * counts and keeping the months in ascending order.
	 *
	 * @param array<array{month: string, total: float, count: int, splitCount: int}> $direct
	 * @param array<array{month: string, total: float, count: int, splitCount: int}> $split
	 * @return array<array{month: string, total: float, count: int, splitCount: int}>
	 */
	private function mergeCategoryMonthlySeries(array $direct, array $split): array {
		if (empty($split)) {
			return $direct;
		}

		$byMonth = [];
		foreach ([$direct, $split] as $series) {
			foreach ($series as $row) {
				$month = (string)$row['month'];
				if (!isset($byMonth[$month])) {
					$byMonth[$month] = ['month' => $month, 'total' => 0.0, 'count' => 0, 'splitCount' => 0];
				}
				$byMonth[$month]['total'] += (float)$row['total'];
				$byMonth[$month]['count'] += (int)$row['count'];
				$byMonth[$month]['splitCount'] += (int)$row['splitCount'];
			}
		}

		ksort($byMonth);

		return array_values($byMonth);
	}

	/**
	 * The rows behind a category's figures, for the Category Details panel.
	 *
	 * Deliberately NOT findByCategory(): that one is also the category-delete
	 * guard, and teaching it about splits would make a category referenced by a
	 * split row impossible to delete — deleteWithReassign() clears
	 * budget_transactions.category_id and never touches budget_tx_splits, so the
	 * guard would keep refusing forever. Leave it alone.
	 *
	 * A split transaction appears once, carrying the share of it that belongs to
	 * the category ('amount') alongside the whole transaction
	 * ('transactionAmount'), so the panel can list what it counted (#359).
	 * $visibleAccountIds scopes like getCategorySummary().
	 *
	 * @param int[] $categoryIds
	 * @param int[]|null $visibleAccountIds
	 * @return array<array<string, mixed>>
	 */
	public function findCategoryTransactionRows(string $userId, array $categoryIds, int $limit = 5, ?array $visibleAccountIds = null): array {
		if (empty($categoryIds) || $limit < 1 || $visibleAccountIds === []) {
			return [];
		}

		$rows = array_merge(
			$this->findCategoryDirectRows($userId, $categoryIds, $limit, $visibleAccountIds),
			$this->findCategorySplitRows($userId, $categoryIds, $limit, $visibleAccountIds)
		);

		// Each branch is already its own top-$limit, so the global top-$limit is
		// inside their union. Sort on the same keys both branches ordered by.
		usort($rows, fn (array $a, array $b) => [$b['date'], $b['id']] <=> [$a['date'], $a['id']]);

		return array_slice($rows, 0, $limit);
	}

	/**
	 * @param int[] $categoryIds
	 * @param int[]|null $visibleAccountIds
	 * @return array<array<string, mixed>>
	 */
	private function findCategoryDirectRows(string $userId, array $categoryIds, int $limit, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id', 't.date', 't.description', 't.vendor', 't.type', 't.amount', 't.account_id', 't.status', 't.category_id')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('t.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		// Same partition complement the badge (getCategoryTransactionCounts)
		// applies: a row the pre-#360 bulk edit stamped with BOTH a category_id
		// AND split parts is a split parent, not a direct row, so it must not
		// be double-listed here on top of its entry in findCategorySplitRows()
		// below — the direct/split partition directRowPredicate() explains (#360).
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		// The id tiebreaker matters: without it, which of several same-day rows
		// the panel showed was arbitrary and could change between renders.
		$qb->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC')
			->setMaxResults($limit);

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		return array_map(fn ($row) => [
			'id' => (int)$row['id'],
			'date' => (string)$row['date'],
			'description' => $row['description'] ?? '',
			'vendor' => $row['vendor'] ?? null,
			'type' => (string)$row['type'],
			'amount' => (float)$row['amount'],
			'transactionAmount' => (float)$row['amount'],
			'accountId' => (int)$row['account_id'],
			'status' => $row['status'] ?? null,
			'categoryId' => isset($row['category_id']) ? (int)$row['category_id'] : null,
			'isSplit' => false,
			'splitPartCount' => 0,
		], $data);
	}

	/**
	 * @param int[] $categoryIds
	 * @param int[]|null $visibleAccountIds
	 * @return array<array<string, mixed>>
	 */
	private function findCategorySplitRows(string $userId, array $categoryIds, int $limit, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id', 't.date', 't.description', 't.vendor', 't.type', 't.amount', 't.account_id', 't.status')
			->selectAlias($qb->func()->sum('s.amount'), 'portion')
			->selectAlias($qb->func()->count('s.id'), 'part_count')
			->from('budget_tx_splits', 's')
			->innerJoin('s', $this->getTableName(), 't', $qb->expr()->eq('s.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('s.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere(ReportScope::splitParentPredicate($qb));
		$this->scopeCategoryDetail($qb, $userId, $visibleAccountIds);

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedAccounts($qb);

		// Every selected column is grouped explicitly rather than leaning on the
		// primary key's functional dependency, which PostgreSQL and MySQL's
		// ONLY_FULL_GROUP_BY disagree about.
		$qb->groupBy('t.id', 't.date', 't.description', 't.vendor', 't.type', 't.amount', 't.account_id', 't.status')
			->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC')
			->setMaxResults($limit);

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		return array_map(fn ($row) => [
			'id' => (int)$row['id'],
			'date' => (string)$row['date'],
			'description' => $row['description'] ?? '',
			'vendor' => $row['vendor'] ?? null,
			'type' => (string)$row['type'],
			'amount' => (float)($row['portion'] ?? 0),
			'transactionAmount' => (float)$row['amount'],
			'accountId' => (int)$row['account_id'],
			'status' => $row['status'] ?? null,
			'categoryId' => null,
			'isSplit' => true,
			'splitPartCount' => (int)($row['part_count'] ?? 0),
		], $data);
	}

	/**
	 * Get transaction counts per category for a user (all time)
	 * @return array<int, int> categoryId => count
	 */
	public function getCategoryTransactionCounts(string $userId, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.category_id')
			->selectAlias($qb->func()->count('t.id'), 'count')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));
		// Category management count keeps excluded accounts (not a report aggregate) (#286)
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);
		$qb->andWhere($qb->expr()->isNotNull('t.category_id'));

		// A transaction whose parts speak for it is counted by the companion
		// query below, never here — the same partition the spending queries
		// use (see directRowPredicate), so a row carrying both a category and
		// parts is counted once.
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));

		$qb->groupBy('t.category_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$counts = [];
		foreach ($data as $row) {
			$counts[(int)$row['category_id']] = (int)$row['count'];
		}

		foreach ($this->getCategorySplitTransactionCounts($userId, $visibleAccountIds) as $categoryId => $count) {
			$counts[$categoryId] = ($counts[$categoryId] ?? 0) + $count;
		}

		return $counts;
	}

	/**
	 * How many transactions reach each category through a split part.
	 *
	 * Companion to getCategoryTransactionCounts — the badge on the Categories
	 * tree counted only a transaction's own category, so a category funded
	 * entirely by split receipts read 0 beside a Category Details panel that
	 * has listed those transactions since #359 (#360).
	 *
	 * COUNT(DISTINCT t.id) because a receipt with two parts in one category is
	 * one transaction in it, not two.
	 *
	 * @param int[]|null $visibleAccountIds
	 * @return array<int, int> categoryId => count
	 */
	private function getCategorySplitTransactionCounts(string $userId, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('s.category_id')
			->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->from('budget_tx_splits', 's')
			->innerJoin('s', $this->getTableName(), 't', $qb->expr()->eq('s.transaction_id', 't.id'))
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		// Matches the direct query: category management counts keep accounts
		// flagged out of reports, because this is not a report aggregate (#286).
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);
		$qb->andWhere($qb->expr()->isNotNull('s.category_id'))
			->andWhere(ReportScope::splitParentPredicate($qb));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));

		$qb->groupBy('s.category_id');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		$counts = [];
		foreach ($rows as $row) {
			$counts[(int)$row['category_id']] = (int)$row['count'];
		}

		return $counts;
	}

	/**
	 * Check if transaction with import ID already exists
	 */
	public function existsByImportId(int $accountId, string $importId): bool {
		$qb = $this->db->getQueryBuilder();
		$qb->select($qb->func()->count('*'))
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('import_id', $qb->createNamedParameter($importId)));

		$result = $qb->executeQuery();
		$count = $result->fetchOne();
		$result->closeCursor();

		return $count > 0;
	}

	/**
	 * Whether the account holds any row whose import ID starts with $prefix,
	 * e.g. "enablebanking:" once a bank sync has imported into it.
	 *
	 * Escapes through the connection: the query builder only gained
	 * escapeLikeParameter() in Nextcloud 31.
	 */
	public function hasImportIdPrefix(int $accountId, string $prefix): bool {
		$qb = $this->db->getQueryBuilder();
		$qb->select('id')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->like('import_id', $qb->createNamedParameter($this->db->escapeLikeParameter($prefix) . '%')))
			->setMaxResults(1);

		$result = $qb->executeQuery();
		$found = $result->fetchOne();
		$result->closeCursor();

		return $found !== false;
	}

	/**
	 * Find a single transaction by account + import ID, or null if none.
	 */
	public function findByImportId(int $accountId, string $importId): ?Transaction {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('import_id', $qb->createNamedParameter($importId)))
			->setMaxResults(1);

		try {
			return $this->findEntity($qb);
		} catch (\OCP\AppFramework\Db\DoesNotExistException $e) {
			return null;
		}
	}

	/**
	 * Every import ID an account holds, for an import to check its rows
	 * against in memory instead of one query per row.
	 *
	 * @return string[]
	 */
	public function findImportIds(int $accountId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('import_id')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->isNotNull('import_id'));

		$result = $qb->executeQuery();
		$ids = [];
		while (($importId = $result->fetchOne()) !== false) {
			$ids[] = (string)$importId;
		}
		$result->closeCursor();

		return $ids;
	}

	/**
	 * An account's rows dated within [$from, $to], as plain arrays, for an
	 * import to compare a file's rows against. Scheduled placeholders are left
	 * out: a row read from a statement or an export is never one. import_vendor
	 * is the payee the import stored, NULL when not known (#399).
	 *
	 * @return array<int, array{id: int, date: string, amount: string, type: string, description: ?string, vendor: ?string, reference: ?string, notes: ?string, import_id: ?string, import_vendor: ?string}>
	 */
	public function findImportComparables(int $accountId, string $from, string $to): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('id', 'date', 'amount', 'type', 'description', 'vendor', 'reference', 'notes', 'import_id', 'import_vendor')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($to)))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('status'),
				$qb->expr()->neq('status', $qb->createNamedParameter('scheduled'))
			))
			->orderBy('id', 'ASC');

		$result = $qb->executeQuery();
		$rows = [];
		while ($row = $result->fetch()) {
			$rows[] = [
				'id' => (int)$row['id'],
				'date' => substr((string)$row['date'], 0, 10),
				'amount' => (string)$row['amount'],
				'type' => (string)$row['type'],
				'description' => $row['description'] ?? null,
				'vendor' => $row['vendor'] ?? null,
				'reference' => $row['reference'] ?? null,
				'notes' => $row['notes'] ?? null,
				'import_id' => $row['import_id'] ?? null,
				'import_vendor' => $row['import_vendor'] ?? null,
			];
		}
		$result->closeCursor();

		return $rows;
	}

	/**
	 * Find pending transactions on an account that were imported by a given
	 * provider (import_id prefixed with "provider:"). Used to reconcile
	 * pending bank-sync holds against their later posted versions.
	 *
	 * @return Transaction[]
	 */
	public function findPendingImported(int $accountId, string $importPrefix): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('status', $qb->createNamedParameter('pending')))
			->andWhere($qb->expr()->like('import_id', $qb->createNamedParameter(
				$this->db->escapeLikeParameter($importPrefix) . '%'
			)))
			->orderBy('date', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Get recent import batches grouped by import_id prefix and date.
	 * Returns summary of recent imports: account, count, date range.
	 */
	public function getRecentImports(string $userId, int $limit = 10): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('a.name AS account_name', 'a.id AS account_id')
			->selectAlias($qb->func()->count('t.id'), 'count')
			->selectAlias($qb->func()->min('t.date'), 'min_date')
			->selectAlias($qb->func()->max('t.date'), 'max_date')
			->selectAlias($qb->func()->max('t.created_at'), 'imported_at')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->isNotNull('t.import_id'))
			->andWhere($qb->expr()->neq('t.import_id', $qb->createNamedParameter('')))
			->groupBy('a.id', 'a.name',
				$qb->createFunction('SUBSTR(CAST(t.created_at AS CHAR(20)), 1, 10)'))
			->orderBy($qb->createFunction('MAX(t.created_at)'), 'DESC')
			->setMaxResults($limit);

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		return $data;
	}

	/**
	 * @return Transaction[]
	 */
	public function findUncategorized(string $userId, int $limit = 100): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->isNull('t.category_id'))
			// A split parent has no category of its own by design, so it is
			// not "uncategorised" — its splits carry the categories (#356).
			// A NULL-flag row that actually HAS parts is a split parent too;
			// listing it for categorisation is how damaged rows (category +
			// parts both set) get created (#360). See directRowPredicate.
			->andWhere(ReportScope::directRowPredicate($qb))
			->orderBy('t.date', 'DESC')
			->setMaxResults($limit);

		return $this->findEntities($qb);
	}

	/**
	 * Search transactions by description, vendor or notes.
	 *
	 * @param int[]|null $visibleAccountIds Scope by account IDs (own + shared) instead of userId
	 * @return Transaction[]
	 */
	public function search(string $userId, string $query, int $limit = 100, int $offset = 0, ?array $visibleAccountIds = null): array {
		$qb = $this->db->getQueryBuilder();
		// iLike + lowered pattern: plain LIKE is case-sensitive on PostgreSQL and SQLite
		$searchPattern = '%' . $this->db->escapeLikeParameter(mb_strtolower($query)) . '%';

		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		// List/search views still show excluded accounts' transactions (#286)
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);

		$qb->andWhere(
			$qb->expr()->orX(
				$qb->expr()->iLike('t.description', $qb->createNamedParameter($searchPattern)),
				$qb->expr()->iLike('t.vendor', $qb->createNamedParameter($searchPattern)),
				$qb->expr()->iLike('t.notes', $qb->createNamedParameter($searchPattern))
			)
		)
			->orderBy('t.date', 'DESC')
			->setMaxResults($limit)
			->setFirstResult($offset);

		return $this->findEntities($qb);
	}

	/**
	 * Find transactions with filters, pagination and sorting
	 */
	/**
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs instead of userId (for shared access)
	 */
	public function findWithFilters(string $userId, array $filters, int $limit, int $offset, ?array $visibleAccountIds = null): array {
		if (!empty($filters['inReports'])) {
			$filters['today'] = $this->reportToday($userId);
		}
		// Main query
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		// List/search views still show excluded accounts' transactions (#286)
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);

		// Apply filters using the filter builder
		$this->filterBuilder->applyTransactionFilters($qb, $filters, 't');

		// Count query - reuse filter builder for consistency
		$countQb = $this->db->getQueryBuilder();
		$countQb->select($countQb->func()->count('t.id'))
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $countQb->expr()->eq('t.account_id', 'a.id'));

		ReportScope::applyUserScope($countQb, $userId, $visibleAccountIds, true);

		// Apply same filters to count query
		$this->filterBuilder->applyTransactionFilters($countQb, $filters, 't');

		$countResult = $countQb->executeQuery();
		$total = (int)$countResult->fetchOne();
		$countResult->closeCursor();

		// Apply sorting and pagination
		$this->filterBuilder->applySorting($qb, $filters['sort'] ?? null, $filters['direction'] ?? null, 't');
		$this->filterBuilder->applyPagination($qb, $limit, $offset);

		$this->joinListColumns($qb);

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		// Convert to array format with extra fields
		$transactions = array_map(static fn (array $row): array => self::listRow($row), $rows);

		return [
			'transactions' => $transactions,
			'total' => $total
		];
	}

	/**
	 * The ids of every transaction findWithFilters() matches, in its order
	 * (the requested sort, then id), for the CSV export to read in batches
	 * with findListRowsByIds(). A row the tag filter's join repeats is
	 * repeated here as well, as findWithFilters() lists it.
	 *
	 * The export used to page findWithFilters() with OFFSET, which sorted the
	 * whole ledger again and counted the matches for every batch of 1,000:
	 * 12 s for 63,000 rows, 107 s for 136,000 (T6-2).
	 *
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs instead of userId
	 * @return int[]
	 */
	public function findOrderedIdsWithFilters(string $userId, array $filters, ?array $visibleAccountIds = null): array {
		if (!empty($filters['inReports'])) {
			$filters['today'] = $this->reportToday($userId);
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		// Same scope, filters and sort as findWithFilters()
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);
		$this->filterBuilder->applyTransactionFilters($qb, $filters, 't');
		$this->filterBuilder->applySorting($qb, $filters['sort'] ?? null, $filters['direction'] ?? null, 't');

		$result = $qb->executeQuery();
		$ids = [];
		while ($row = $result->fetch()) {
			$ids[] = (int)$row['id'];
		}
		$result->closeCursor();

		return $ids;
	}

	/**
	 * findWithFilters()'s rows for the given transactions, keyed by id, in
	 * no particular order. Still scoped to what the user may see.
	 *
	 * @param int[] $ids at most 1,000
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs instead of userId
	 * @return array<int, array<string, mixed>>
	 */
	public function findListRowsByIds(string $userId, array $ids, ?array $visibleAccountIds = null): array {
		if ($ids === []) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('t.id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)));
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);
		$this->joinListColumns($qb);

		$result = $qb->executeQuery();
		$rows = [];
		while ($row = $result->fetch()) {
			$listRow = self::listRow($row);
			$rows[$listRow['id']] = $listRow;
		}
		$result->closeCursor();

		return $rows;
	}

	/**
	 * The names the transactions list shows beside each row: its account,
	 * its category, and the account a transfer's other side is in. Also
	 * whether the row's bill still exists.
	 */
	private function joinListColumns(IQueryBuilder $qb): void {
		// Also select account name and currency
		$qb->addSelect('a.name as account_name', 'a.currency as account_currency');

		// Also join and select category name
		$qb->leftJoin('t', 'budget_categories', 'c', $qb->expr()->eq('t.category_id', 'c.id'));
		$qb->addSelect('c.name as category_name');

		// Join linked transaction's account for transfer display
		$qb->leftJoin('t', $this->getTableName(), 'lt', $qb->expr()->eq('t.linked_transaction_id', 'lt.id'));
		$qb->leftJoin('lt', 'budget_accounts', 'la', $qb->expr()->eq('lt.account_id', 'la.id'));
		$qb->addSelect('la.id as linked_account_id', 'la.name as linked_account_name');

		// Payments of a bill deleted by an older version still carry its
		// id. The row menu offers Link to bill for those, and Unlink from
		// bill only while the bill is there (#399).
		$qb->leftJoin('t', 'budget_bills', 'lb', $qb->expr()->eq('t.bill_id', 'lb.id'));
		$qb->addSelect('lb.id as live_bill_id');
	}

	/**
	 * One row of the transactions list (and of the CSV export), from a row of
	 * a query that joined joinListColumns().
	 *
	 * @param array<string, mixed> $row
	 * @return array<string, mixed>
	 */
	private static function listRow(array $row): array {
		return [
			'id' => (int)$row['id'],
			'accountId' => (int)$row['account_id'],
			'categoryId' => $row['category_id'] ? (int)$row['category_id'] : null,
			'date' => $row['date'],
			'description' => $row['description'],
			'vendor' => $row['vendor'],
			'amount' => (float)$row['amount'],
			'type' => $row['type'],
			'reference' => $row['reference'],
			'notes' => $row['notes'],
			'importId' => $row['import_id'],
			'reconciled' => (bool)$row['reconciled'],
			'createdAt' => $row['created_at'],
			'updatedAt' => $row['updated_at'],
			'linkedTransactionId' => $row['linked_transaction_id'] ? (int)$row['linked_transaction_id'] : null,
			// Tri-state: NULL predates the is_split column (#360) and must
			// stay NULL here so attachSplitDetails() can tell "no parts
			// came back" apart from "the export said this wasn't a split".
			'isSplit' => isset($row['is_split']) ? (bool)$row['is_split'] : null,
			'billId' => ($row['bill_id'] ?? null) ? (int)$row['bill_id'] : null,
			// The row names a bill that no longer exists (joinListColumns())
			'billDeleted' => (int)($row['bill_id'] ?? 0) !== 0 && array_key_exists('live_bill_id', $row) && $row['live_bill_id'] === null,
			'status' => $row['status'] ?? 'cleared',
			'excludedFromForecast' => (bool)($row['excluded_from_forecast'] ?? false),
			'pensionContribId' => ($row['pension_contrib_id'] ?? null) ? (int)$row['pension_contrib_id'] : null,
			'investTxId' => ($row['invest_tx_id'] ?? null) ? (int)$row['invest_tx_id'] : null,
			'investMove' => (bool)($row['invest_move'] ?? false),
			'accountName' => $row['account_name'],
			'accountCurrency' => $row['account_currency'] ?? 'USD',
			'categoryName' => $row['category_name'],
			'linkedAccountId' => ($row['linked_account_id'] ?? null) ? (int)$row['linked_account_id'] : null,
			'linkedAccountName' => $row['linked_account_name'] ?? null,
		];
	}

	/**
	 * IDs of every transaction matching the given filters — the unpaginated
	 * counterpart of findWithFilters() (same user scope, same filter builder),
	 * used by the client's "select all matching" bulk selection. Also counts
	 * bill-generated rows so the delete confirmation can warn about them.
	 *
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs instead of userId
	 * @return array{ids: int[], billCount: int}
	 */
	public function findIdsWithFilters(string $userId, array $filters, ?array $visibleAccountIds = null): array {
		if (!empty($filters['inReports'])) {
			$filters['today'] = $this->reportToday($userId);
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id', 't.bill_id')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));

		// List/search views still show excluded accounts' transactions (#286)
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, true);

		$this->filterBuilder->applyTransactionFilters($qb, $filters, 't');

		$result = $qb->executeQuery();
		// Deduplicate: the tag filter's inner join can emit a row per matching tag
		$ids = [];
		$billCount = 0;
		while ($row = $result->fetch()) {
			$id = (int)$row['id'];
			if (isset($ids[$id])) {
				continue;
			}
			$ids[$id] = true;
			if (!empty($row['bill_id'])) {
				$billCount++;
			}
		}
		$result->closeCursor();

		return ['ids' => array_keys($ids), 'billCount' => $billCount];
	}

	/**
	 * Get spending summary by category for a period
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions when filtering by tags
	 */
	/**
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs instead of userId
	 * @param bool $netOpposite When true, the opposite direction is netted off
	 *                          (the signed CASE getCategorySpendingBatch uses)
	 *                          instead of filtered out. The Budget page's Spent
	 *                          reads this query, and filtering by type meant a
	 *                          refund credit in an expense category never
	 *                          reduced the bar while Category Details on the
	 *                          same screen netted it (#361). The spending
	 *                          report/pie consumers stay gross by default.
	 *                          Netting widens membership: a category whose only
	 *                          activity is opposite-direction appears with a
	 *                          negative total, and 'count' counts BOTH
	 *                          directions, not just the primary one.
	 * @param bool $includeUncategorized When true, money with no category (a
	 *                                   split part with none included) comes back as one
	 *                                   more row with a null id, flagged 'uncategorized',
	 *                                   so a report's category rows add up to its total.
	 * @param bool $forBudget when true, accounts left out of budgets don't
	 *                        count (#503), unless $accountId selects one
	 */
	public function getSpendingSummary(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		array $tagIds = [],
		bool $includeUntagged = true,
		bool $excludeTransfers = false,
		?array $visibleAccountIds = null,
		string $transactionType = 'debit',
		bool $netOpposite = false,
		bool $includeUncategorized = false,
		bool $forBudget = false,
	): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('c.id', 'c.name', 'c.color', 'c.icon');
		if ($netOpposite) {
			$qb->selectAlias($qb->createFunction(
				ReportScope::signedAmountSum($qb, $transactionType, 't.amount')
			), 'total');
		} else {
			$qb->selectAlias($qb->func()->sum('t.amount'), 'total');
		}
		$qb->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));
		// A LEFT join keeps money with no category (c.id NULL); the exclusion
		// below never drops it, since a missing category is never excluded
		if ($includeUncategorized) {
			$qb->leftJoin('t', 'budget_categories', 'c', $qb->expr()->eq('t.category_id', 'c.id'));
		} else {
			$qb->innerJoin('t', 'budget_categories', 'c', $qb->expr()->eq('t.category_id', 'c.id'));
		}

		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, $accountId !== null);
		if ($forBudget && $accountId === null) {
			ReportScope::excludeBudgetExcludedAccounts($qb);
		}

		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));

		if (!$netOpposite) {
			$qb->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter($transactionType)));
		}

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedCategories($qb, 'c', $userId);

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}

		if ($excludeTransfers) {
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		// Apply tag filtering if requested
		ReportScope::applyTagFilter($qb, $tagIds, $includeUntagged);

		// Leave the transactions the split query below speaks for to it — the
		// direct/split partition directRowPredicate() explains (#360). The
		// join to budget_categories already drops a properly split parent
		// (category_id NULL), but not a damaged row that kept both.
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		$qb->groupBy('c.id', 'c.name', 'c.color', 'c.icon')
			->orderBy('total', 'DESC');

		$result = $qb->executeQuery();
		$summary = $result->fetchAll();
		$result->closeCursor();

		// Split transactions carry no category of their own (the parent's
		// category is nulled when it's split); their per-category amounts live
		// in budget_transaction_splits. Add those so split allocations count
		// toward category spending/budgets like ordinary transactions (#297).
		$splitSummary = $this->getSplitSpendingSummary(
			$userId, $startDate, $endDate, $accountId, $tagIds,
			$includeUntagged, $excludeTransfers, $visibleAccountIds, $transactionType,
			$netOpposite, $includeUncategorized, $forBudget
		);

		return $this->mergeSpendingSummaries($summary, $splitSummary);
	}

	/**
	 * Per-category totals from transaction splits, honouring the same filters
	 * as getSpendingSummary (applied to the split's parent transaction).
	 * Companion to getSpendingSummary — see #297.
	 */
	private function getSplitSpendingSummary(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId,
		array $tagIds,
		bool $includeUntagged,
		bool $excludeTransfers,
		?array $visibleAccountIds,
		string $transactionType,
		bool $netOpposite = false,
		bool $includeUncategorized = false,
		bool $forBudget = false,
	): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('c.id', 'c.name', 'c.color', 'c.icon');
		if ($netOpposite) {
			// The split's amount is signed by its parent's direction (#361)
			$qb->selectAlias($qb->createFunction(
				ReportScope::signedAmountSum($qb, $transactionType, 's.amount')
			), 'total');
		} else {
			$qb->selectAlias($qb->func()->sum('s.amount'), 'total');
		}
		$qb->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->innerJoin('t', 'budget_tx_splits', 's', $qb->expr()->eq('s.transaction_id', 't.id'));
		if ($includeUncategorized) {
			$qb->leftJoin('s', 'budget_categories', 'c', $qb->expr()->eq('s.category_id', 'c.id'));
		} else {
			$qb->innerJoin('s', 'budget_categories', 'c', $qb->expr()->eq('s.category_id', 'c.id'));
		}

		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, $accountId !== null);
		if ($forBudget && $accountId === null) {
			ReportScope::excludeBudgetExcludedAccounts($qb);
		}

		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere(ReportScope::splitParentPredicate($qb));

		if (!$netOpposite) {
			$qb->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter($transactionType)));
		}

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		ReportScope::excludeReportExcludedCategories($qb, 'c', $userId);

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}

		if ($excludeTransfers) {
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		ReportScope::applyTagFilter($qb, $tagIds, $includeUntagged, 's');

		$qb->groupBy('c.id', 'c.name', 'c.color', 'c.icon');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		return $rows;
	}

	/**
	 * Merge direct- and split-spending summaries by category, summing totals
	 * and counts, and re-sort by total descending (matching getSpendingSummary).
	 */
	private function mergeSpendingSummaries(array $direct, array $split): array {
		if (empty($split)) {
			return array_map(self::flagUncategorized(...), $direct);
		}

		// Uncategorised money (null id) keys as 0; category ids start at 1
		$byId = [];
		foreach ($direct as $row) {
			$byId[(int)($row['id'] ?? 0)] = $row;
		}
		foreach ($split as $row) {
			$id = (int)($row['id'] ?? 0);
			if (isset($byId[$id])) {
				// Through MoneyCalculator, never a float + (#274)
				$byId[$id]['total'] = MoneyCalculator::toFloat(MoneyCalculator::add(
					ReportScope::sqlMoney($byId[$id]['total']), ReportScope::sqlMoney($row['total']), ReportScope::MERGE_SCALE
				));
				$byId[$id]['count'] = (int)$byId[$id]['count'] + (int)$row['count'];
			} else {
				$byId[$id] = $row;
			}
		}

		$merged = array_map(self::flagUncategorized(...), array_values($byId));
		usort($merged, fn ($a, $b) => (float)$b['total'] <=> (float)$a['total']);

		return $merged;
	}

	/**
	 * Mark the row getSpendingSummary(includeUncategorized: true) keeps for
	 * money with no category. The label is the renderer's to translate.
	 */
	private static function flagUncategorized(array $row): array {
		if (($row['id'] ?? null) === null) {
			$row['id'] = null;
			$row['name'] = null;
			$row['uncategorized'] = true;
		}
		return $row;
	}

	/**
	 * Get aggregated income/expenses per account for a date range (avoids N+1)
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions when filtering by tags
	 * @return array<int, array{income: float, expenses: float, count: int}>
	 */
	public function getAccountSummaries(
		string $userId,
		string $startDate,
		string $endDate,
		array $tagIds = [],
		bool $includeUntagged = true,
		?array $visibleAccountIds = null,
		bool $includeReportExcluded = false,
	): array {
		$qb = $this->db->getQueryBuilder();
		// The parts' share of a transaction that only its parts' tags let in (#496)
		$amount = ReportScope::applyTagFilterToWholes($qb, $tagIds, $includeUntagged);

		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN ' . $amount . ' ELSE 0 END)'),
				'income'
			)
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'debit\' THEN ' . $amount . ' ELSE 0 END)'),
				'expenses'
			)
			->selectAlias($qb->createFunction('COUNT(DISTINCT t.id)'), 'count')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'));
		// A specific (possibly report-excluded) account selected upstream must still
		// produce its summary; only the all-accounts view drops excluded ones (#309).
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, $includeReportExcluded);
		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));

		$qb->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$summaries = [];
		foreach ($data as $row) {
			$summaries[(int)$row['account_id']] = [
				'income' => (float)$row['income'],
				'expenses' => (float)$row['expenses'],
				'count' => (int)$row['count']
			];
		}

		return $summaries;
	}

	/**
	 * Get aggregate transfer totals (linked transactions) for a user in a date range.
	 * Used to subtract transfers from all-accounts aggregation to avoid double-counting.
	 *
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions when filtering by tags
	 * @return array{income: float, expenses: float}
	 */
	public function getTransferTotals(
		string $userId,
		string $startDate,
		string $endDate,
		array $tagIds = [],
		bool $includeUntagged = true,
		?array $visibleAccountIds = null,
	): array {
		$qb = $this->db->getQueryBuilder();
		// The parts' share of a transaction that only its parts' tags let in (#496)
		$amount = ReportScope::applyTagFilterToWholes($qb, $tagIds, $includeUntagged);

		// Count ALL linked transfers. A transfer between accounts (including a
		// debt payment to a credit card/loan) is an internal money movement, not
		// income or expense, so both sides are deducted from the totals (#262).
		$qb->selectAlias(
			$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN ' . $amount . ' ELSE 0 END)'),
			'income'
		)
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'debit\' THEN ' . $amount . ' ELSE 0 END)'),
				'expenses'
			)
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			// Require the linked counterpart to exist (excludes dangling links)
			->innerJoin('t', $this->getTableName(), 'lt', $qb->expr()->eq('t.linked_transaction_id', 'lt.id'));
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds);
		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere($qb->expr()->isNotNull('t.linked_transaction_id'));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));

		$result = $qb->executeQuery();
		$row = $result->fetch();
		$result->closeCursor();

		return [
			'income' => (float)($row['income'] ?? 0),
			'expenses' => (float)($row['expenses'] ?? 0),
		];
	}

	/**
	 * Get aggregate transfer totals grouped by account.
	 * Used for currency-aware transfer deduction in multi-currency aggregation.
	 *
	 * @param int[] $tagIds Optional tag filter (OR logic)
	 * @param bool $includeUntagged Include untagged transactions when filtering by tags
	 * @return array<int, array{income: float, expenses: float}> accountId => totals
	 */
	public function getTransferTotalsByAccount(
		string $userId,
		string $startDate,
		string $endDate,
		array $tagIds = [],
		bool $includeUntagged = true,
		?array $visibleAccountIds = null,
	): array {
		$qb = $this->db->getQueryBuilder();
		// The parts' share of a transaction that only its parts' tags let in (#496)
		$amount = ReportScope::applyTagFilterToWholes($qb, $tagIds, $includeUntagged);

		// Count ALL linked transfers (see getTransferTotals) — transfers are never
		// income or expense, regardless of the account types involved (#262).
		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN ' . $amount . ' ELSE 0 END)'),
				'income'
			)
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'debit\' THEN ' . $amount . ' ELSE 0 END)'),
				'expenses'
			)
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->innerJoin('t', $this->getTableName(), 'lt', $qb->expr()->eq('t.linked_transaction_id', 'lt.id'));
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds);
		$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere($qb->expr()->isNotNull('t.linked_transaction_id'));

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));

		$qb->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$totals = [];
		foreach ($data as $row) {
			$totals[(int)$row['account_id']] = [
				'income' => (float)($row['income'] ?? 0),
				'expenses' => (float)($row['expenses'] ?? 0),
			];
		}

		return $totals;
	}

	/**
	 * Get spending totals for multiple categories at once (avoids N+1)
	 * @param int[] $categoryIds
	 * @return array<int, float> categoryId => total spending
	 */
	/**
	 * Get NET spending per category for a set of category IDs.
	 *
	 * Net in the direction of $transactionType: money moving the other way is
	 * subtracted, so a refund reduces what a category has spent. A £216.90
	 * phone bill with £158.61 of credits back reports £58.29, which is what
	 * getCategorySummary() has always reported for the same category — the
	 * budget surfaces were the odd ones out, counting the gross figure and
	 * showing a category as over budget on money that had come back (#361).
	 *
	 * Counts money held directly on a transaction and money held on a split's
	 * parts, the same way getSpendingSummary() has since #297. Splitting a
	 * transaction nulls its own category_id and moves the categories onto
	 * budget_tx_splits, so the direct query below cannot match a split parent
	 * however it is written — the second query is the only way that money is
	 * seen. Without it every budget surface fed from here (the progress bars,
	 * the budget report and its exports, the spending-anomaly digest) read low
	 * while the spending charts, split-aware since v2.33.0, read the truth
	 * (#360).
	 *
	 * The two queries partition the transactions between them: the direct one
	 * takes those with no parts to speak for them, the companion takes those
	 * with parts. Relying on a split parent's category_id being NULL is not
	 * enough — the pre-#356 bulk edit ("filter by Uncategorized, select all,
	 * set a category") stamped a category onto split parents and left their
	 * split rows intact, and nothing has ever repaired those rows, so they are
	 * still in users' databases. Such a row satisfies both queries and would
	 * otherwise be counted at its full amount AND part by part.
	 *
	 * Callers must not add split allocations again on top of this.
	 *
	 * When $excludeDeductedTransfers is true, excludes ALL linked transfers
	 * (which getTransferTotals() also fully deducts), since a transfer is never
	 * income or expense — including debt payments to a credit card/loan (#262).
	 *
	 * Without $userId the categories alone decide what counts, in every
	 * account: projects rely on that, so what the people a category is shared
	 * with file under it counts too. With $userId the query is held to that
	 * user's accounts, or to $visibleAccountIds (own + shared) when given, the
	 * same scope the Budget page's spent figures use (#551).
	 *
	 * With $excludeReportCategories the report choke point applies as well:
	 * categories flagged excluded_from_reports (and, given $userId, the ones
	 * that user muted) report nothing, split parts included (#219). For the
	 * report-style consumers (anomaly detection, year over year); the budget
	 * surfaces leave it off, since a category can be budgeted yet kept out of
	 * reports.
	 *
	 * With $forBudget accounts left out of budgets don't count either
	 * (#503), unless $accountId selects one.
	 *
	 * @param int[]|null $visibleAccountIds
	 */
	public function getCategorySpendingBatch(array $categoryIds, string $startDate, string $endDate, string $transactionType = 'debit', ?int $accountId = null, bool $excludeDeductedTransfers = false, ?string $userId = null, ?array $visibleAccountIds = null, bool $excludeReportCategories = false, bool $forBudget = false): array {
		if (empty($categoryIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();

		$qb->select('t.category_id')
			->selectAlias($qb->createFunction(
				ReportScope::signedAmountSum($qb, $transactionType, 't.amount')
			), 'total')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('t.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));

		$this->scopeCategorySpendingBatch($qb, $accountId, $userId, $visibleAccountIds, $forBudget);

		if ($excludeDeductedTransfers) {
			// All linked transfers are deducted by getTransferTotals(), so keep
			// only non-transfer transactions here to avoid double-counting (#262).
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		if ($excludeReportCategories) {
			ReportScope::leftJoinExcludeReportCategories($qb, 't', 'exc', $userId);
		}

		// Leave the transactions the companion query speaks for to it — the
		// direct/split partition directRowPredicate() explains (#360).
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		$qb->groupBy('t.category_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$spending = [];
		foreach ($data as $row) {
			$spending[(int)$row['category_id']] = (float)$row['total'];
		}

		foreach ($this->getSplitCategorySpendingBatch(
			$categoryIds, $startDate, $endDate, $transactionType, $accountId, $excludeDeductedTransfers,
			$userId, $visibleAccountIds, $excludeReportCategories, $forBudget
		) as $categoryId => $total) {
			// Money accumulates through MoneyCalculator, never float + (#274)
			$spending[$categoryId] = MoneyCalculator::toFloat(MoneyCalculator::add(
				ReportScope::sqlMoney($spending[$categoryId] ?? 0.0), ReportScope::sqlMoney($total), ReportScope::MERGE_SCALE
			));
		}

		return $spending;
	}

	/**
	 * The account scope shared by getCategorySpendingBatch() and its split
	 * companion, so the direct and split halves can never disagree on it.
	 *
	 * A selected account narrows the user's scope rather than replacing it:
	 * the account id arrives straight from the request, so with the user
	 * scope dropped any account id at all — someone else's included — was
	 * read. A selected account keeps its transactions even when it is flagged
	 * out of reports, as everywhere else (#309).
	 *
	 * @param int[]|null $visibleAccountIds
	 */
	private function scopeCategorySpendingBatch(IQueryBuilder $qb, ?int $accountId, ?string $userId, ?array $visibleAccountIds, bool $forBudget): void {
		if ($userId !== null) {
			// Held to the accounts the user can see (#551); drops the
			// report-excluded accounts as well unless one is selected
			ReportScope::applyUserScope($qb, $userId, $visibleAccountIds, $accountId !== null);
		} elseif ($accountId === null) {
			// All-accounts batch: drop accounts flagged out of reports/budgets (#286)
			ReportScope::excludeReportExcludedAccounts($qb);
		}
		if ($forBudget && $accountId === null) {
			ReportScope::excludeBudgetExcludedAccounts($qb);
		}
		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		}
	}

	/**
	 * Per-category totals from transaction splits, honouring the same filters
	 * as getCategorySpendingBatch (applied to the split's parent transaction).
	 * Companion to it — see #360, and getSplitSpendingSummary for the same
	 * shape against getSpendingSummary.
	 *
	 * @param int[] $categoryIds
	 * @return array<int, float> categoryId => total
	 */
	private function getSplitCategorySpendingBatch(
		array $categoryIds,
		string $startDate,
		string $endDate,
		string $transactionType,
		?int $accountId,
		bool $excludeDeductedTransfers,
		?string $userId = null,
		?array $visibleAccountIds = null,
		bool $excludeReportCategories = false,
		bool $forBudget = false,
	): array {
		$qb = $this->db->getQueryBuilder();

		$qb->select('s.category_id')
			->selectAlias($qb->createFunction(
				ReportScope::signedAmountSum($qb, $transactionType, 's.amount')
			), 'total')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->innerJoin('t', 'budget_tx_splits', 's', $qb->expr()->eq('s.transaction_id', 't.id'))
			->where($qb->expr()->in('s.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere(ReportScope::splitParentPredicate($qb));

		$this->scopeCategorySpendingBatch($qb, $accountId, $userId, $visibleAccountIds, $forBudget);

		if ($excludeDeductedTransfers) {
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		if ($excludeReportCategories) {
			ReportScope::leftJoinExcludeReportCategories($qb, 's', 'exc', $userId);
		}

		$qb->groupBy('s.category_id');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		$spending = [];
		foreach ($rows as $row) {
			$spending[(int)$row['category_id']] = (float)$row['total'];
		}

		return $spending;
	}

	/**
	 * Get income/expense totals for a set of categories grouped by account.
	 * Used for currency-aware excluded-category deduction in multi-currency
	 * aggregation (#326) — mirrors getTransferTotalsByAccount().
	 *
	 * When $excludeDeductedTransfers is true, excludes ALL linked transfers
	 * (which getTransferTotals() also fully deducts), since a transfer is never
	 * income or expense (#262).
	 *
	 * Splitting nulls the parent's category_id, so money in an excluded
	 * category spent through a split part was never deducted here (#326, #360)
	 * -- getSplitCategoryTotalsByAccount() is the companion query that adds it
	 * back, on the same direct/split partition as getCategorySpendingBatch.
	 *
	 * $accountIds and the tag filter must be the ones the totals being
	 * deducted from were built with. Without them this summed every account
	 * using the categories - other users' too, when a category is shared -
	 * and untagged rows under a tag filter, so a dashboard showing a subset
	 * of accounts lost money it never counted and could go negative.
	 *
	 * @param int[] $categoryIds
	 * @param int[]|null $accountIds only these accounts (the ones in view); null = no limit
	 * @param int[] $tagIds tag filter (OR logic), as applied to the totals
	 * @return array<int, array{income: float, expenses: float}> accountId => totals
	 */
	public function getCategoryTotalsByAccount(
		array $categoryIds,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		bool $excludeDeductedTransfers = false,
		?string $today = null,
		?array $accountIds = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		if (empty($categoryIds) || ($accountIds !== null && empty($accountIds))) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();

		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE 0 END)'),
				'income'
			)
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'debit\' THEN t.amount ELSE 0 END)'),
				'expenses'
			)
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->in('t.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		} else {
			// All-accounts batch: drop accounts flagged out of reports/budgets (#286)
			ReportScope::excludeReportExcludedAccounts($qb);
		}

		if ($excludeDeductedTransfers) {
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		$this->scopeDeductionToTotals($qb, $accountIds, $tagIds, $includeUntagged);
		ReportScope::excludeScheduledFuture($qb, 't', $today);

		// Leave the transactions the companion query speaks for to it -- the
		// direct/split partition directRowPredicate() explains (#360).
		$qb->andWhere(ReportScope::directRowPredicate($qb));

		$qb->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$totals = [];
		foreach ($data as $row) {
			$totals[(int)$row['account_id']] = [
				'income' => (float)($row['income'] ?? 0),
				'expenses' => (float)($row['expenses'] ?? 0),
			];
		}

		foreach ($this->getSplitCategoryTotalsByAccount(
			$categoryIds, $startDate, $endDate, $accountId, $excludeDeductedTransfers, $today,
			$accountIds, $tagIds, $includeUntagged
		) as $splitAccountId => $splitTotals) {
			if (!isset($totals[$splitAccountId])) {
				$totals[$splitAccountId] = ['income' => 0.0, 'expenses' => 0.0];
			}
			// Money accumulates through MoneyCalculator, never float += (#274)
			$totals[$splitAccountId]['income'] = MoneyCalculator::toFloat(
				MoneyCalculator::add($totals[$splitAccountId]['income'], $splitTotals['income'])
			);
			$totals[$splitAccountId]['expenses'] = MoneyCalculator::toFloat(
				MoneyCalculator::add($totals[$splitAccountId]['expenses'], $splitTotals['expenses'])
			);
		}

		return $totals;
	}

	/**
	 * Per-account income/expense totals from transaction splits, honouring the
	 * same filters as getCategoryTotalsByAccount (applied to the split's parent
	 * transaction). Companion to it -- see #360, and getSplitCategorySpendingBatch
	 * for the same shape against getCategorySpendingBatch.
	 *
	 * Sums are gross per type (like the direct query's CASE WHEN), not netted --
	 * this feeds a deduction from totals that are themselves gross per type.
	 *
	 * @param int[] $categoryIds
	 * @return array<int, array{income: float, expenses: float}> accountId => totals
	 */
	private function getSplitCategoryTotalsByAccount(
		array $categoryIds,
		string $startDate,
		string $endDate,
		?int $accountId,
		bool $excludeDeductedTransfers,
		?string $today = null,
		?array $accountIds = null,
		array $tagIds = [],
		bool $includeUntagged = true,
	): array {
		$qb = $this->db->getQueryBuilder();

		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN s.amount ELSE 0 END)'),
				'income'
			)
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'debit\' THEN s.amount ELSE 0 END)'),
				'expenses'
			)
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->innerJoin('t', 'budget_tx_splits', 's', $qb->expr()->eq('s.transaction_id', 't.id'))
			->where($qb->expr()->in('s.category_id', $qb->createNamedParameter($categoryIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere(ReportScope::splitParentPredicate($qb));

		if ($accountId !== null) {
			$qb->andWhere($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		} else {
			ReportScope::excludeReportExcludedAccounts($qb);
		}

		if ($excludeDeductedTransfers) {
			$qb->andWhere($qb->expr()->isNull('t.linked_transaction_id'));
		}

		$this->scopeDeductionToTotals($qb, $accountIds, $tagIds, $includeUntagged, 's');
		ReportScope::excludeScheduledFuture($qb, 't', $today);

		$qb->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		$totals = [];
		foreach ($rows as $row) {
			$totals[(int)$row['account_id']] = [
				'income' => (float)($row['income'] ?? 0),
				'expenses' => (float)($row['expenses'] ?? 0),
			];
		}

		return $totals;
	}

	/**
	 * Limit an excluded-category deduction to the accounts and tags the totals
	 * it comes off were built from (see getCategoryTotalsByAccount()).
	 *
	 * @param int[]|null $accountIds
	 * @param int[] $tagIds
	 */
	private function scopeDeductionToTotals(IQueryBuilder $qb, ?array $accountIds, array $tagIds, bool $includeUntagged, string $alloc = 't'): void {
		if ($accountIds !== null) {
			$qb->andWhere($qb->expr()->in('t.account_id', $qb->createNamedParameter(array_values(array_map('intval', $accountIds)), IQueryBuilder::PARAM_INT_ARRAY)));
		}
		ReportScope::applyTagFilter($qb, $tagIds, $includeUntagged, $alloc);
	}

	/**
	 * Calculate the net effect of transactions after a given date for an account.
	 * Used to derive "balance as of date" by subtracting from stored balance.
	 *
	 * @param int $accountId
	 * @param string $afterDate Transactions strictly after this date are summed
	 * @return float Net effect (credits positive, debits negative)
	 */
	public function findScheduledByBillId(int $billId): ?Transaction {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('bill_id', $qb->createNamedParameter($billId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('status', $qb->createNamedParameter('scheduled')))
			->orderBy('date', 'ASC')
			->setMaxResults(1);

		try {
			return $this->findEntity($qb);
		} catch (DoesNotExistException $e) {
			return null;
		}
	}

	/**
	 * Find ALL scheduled transactions for a bill.
	 *
	 * @return Transaction[]
	 */
	public function findAllScheduledByBillId(int $billId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('bill_id', $qb->createNamedParameter($billId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('status', $qb->createNamedParameter('scheduled')))
			// id tiebreak: a transfer pair shares its date — the withdrawal
			// (inserted first) must be the leg clearScheduledBillTransaction
			// clears first and returns
			->orderBy('date', 'ASC')
			->addOrderBy('id', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * The recorded payments of the given bills that fall in one calendar year.
	 *
	 * Same shape as {@see findRecordedByBillIds()} with a date window, for the
	 * Bills Calendar: it draws its cells from what was actually paid, so it
	 * needs one year of payments for every bill at once rather than every
	 * payment a bill has ever had (#375). Scheduled placeholders are not
	 * payments and are left out.
	 *
	 * @param int[] $billIds
	 * @return Transaction[]
	 */
	public function findRecordedByBillIdsInYear(array $billIds, int $year): array {
		if (empty($billIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->in('bill_id', $qb->createNamedParameter($billIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter(sprintf('%04d-01-01', $year))))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter(sprintf('%04d-12-31', $year))))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('status')
				)
			)
			->orderBy('date', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Find all NON-scheduled transactions linked to any of the given bills.
	 * Used to detect payments that were marked paid without a recorded
	 * transaction (#274) — scheduled placeholders don't count as payments.
	 *
	 * @param int[] $billIds
	 * @param string|null $from only those dated on or after it, Y-m-d: Bills
	 *                          by Month reads from where Mark Paid starts looking, not years of history (#399)
	 * @return Transaction[]
	 */
	public function findRecordedByBillIds(array $billIds, ?string $from = null): array {
		if (empty($billIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->in('bill_id', $qb->createNamedParameter($billIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('status')
				)
			);
		if ($from !== null) {
			$qb->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)));
		}

		return $this->findEntities($qb);
	}

	/**
	 * Find candidate transactions that might match a bill payment.
	 * Searches for cleared debits in the same account, within a date window,
	 * that aren't already linked to another bill.
	 *
	 * A row whose bill no longer exists counts as free: deleting a bill left
	 * its payments carrying the dead id, so a bill set up again in its place
	 * was never offered them and the payment got recorded a second time.
	 *
	 * @param int $accountId Account to search in
	 * @param string $dueDate Bill's due date (center of search window)
	 * @param int $dayWindow Days before/after dueDate to search
	 * @return Transaction[]
	 */
	public function findBillPaymentCandidates(int $accountId, string $dueDate, int $dayWindow = 7): array {
		$startDate = date('Y-m-d', strtotime($dueDate . " -{$dayWindow} days"));
		$endDate = date('Y-m-d', strtotime($dueDate . " +{$dayWindow} days"));

		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->leftJoin('t', 'budget_bills', 'b', $qb->expr()->eq('t.bill_id', 'b.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter('debit')))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			)
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->isNull('t.bill_id'),
					$qb->expr()->eq('t.bill_id', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)),
					$qb->expr()->isNull('b.id')
				)
			)
			->orderBy('t.date', 'DESC')
			->addOrderBy('t.id', 'DESC');

		return $this->findEntities($qb);
	}

	/**
	 * Let go of every row that still names a bill, once the bill is deleted.
	 * Its scheduled placeholders are deleted first; what is left are payments
	 * that really happened, and they stay as ordinary transactions.
	 */
	public function detachFromBill(int $billId): int {
		$qb = $this->db->getQueryBuilder();
		$qb->update($this->getTableName())
			->set('bill_id', $qb->createNamedParameter(null, IQueryBuilder::PARAM_NULL))
			->set('updated_at', $qb->createNamedParameter(date('Y-m-d H:i:s')))
			->where($qb->expr()->eq('bill_id', $qb->createNamedParameter($billId, IQueryBuilder::PARAM_INT)));

		return $qb->executeStatement();
	}

	public function getNetChangeAll(int $accountId): float {
		$qb = $this->db->getQueryBuilder();

		$qb->selectAlias(
			$qb->createFunction('COALESCE(SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END), 0)'),
			'net_change'
		)
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			);

		$result = $qb->executeQuery();
		$netChange = (float)$result->fetchOne();
		$result->closeCursor();

		return $netChange;
	}

	/**
	 * @deprecated No longer used — running balances are now computed via getAllTransactionsForBalance().
	 *
	 * Get net change for the first N transactions in display order.
	 *
	 * @param int $accountId Account to query
	 * @param int $n Number of transactions from the top (display order)
	 * @param string $direction Sort direction (DESC = newest first, ASC = oldest first)
	 * @return float Net change of the top N transactions
	 */
	public function getNetChangeTopN(int $accountId, int $n, string $direction = 'DESC'): float {
		$direction = strtoupper($direction) === 'ASC' ? 'ASC' : 'DESC';

		// Subquery approach: get IDs of the top N transactions, then sum their net
		// This avoids issues with SUM + LIMIT on some databases
		$subQb = $this->db->getQueryBuilder();
		$subQb->select('t.id')
			->from($this->getTableName(), 't')
			->where($subQb->expr()->eq('t.account_id', $subQb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere(
				$subQb->expr()->orX(
					$subQb->expr()->neq('t.status', $subQb->createNamedParameter('scheduled')),
					$subQb->expr()->isNull('t.status')
				)
			)
			->orderBy('t.date', $direction)
			->addOrderBy('t.id', 'DESC')
			->setMaxResults($n);

		$result = $subQb->executeQuery();
		$ids = [];
		while ($row = $result->fetch()) {
			$ids[] = (int)$row['id'];
		}
		$result->closeCursor();

		if (empty($ids)) {
			return 0.0;
		}

		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias(
			$qb->createFunction('COALESCE(SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END), 0)'),
			'net_change'
		)
			->from($this->getTableName(), 't')
			->where($qb->expr()->in('t.id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)));

		$result = $qb->executeQuery();
		$netChange = (float)$result->fetchOne();
		$result->closeCursor();

		return $netChange;
	}

	/**
	 * Fetch all non-scheduled transactions for an account with minimal columns,
	 * ordered chronologically for running balance computation.
	 *
	 * @param int $accountId
	 * @return array Array of rows with 'id', 'amount', 'type' keys
	 */
	public function getAllTransactionsForBalance(int $accountId, bool $includeScheduled = false): array {
		$qb = $this->db->getQueryBuilder();

		$qb->select('t.id', 't.amount', 't.type', 't.status')
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		// Scheduled rows stay out of the balance; a caller projecting the
		// balance past them asks for them too
		if (!$includeScheduled) {
			$qb->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			);
		}
		$qb->orderBy('t.date', 'ASC')
			->addOrderBy('t.id', 'ASC');

		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();

		return $rows;
	}

	public function getNetChangeAfterDate(int $accountId, string $afterDate): float {
		$qb = $this->db->getQueryBuilder();

		$qb->selectAlias(
			$qb->createFunction('COALESCE(SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END), 0)'),
			'net_change'
		)
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gt('t.date', $qb->createNamedParameter($afterDate)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			);

		$result = $qb->executeQuery();
		$netChange = (float)$result->fetchOne();
		$result->closeCursor();

		return $netChange;
	}

	/**
	 * Whether the account holds any transaction booked for after $afterDate.
	 * A bill's pre-booked payment (scheduled, with a bill) is not counted:
	 * it belongs to its bill, which the closure guard checks on its own
	 * (#372). Every other scheduled row is: a purchase entered for next week
	 * is stored as scheduled, and skipping it let a zero-balance account
	 * close and go negative when the row cleared.
	 */
	public function hasRowsAfterDate(int $accountId, string $afterDate): bool {
		$qb = $this->db->getQueryBuilder();
		$qb->select($qb->func()->count('t.id'))
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gt('t.date', $qb->createNamedParameter($afterDate)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status'),
					$qb->expr()->isNull('t.bill_id')
				)
			);

		$result = $qb->executeQuery();
		$count = (int)$result->fetchOne();
		$result->closeCursor();

		return $count > 0;
	}

	/**
	 * Calculate the net change of all transactions chronologically before a given (date, id) boundary.
	 * Used for computing running balance: balanceBeforePage = openingBalance + getNetChangeBeforePage().
	 *
	 * @deprecated No longer used — running balances are now computed via getAllTransactionsForBalance().
	 *
	 * @param int $accountId Account to compute balance for
	 * @param string $boundaryDate The date of the boundary transaction
	 * @param int $boundaryId The ID of the boundary transaction
	 * @return string Net change as string (for BCMath precision)
	 */
	public function getNetChangeBefore(int $accountId, string $boundaryDate, int $boundaryId): string {
		$qb = $this->db->getQueryBuilder();

		$qb->selectAlias(
			$qb->createFunction('COALESCE(SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END), 0)'),
			'net_change'
		)
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->lt('t.date', $qb->createNamedParameter($boundaryDate)),
					$qb->expr()->andX(
						$qb->expr()->eq('t.date', $qb->createNamedParameter($boundaryDate)),
						$qb->expr()->lt('t.id', $qb->createNamedParameter($boundaryId, IQueryBuilder::PARAM_INT))
					)
				)
			)
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			);

		$result = $qb->executeQuery();
		$netChange = $result->fetchOne();
		$result->closeCursor();

		return (string)($netChange ?: '0');
	}

	/**
	 * Calculate the net effect of future transactions for multiple accounts (batch version).
	 * Used to derive "balance as of date" by subtracting from stored balances.
	 *
	 * @param string $userId
	 * @param string $afterDate Transactions strictly after this date are summed
	 * @return array<int, float> accountId => net change (credits positive, debits negative)
	 */
	public function getNetChangeAfterDateBatch(string $userId, string $afterDate): array {
		$qb = $this->db->getQueryBuilder();

		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END)'),
				'net_change'
			)
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->gt('t.date', $qb->createNamedParameter($afterDate)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			)
			->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$changes = [];
		foreach ($data as $row) {
			$changes[(int)$row['account_id']] = (float)$row['net_change'];
		}

		return $changes;
	}

	/**
	 * Same as getNetChangeAfterDateBatch but scoped by account IDs instead of user.
	 * Used for shared accounts where user_id doesn't match.
	 *
	 * @param int[] $accountIds
	 * @return array<int, float> accountId => netChange
	 */
	/**
	 * Net of the scheduled rows in each account, whatever their date: the
	 * pre-booked bills, transfers and income not yet booked into its
	 * balance (#163's projected balance). Accounts with none are absent.
	 *
	 * @param int[] $accountIds
	 * @return array<int, float> account id => net (credits positive)
	 */
	public function getScheduledNetChangeForAccounts(array $accountIds): array {
		if (empty($accountIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();
		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END)'),
				'net_change'
			)
			->from($this->getTableName(), 't')
			->where($qb->expr()->in('t.account_id', $qb->createNamedParameter($accountIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->eq('t.status', $qb->createNamedParameter('scheduled')))
			->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$changes = [];
		foreach ($data as $row) {
			$changes[(int)$row['account_id']] = (float)$row['net_change'];
		}
		return $changes;
	}

	public function getNetChangeAfterDateForAccounts(array $accountIds, string $afterDate): array {
		if (empty($accountIds)) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();

		$qb->select('t.account_id')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END)'),
				'net_change'
			)
			->from($this->getTableName(), 't')
			->where($qb->expr()->in('t.account_id', $qb->createNamedParameter($accountIds, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->gt('t.date', $qb->createNamedParameter($afterDate)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			)
			->groupBy('t.account_id');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$changes = [];
		foreach ($data as $row) {
			$changes[(int)$row['account_id']] = (float)$row['net_change'];
		}

		return $changes;
	}

	/**
	 * Every row the runway needs on these accounts, dated from..to inclusive
	 * (a null bound is open). The runway calculator decides what counts, so
	 * nothing is filtered out here: scheduled, pending, pension legs and
	 * flagged rows all come back with the facts that classify them.
	 *
	 * `linked_account_id` is the account of the linked partner row (LEFT JOIN
	 * on linked_transaction_id), which is how a transfer between two chosen
	 * accounts is told from one that leaves them.
	 *
	 * `amount` is signed (credit positive, debit negative) in the account's own
	 * currency; the stored column is unsigned with a separate `type`.
	 *
	 * @param int[] $accountIds
	 * @return array<int, array{id: int, account_id: int, date: string, amount: string, description: string, category_id: ?int, status: ?string, excluded_from_forecast: bool, pension_contrib_id: ?int, invest_move: bool, linked_transaction_id: ?int, linked_account_id: ?int, bill_id: ?int, is_split: bool}>
	 */
	public function findRunwayRows(array $accountIds, ?string $from, ?string $to): array {
		if (empty($accountIds)) {
			return [];
		}

		$rows = [];
		// Chunked like the other id-list queries: Oracle caps an IN list at 1000.
		foreach (array_chunk(array_values(array_map('intval', $accountIds)), 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();

			$qb->select(
				't.id', 't.account_id', 't.date', 't.description', 't.category_id', 't.status',
				't.excluded_from_forecast', 't.pension_contrib_id', 't.invest_move', 't.linked_transaction_id',
				't.bill_id', 't.is_split'
			)
				->selectAlias(
					$qb->createFunction('CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END'),
					'amount'
				)
				->selectAlias('lt.account_id', 'linked_account_id')
				->from($this->getTableName(), 't')
				->leftJoin('t', $this->getTableName(), 'lt', $qb->expr()->eq('t.linked_transaction_id', 'lt.id'))
				->where($qb->expr()->in('t.account_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)));

			if ($from !== null) {
				$qb->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($from)));
			}
			if ($to !== null) {
				$qb->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($to)));
			}

			$result = $qb->executeQuery();
			$data = $result->fetchAll();
			$result->closeCursor();

			foreach ($data as $row) {
				$rows[] = [
					'id' => (int)$row['id'],
					'account_id' => (int)$row['account_id'],
					'date' => (string)$row['date'],
					'amount' => (string)$row['amount'],
					'description' => (string)($row['description'] ?? ''),
					'category_id' => $row['category_id'] !== null ? (int)$row['category_id'] : null,
					'status' => $row['status'] !== null ? (string)$row['status'] : null,
					// Boolean columns are NULL on rows older than the column.
					'excluded_from_forecast' => !empty($row['excluded_from_forecast']),
					'pension_contrib_id' => $row['pension_contrib_id'] !== null ? (int)$row['pension_contrib_id'] : null,
					'invest_move' => !empty($row['invest_move']),
					'linked_transaction_id' => $row['linked_transaction_id'] !== null ? (int)$row['linked_transaction_id'] : null,
					'linked_account_id' => $row['linked_account_id'] !== null ? (int)$row['linked_account_id'] : null,
					'bill_id' => $row['bill_id'] !== null ? (int)$row['bill_id'] : null,
					'is_split' => !empty($row['is_split']),
				];
			}
		}

		return $rows;
	}

	/**
	 * Date of the oldest transaction on these accounts, or null if there are none.
	 * The runway uses it to know how much history its averages can draw on.
	 *
	 * @param int[] $accountIds
	 */
	public function firstTransactionDate(array $accountIds): ?string {
		if (empty($accountIds)) {
			return null;
		}

		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->createFunction('MIN(t.date)'), 'first_date')
			->from($this->getTableName(), 't')
			->where($qb->expr()->in('t.account_id', $qb->createNamedParameter(array_values(array_map('intval', $accountIds)), IQueryBuilder::PARAM_INT_ARRAY)));

		$result = $qb->executeQuery();
		$value = $result->fetchOne();
		$result->closeCursor();

		return ($value === false || $value === null) ? null : (string)$value;
	}

	/**
	 * Get daily balance changes for an account (for efficient balance history calculation)
	 *
	 * The rows the stored balance counts, and only those (getNetChangeAll()'s
	 * scope): the history walks back from that balance. The report scope
	 * leaves out pension legs, which are in the balance, so every day before
	 * a pension contribution came out short by its amount.
	 *
	 * @return array<string, float> date => net change (credits positive, debits negative)
	 */
	public function getDailyBalanceChanges(int $accountId, string $startDate, string $endDate): array {
		$qb = $this->db->getQueryBuilder();

		$qb->select('t.date')
			->selectAlias(
				$qb->createFunction('SUM(CASE WHEN t.type = \'credit\' THEN t.amount ELSE -t.amount END)'),
				'net_change'
			)
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			);

		$qb->groupBy('t.date')
			->orderBy('t.date', 'DESC');

		$result = $qb->executeQuery();
		$data = $result->fetchAll();
		$result->closeCursor();

		$changes = [];
		foreach ($data as $row) {
			$changes[$row['date']] = (float)$row['net_change'];
		}

		return $changes;
	}

	/**
	 * Whole-account aggregates for the account-detail overview tiles (#285).
	 *
	 * Computed in SQL over every transaction in the account so the tiles are
	 * independent of how the transaction list is paginated (the previous
	 * frontend derived these from the single displayed page). Counts all
	 * statuses to match the list's total; income/expenses are summed for the
	 * given (current-month) date range.
	 *
	 * @return array{count: int, average: float, monthIncome: float, monthExpenses: float}
	 */
	public function getAccountMetrics(int $accountId, string $monthStart, string $monthEnd, ?string $today = null): array {
		// Count + average absolute amount over the whole account
		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->func()->count('t.id'), 'cnt')
			->selectAlias($qb->createFunction('AVG(ABS(t.amount))'), 'avg_amt')
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)));
		$result = $qb->executeQuery();
		$row = $result->fetch();
		$result->closeCursor();

		return [
			'count' => (int)($row['cnt'] ?? 0),
			'average' => (float)($row['avg_amt'] ?? 0),
			'monthIncome' => $this->sumAccountByTypeInRange($accountId, 'credit', $monthStart, $monthEnd, $today),
			'monthExpenses' => $this->sumAccountByTypeInRange($accountId, 'debit', $monthStart, $monthEnd, $today),
		];
	}

	/**
	 * Sum of transaction amounts for one account, of a given type, within a
	 * date range. Only what happened: a pre-booked bill or transfer later in
	 * the month counted as spent (or, in the account it was going to, as
	 * income) before any money had moved, unlike the balance beside it and
	 * every report.
	 */
	private function sumAccountByTypeInRange(int $accountId, string $type, string $startDate, string $endDate, ?string $today = null): float {
		$qb = $this->db->getQueryBuilder();
		$qb->selectAlias($qb->func()->sum('t.amount'), 'total')
			->from($this->getTableName(), 't')
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter($type)))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)));
		ReportScope::excludeScheduledFuture($qb, 't', $today);
		$result = $qb->executeQuery();
		$total = $result->fetchOne();
		$result->closeCursor();

		return (float)($total ?? 0);
	}

	/**
	 * Account scope shared by the transfer-match queries.
	 *
	 * $accountIds is the caller's resolved scope (own + writable shared, #378);
	 * a transfer's counterpart legitimately sits in an account owned by someone
	 * else, so scoping to a.user_id would hide exactly the row being looked for.
	 * Null keeps the own-accounts-only behaviour for the import/sync callers,
	 * which have no share context to resolve.
	 *
	 * @param int[]|null $accountIds
	 */
	private function matchScope(IQueryBuilder $qb, string $userId, ?array $accountIds) {
		if ($accountIds === null) {
			return $qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId));
		}
		return $qb->expr()->in('a.id', $qb->createNamedParameter(
			array_map('intval', $accountIds),
			IQueryBuilder::PARAM_INT_ARRAY
		));
	}

	/**
	 * Notes a bill or a recurring income writes on the rows it books. Income
	 * rows have no other link back to the income that made them.
	 */
	public const GENERATED_NOTE_PREFIXES = [
		'Auto-generated from bill:',
		'Auto-generated transfer:',
		'Auto-generated from income:',
	];

	/**
	 * Rows the transfer search never pairs on its own.
	 *
	 * A scheduled row is a payment nobody has made yet - most often a bill's
	 * pre-booked next payment - and is never a candidate: matched to a salary
	 * or a card credit it took that row out of income and spending, and the
	 * bill's later Mark Paid cleared it into a payment still tied to it.
	 *
	 * A row a bill or an income booked is only offered where the user picks
	 * the pair ($includeGenerated, the match dialog). Left to the automatic
	 * flows, a salary paid in on the 28th and a rent bill of the same amount
	 * on the 30th became a "transfer" and the month showed no income.
	 */
	private function excludeFromTransferMatching(IQueryBuilder $qb, bool $includeGenerated): void {
		$qb->andWhere($qb->expr()->orX(
			$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
			$qb->expr()->isNull('t.status')
		));
		if ($includeGenerated) {
			return;
		}
		$qb->andWhere($qb->expr()->orX(
			$qb->expr()->isNull('t.bill_id'),
			$qb->expr()->eq('t.bill_id', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT))
		));
		$notGenerated = array_map(
			fn (string $prefix) => $qb->expr()->notLike('t.notes', $qb->createNamedParameter($prefix . '%')),
			self::GENERATED_NOTE_PREFIXES
		);
		$qb->andWhere($qb->expr()->orX(
			$qb->expr()->isNull('t.notes'),
			$qb->expr()->andX(...$notGenerated)
		));
	}

	/**
	 * Find potential transfer matches for a transaction
	 * Matches on: same amount, opposite type, different account, same currency, within date window
	 *
	 * With $includeCrossCurrency, candidates in accounts with a DIFFERENT
	 * currency are also returned regardless of amount (the exchanged amount is
	 * never equal, so amount equality cannot apply) — linkTransactions()
	 * already accepts such pairs (#326). Auto-link flows must keep this off;
	 * only the manual match dialog opts in. The same goes for
	 * $includeGenerated, see excludeFromTransferMatching().
	 *
	 * @param int[]|null $accountIds Account scope (own + writable shared); null = own only
	 * @return Transaction[]
	 */
	public function findPotentialMatches(
		string $userId,
		int $transactionId,
		int $accountId,
		float $amount,
		string $type,
		string $date,
		string $currency,
		int $dateWindowDays = 3,
		bool $includeCrossCurrency = false,
		?array $accountIds = null,
		bool $includeGenerated = false,
	): array {
		if ($accountIds === []) {
			return [];
		}

		$qb = $this->db->getQueryBuilder();

		// Calculate date window
		$dateObj = new \DateTime($date);
		$startDate = (clone $dateObj)->modify("-{$dateWindowDays} days")->format('Y-m-d');
		$endDate = (clone $dateObj)->modify("+{$dateWindowDays} days")->format('Y-m-d');

		// Opposite type for transfer matching
		$oppositeType = $type === 'credit' ? 'debit' : 'credit';

		// Same currency + same amount; optionally any amount in another currency
		$sameCurrencySameAmount = $qb->expr()->andX(
			$qb->expr()->eq('a.currency', $qb->createNamedParameter($currency)),
			$qb->expr()->eq('t.amount', $qb->createNamedParameter($amount))
		);
		$amountCurrencyMatch = $includeCrossCurrency
			? $qb->expr()->orX(
				$sameCurrencySameAmount,
				$qb->expr()->neq('a.currency', $qb->createNamedParameter($currency))
			)
			: $sameCurrencySameAmount;

		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($this->matchScope($qb, $userId, $accountIds))
			// Different account
			->andWhere($qb->expr()->neq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($amountCurrencyMatch)
			// Opposite type (debit in one account, credit in another)
			->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter($oppositeType)))
			// Within date window
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			// Not already linked (incl. pension-funding legs, #304, and investments, #500)
			->andWhere($qb->expr()->isNull('t.linked_transaction_id'))
			->andWhere($qb->expr()->isNull('t.pension_contrib_id'))
			->andWhere($qb->expr()->isNull('t.invest_tx_id'))
			// Not the same transaction
			->andWhere($qb->expr()->neq('t.id', $qb->createNamedParameter($transactionId, IQueryBuilder::PARAM_INT)))
			->orderBy('t.date', 'ASC');
		// Nor what is left of a deleted portfolio's buys and sales
		ReportScope::excludeInvestmentMoves($qb);
		$this->excludeFromTransferMatching($qb, $includeGenerated);

		return $this->findEntities($qb);
	}

	/**
	 * Link two transactions together
	 */
	public function linkTransactions(int $transactionId1, int $transactionId2): void {
		// Update first transaction
		$qb1 = $this->db->getQueryBuilder();
		$qb1->update($this->getTableName())
			->set('linked_transaction_id', $qb1->createNamedParameter($transactionId2, IQueryBuilder::PARAM_INT))
			->set('updated_at', $qb1->createNamedParameter(date('Y-m-d H:i:s')))
			->where($qb1->expr()->eq('id', $qb1->createNamedParameter($transactionId1, IQueryBuilder::PARAM_INT)));
		$qb1->executeStatement();

		// Update second transaction
		$qb2 = $this->db->getQueryBuilder();
		$qb2->update($this->getTableName())
			->set('linked_transaction_id', $qb2->createNamedParameter($transactionId1, IQueryBuilder::PARAM_INT))
			->set('updated_at', $qb2->createNamedParameter(date('Y-m-d H:i:s')))
			->where($qb2->expr()->eq('id', $qb2->createNamedParameter($transactionId2, IQueryBuilder::PARAM_INT)));
		$qb2->executeStatement();
	}

	/**
	 * Unlink a transaction from its linked partner
	 */
	public function unlinkTransaction(int $transactionId): ?int {
		// First get the linked transaction ID
		$qb = $this->db->getQueryBuilder();
		$qb->select('linked_transaction_id')
			->from($this->getTableName())
			->where($qb->expr()->eq('id', $qb->createNamedParameter($transactionId, IQueryBuilder::PARAM_INT)));

		$result = $qb->executeQuery();
		$linkedId = $result->fetchOne();
		$result->closeCursor();

		if (!$linkedId) {
			return null;
		}

		// Clear both links
		$qb1 = $this->db->getQueryBuilder();
		$qb1->update($this->getTableName())
			->set('linked_transaction_id', $qb1->createNamedParameter(null))
			->set('updated_at', $qb1->createNamedParameter(date('Y-m-d H:i:s')))
			->where($qb1->expr()->eq('id', $qb1->createNamedParameter($transactionId, IQueryBuilder::PARAM_INT)));
		$qb1->executeStatement();

		$qb2 = $this->db->getQueryBuilder();
		$qb2->update($this->getTableName())
			->set('linked_transaction_id', $qb2->createNamedParameter(null))
			->set('updated_at', $qb2->createNamedParameter(date('Y-m-d H:i:s')))
			->where($qb2->expr()->eq('id', $qb2->createNamedParameter((int)$linkedId, IQueryBuilder::PARAM_INT)));
		$qb2->executeStatement();

		return (int)$linkedId;
	}

	/**
	 * Clear the pension_contrib_id marker on any bank legs that pointed at the
	 * given (about-to-be-deleted) pension contributions (#304). The bank
	 * transactions survive as plain debits/credits.
	 *
	 * @param int[] $contributionIds
	 */
	public function clearPensionContribByIds(array $contributionIds): void {
		if (empty($contributionIds)) {
			return;
		}
		$qb = $this->db->getQueryBuilder();
		$qb->update($this->getTableName())
			->set('pension_contrib_id', $qb->createNamedParameter(null, IQueryBuilder::PARAM_NULL))
			->where($qb->expr()->in('pension_contrib_id', $qb->createNamedParameter($contributionIds, IQueryBuilder::PARAM_INT_ARRAY)));
		$qb->executeStatement();
	}

	/**
	 * Find all unlinked transactions for a user with their potential matches
	 * Returns transactions grouped with match counts for bulk matching
	 *
	 * @param string $userId
	 * @param int $dateWindowDays
	 * @param int $limit Batch size limit
	 * @param int $offset Batch offset
	 * @param int[]|null $sourceIds Only start from these rows (their matches can be anywhere)
	 * @return array Array with 'transactions' (unlinked transactions with matches) and 'total' count
	 */
	public function findUnlinkedWithMatches(
		string $userId,
		int $dateWindowDays = 3,
		int $limit = 100,
		int $offset = 0,
		?array $accountIds = null,
		?array $sourceIds = null,
	): array {
		if ($accountIds === [] || $sourceIds === []) {
			return ['transactions' => [], 'total' => 0];
		}

		// Every caller here links or offers pairs without looking at them one
		// by one, so bill, income and scheduled rows are never a starting point
		$sources = function (IQueryBuilder $qb) use ($sourceIds): void {
			$this->excludeFromTransferMatching($qb, false);
			if ($sourceIds !== null) {
				$qb->andWhere($qb->expr()->in('t.id', $qb->createNamedParameter(
					array_map('intval', $sourceIds),
					IQueryBuilder::PARAM_INT_ARRAY
				)));
			}
		};

		// First, get count of all unlinked transactions
		$countQb = $this->db->getQueryBuilder();
		$countQb->select($countQb->createFunction('COUNT(DISTINCT t.id)'))
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $countQb->expr()->eq('t.account_id', 'a.id'))
			->where($this->matchScope($countQb, $userId, $accountIds))
			->andWhere($countQb->expr()->isNull('t.linked_transaction_id'))
			->andWhere($countQb->expr()->isNull('t.pension_contrib_id'))
			->andWhere($countQb->expr()->isNull('t.invest_tx_id'));
		ReportScope::excludeInvestmentMoves($countQb);
		$sources($countQb);

		$countResult = $countQb->executeQuery();
		$total = (int)$countResult->fetchOne();
		$countResult->closeCursor();

		if ($total === 0) {
			return ['transactions' => [], 'total' => 0];
		}

		// Get batch of unlinked transactions
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*', 'a.name as account_name', 'a.currency as account_currency')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($this->matchScope($qb, $userId, $accountIds))
			->andWhere($qb->expr()->isNull('t.linked_transaction_id'))
			->andWhere($qb->expr()->isNull('t.pension_contrib_id'))
			->andWhere($qb->expr()->isNull('t.invest_tx_id'))
			->orderBy('t.date', 'DESC')
			->setFirstResult($offset)
			->setMaxResults($limit);
		ReportScope::excludeInvestmentMoves($qb);
		$sources($qb);

		$result = $qb->executeQuery();
		$unlinkedTransactions = $result->fetchAll();
		$result->closeCursor();

		// For each unlinked transaction, find potential matches
		$transactionsWithMatches = [];
		// Cache account info to avoid repeated queries
		$accountCache = [];
		foreach ($unlinkedTransactions as $tx) {
			$matches = $this->findPotentialMatches(
				$userId,
				(int)$tx['id'],
				(int)$tx['account_id'],
				(float)$tx['amount'],
				$tx['type'],
				$tx['date'],
				$tx['account_currency'],
				$dateWindowDays,
				false,
				$accountIds
			);

			if (count($matches) > 0) {
				// Collect unique account IDs we need info for
				$neededAccountIds = [];
				foreach ($matches as $match) {
					$aid = $match->getAccountId();
					if (!isset($accountCache[$aid])) {
						$neededAccountIds[$aid] = true;
					}
				}

				// Batch-fetch account info for any uncached accounts
				if (!empty($neededAccountIds)) {
					$accountQb = $this->db->getQueryBuilder();
					$accountQb->select('id', 'name', 'currency')
						->from('budget_accounts')
						->where($accountQb->expr()->in('id', $accountQb->createNamedParameter(
							array_map('intval', array_keys($neededAccountIds)),
							IQueryBuilder::PARAM_INT_ARRAY
						)));
					$accountResult = $accountQb->executeQuery();
					while ($row = $accountResult->fetch()) {
						$accountCache[(int)$row['id']] = [
							'name' => $row['name'],
							'currency' => $row['currency']
						];
					}
					$accountResult->closeCursor();
				}

				// Convert Transaction entities to arrays with account info
				$matchArrays = [];
				foreach ($matches as $match) {
					$matchArray = $match->jsonSerialize();
					$aid = $match->getAccountId();
					if (isset($accountCache[$aid])) {
						$matchArray['accountName'] = $accountCache[$aid]['name'];
						$matchArray['accountCurrency'] = $accountCache[$aid]['currency'];
					}
					$matchArrays[] = $matchArray;
				}

				// The row is read whole (t.*); the payee its import stored is
				// the import's own record and shown nowhere (#399)
				unset($tx['import_vendor']);
				$transactionsWithMatches[] = [
					'transaction' => $tx,
					'matches' => $matchArrays,
					'matchCount' => count($matches)
				];
			}
		}

		return [
			'transactions' => $transactionsWithMatches,
			'total' => $total
		];
	}

	/**
	 * Direct (non-split) NET spending per category per bucket over a date
	 * range, in one query. Bucket is the calendar month (YYYY-MM) by default,
	 * or the exact date (YYYY-MM-DD) with $byDay — used by the budget
	 * carryover chain when a custom budget start day shifts period bounds.
	 *
	 * Netted as the Budget page nets its Spent figures (getSpendingSummary
	 * with netOpposite): a credit filed under the category takes its amount
	 * back off, so a refund reduces what was spent and the two legs of a
	 * transfer filed under one category cancel out. Summing debits alone
	 * made the envelope carry a different amount than the page showed as
	 * left: a refunded purchase counted in full, and a monthly transfer to
	 * savings filed under a Savings category overspent the envelope by the
	 * whole transfer every month.
	 *
	 * @param bool $billsOnly only what paid a bill: the part of the spending
	 *                        the bills on top of a budget were for (#507)
	 * @return array<int, array<string, float>> categoryId => bucket => total
	 */
	public function getCategorySpendingByBucketBatch(string $userId, string $startDate, string $endDate, bool $byDay = false, ?array $visibleAccountIds = null, bool $billsOnly = false): array {
		$qb = $this->db->getQueryBuilder();

		$bucketExpr = $byDay ? 'CAST(t.date AS CHAR(10))' : ReportScope::monthExpr();

		$qb->select('t.category_id')
			->selectAlias($qb->createFunction($bucketExpr), 'bucket')
			->selectAlias($qb->createFunction(ReportScope::signedAmountSum($qb, 'debit', 't.amount')), 'total')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->where($qb->expr()->isNotNull('t.category_id'))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($startDate)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($endDate)))
			// Leave rows with split parts to the companion query — the
			// direct/split partition directRowPredicate() explains (#360).
			->andWhere(ReportScope::directRowPredicate($qb))
			->groupBy('t.category_id')
			->addGroupBy($qb->createFunction($bucketExpr));

		// Scope by the accounts the user can actually see, not just the ones
		// they own: envelope budgets counted spending from a shared account
		// everywhere except here, so a category funded out of a shared account
		// carried its whole budget forward (#341). applyUserScope also drops
		// report-excluded accounts, as the explicit call here used to.
		ReportScope::applyUserScope($qb, $userId, $visibleAccountIds);
		ReportScope::excludeBudgetExcludedAccounts($qb);
		ReportScope::excludeScheduledFuture($qb, 't', $this->reportToday($userId));
		if ($billsOnly) {
			$qb->andWhere($qb->expr()->gt('t.bill_id', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
		}

		$result = $qb->executeQuery();
		$totals = [];
		while ($row = $result->fetch()) {
			$totals[(int)$row['category_id']][substr((string)$row['bucket'], 0, $byDay ? 10 : 7)] = (float)$row['total'];
		}
		$result->closeCursor();

		return $totals;
	}

	/**
	 * Delete all transactions for a user (via account ownership)
	 *
	 * DELETE can't join, so the accounts are reached through a subquery, as
	 * UserTableCleaner does. Binding every transaction id instead failed on
	 * PostgreSQL past 65,535 rows (its limit on parameters per statement),
	 * which aborted a factory reset or the purge of a deleted user.
	 *
	 * @param string $userId
	 * @return int Number of deleted rows
	 */
	public function deleteAll(string $userId): int {
		return $this->db->executeStatement(
			'DELETE FROM *PREFIX*' . $this->getTableName()
				. ' WHERE account_id IN (SELECT id FROM *PREFIX*budget_accounts WHERE user_id = ?)',
			[$userId]
		);
	}

	/**
	 * Credits in an account that could be the arrival of a transfer of this
	 * amount between two dates: not linked to another row, not paying a bill,
	 * not pending.
	 *
	 * @param float $margin how far the credit may be from $amount: half a
	 *                      cent by default, more when the amount is a
	 *                      conversion the bank made at its own rate
	 * @return Transaction[] nearest-dated first is up to the caller
	 */
	public function findTransferArrivals(int $accountId, float $amount, string $from, string $to, float $margin = 0.005): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter('credit')))
			->andWhere($qb->expr()->isNull('linked_transaction_id'))
			->andWhere($qb->expr()->isNull('bill_id'))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('status'),
				$qb->expr()->neq('status', $qb->createNamedParameter('scheduled'))
			))
			// Decimal amounts compared within a margin, not as floats, at the
			// column's eight places
			->andWhere($qb->expr()->gte('amount', $qb->createNamedParameter(number_format($amount - $margin, 8, '.', ''))))
			->andWhere($qb->expr()->lte('amount', $qb->createNamedParameter(number_format($amount + $margin, 8, '.', ''))))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($to)))
			->orderBy('date', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Rows a bill booked itself for its payments, of one type, between two
	 * dates: carrying the bill and the notes it writes, with no import id,
	 * and not a pending placeholder. These are what the bank's own row of
	 * the same payment takes the place of.
	 *
	 * @param string $notesPrefix the notes the bill writes, e.g.
	 *                            "Auto-generated transfer:"
	 * @return Transaction[]
	 */
	public function findBookedBillRows(int $billId, string $type, string $notesPrefix, string $from, string $to): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('bill_id', $qb->createNamedParameter($billId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter($type)))
			->andWhere($qb->expr()->like('notes', $qb->createNamedParameter($this->db->escapeLikeParameter($notesPrefix) . '%')))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('import_id'),
				$qb->expr()->eq('import_id', $qb->createNamedParameter(''))
			))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('status'),
				$qb->expr()->neq('status', $qb->createNamedParameter('scheduled'))
			))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($to)))
			->orderBy('date', 'ASC')
			->addOrderBy('id', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Credits the app booked for recurring income in an account between two
	 * dates (by their "Auto-generated from income:" notes, as the income has
	 * no column on the row), never an imported one.
	 *
	 * @return Transaction[]
	 */
	public function findGeneratedIncomeCredits(int $accountId, string $from, string $to): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter('credit')))
			->andWhere($qb->expr()->like('notes', $qb->createNamedParameter('Auto-generated from income:%')))
			->andWhere($qb->expr()->isNull('import_id'))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($to)))
			->orderBy('date', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Debits the app booked for any of the bills (by their generated notes,
	 * never an imported row), scheduled placeholders included
	 *
	 * @param int[] $billIds
	 * @return Transaction[]
	 */
	public function findGeneratedBillDebits(array $billIds): array {
		if ($billIds === []) {
			return [];
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->in('bill_id', $qb->createNamedParameter($billIds, IQueryBuilder::PARAM_INT_ARRAY)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter('debit')))
			->andWhere($qb->expr()->orX(
				$qb->expr()->like('notes', $qb->createNamedParameter('Auto-generated from bill:%')),
				$qb->expr()->like('notes', $qb->createNamedParameter('Auto-generated transfer:%'))
			))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('import_id'),
				$qb->expr()->eq('import_id', $qb->createNamedParameter(''))
			))
			->orderBy('date', 'ASC')
			->addOrderBy('id', 'ASC');

		return $this->findEntities($qb);
	}

	/**
	 * Debits that came from a statement or a bank sync into the account
	 * between two dates and pay no bill (or one since deleted)
	 *
	 * @return Transaction[]
	 */
	public function findUnbilledImportedDebits(int $accountId, string $from, string $to): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.*')
			->from($this->getTableName(), 't')
			->leftJoin('t', 'budget_bills', 'b', $qb->expr()->eq('t.bill_id', 'b.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('t.type', $qb->createNamedParameter('debit')))
			->andWhere($qb->expr()->isNotNull('t.import_id'))
			->andWhere($qb->expr()->neq('t.import_id', $qb->createNamedParameter('')))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($to)))
			->andWhere($qb->expr()->orX(
				$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
				$qb->expr()->isNull('t.status')
			))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('t.bill_id'),
				$qb->expr()->eq('t.bill_id', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)),
				$qb->expr()->isNull('b.id')
			))
			->orderBy('t.date', 'ASC')
			->addOrderBy('t.id', 'ASC');

		return $this->findEntities($qb);
	}

	/** Whether any row of the account came from a statement or a bank sync (carries an import id) */
	public function hasImportedRows(int $accountId): bool {
		$qb = $this->db->getQueryBuilder();
		$qb->select('id')
			->from($this->getTableName())
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->isNotNull('import_id'))
			->andWhere($qb->expr()->neq('import_id', $qb->createNamedParameter('')))
			->setMaxResults(1);
		$result = $qb->executeQuery();
		$found = $result->fetchOne() !== false;
		$result->closeCursor();
		return $found;
	}

	/**
	 * Find scheduled transactions whose date has arrived (for background job transition).
	 *
	 * @return Transaction[]
	 */
	public function findScheduledDueForTransition(?string $latest = null): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('status', $qb->createNamedParameter('scheduled')))
			// $latest: the furthest-ahead date any user can be on. Each row is
			// then held to its own owner's date by the caller.
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($latest ?? date('Y-m-d'))))
			// A bill's pre-booked row is the bill's to settle (Mark Paid,
			// auto-pay, an import match). Cleared here on its due date, it
			// booked the money while the bill stayed unpaid, and settling the
			// bill then recorded the same occurrence a second time.
			->andWhere($qb->expr()->isNull('bill_id'));

		return $this->findEntities($qb);
	}

	/**
	 * Find groups of suspected duplicate transactions.
	 *
	 * Duplicates are transactions on the same account with matching amount, type,
	 * and description within a configurable date window. Each candidate is
	 * compared to the FIRST row of its group, not the previous row added --
	 * comparing to the previous row let the window walk arbitrarily far, chaining
	 * a run of legitimate same-amount purchases a few days apart into one group
	 * spanning well beyond $dateWindowDays (#333).
	 *
	 * @param string $userId User ID
	 * @param int $dateWindowDays Number of days within which matching transactions are considered duplicates
	 * @return array[] Groups of duplicate transactions, each group is an array of transaction arrays
	 */
	public function findDuplicates(string $userId, int $dateWindowDays = 3): array {
		// Find (account_id, amount, type, description) combinations that appear more than once
		// within the date window. We use a self-join approach.
		$qb = $this->db->getQueryBuilder();

		// First, get all transactions for this user, ordered for grouping
		$qb->select('t.*')
			->selectAlias('a.name', 'account_name')
			->selectAlias('a.currency', 'account_currency')
			->selectAlias('c.name', 'category_name')
			->from($this->getTableName(), 't')
			->innerJoin('t', 'budget_accounts', 'a', $qb->expr()->eq('t.account_id', 'a.id'))
			->leftJoin('t', 'budget_categories', 'c', $qb->expr()->eq('t.category_id', 'c.id'))
			->where($qb->expr()->eq('a.user_id', $qb->createNamedParameter($userId)))
			->andWhere(
				$qb->expr()->orX(
					$qb->expr()->neq('t.status', $qb->createNamedParameter('scheduled')),
					$qb->expr()->isNull('t.status')
				)
			)
			->orderBy('t.account_id')
			->addOrderBy('t.amount')
			->addOrderBy('t.type')
			->addOrderBy('t.description')
			->addOrderBy('t.date');

		$result = $qb->executeQuery();
		$allTransactions = $result->fetchAll();
		$result->closeCursor();

		// Group in PHP: same account_id, amount, type, description, and dates within window
		$groups = [];
		$currentGroup = [];

		foreach ($allTransactions as $tx) {
			if (empty($currentGroup)) {
				$currentGroup[] = $tx;
				continue;
			}

			$prev = $currentGroup[0];
			$sameKey = (int)$tx['account_id'] === (int)$prev['account_id']
				&& (float)$tx['amount'] === (float)$prev['amount']
				&& $tx['type'] === $prev['type']
				&& $tx['description'] === $prev['description'];

			if ($sameKey) {
				// Anchored to the FIRST row of the group, not the last one added:
				// chaining off the last row let a string of legitimate same-amount
				// purchases a few days apart (e.g. a recurring coffee order) walk
				// end-to-end into one long "duplicate" group spanning far more than
				// $dateWindowDays, with users told to go delete rows that weren't
				// duplicates at all (#333).
				$daysDiff = abs((strtotime($tx['date']) - strtotime($prev['date'])) / 86400);

				if ($daysDiff <= $dateWindowDays) {
					$currentGroup[] = $tx;
					continue;
				}
			}

			// Flush the current group if it has duplicates
			if (count($currentGroup) > 1) {
				$groups[] = $currentGroup;
			}

			// Re-anchor at the window boundary: tail rows of the flushed
			// group that are within the window of THIS row still belong with
			// it. Without the carry, same-amount rows on the 1st, 4th and 5th
			// (3-day window) split as [1st, 4th] plus a lone 5th — a next-day
			// duplicate reported nowhere. Carrying the tail keeps every
			// within-window pair reported together (a boundary row can appear
			// in two adjacent groups), while the first-row anchor above still
			// caps every group's span at the window, so far-apart purchases
			// cannot chain (#333). The carried rows are by construction all
			// within the window of the new group's first row.
			$carried = [];
			if ($sameKey) {
				// Rows within a key are date-sorted, so the carryable rows
				// form a contiguous tail; the group's first row never
				// qualifies (its distance to $tx is why we are flushing).
				for ($i = count($currentGroup) - 1; $i >= 0; $i--) {
					$tailDiff = abs((strtotime($tx['date']) - strtotime($currentGroup[$i]['date'])) / 86400);
					if ($tailDiff > $dateWindowDays) {
						break;
					}
					array_unshift($carried, $currentGroup[$i]);
				}
			}
			$carried[] = $tx;
			$currentGroup = $carried;
		}

		// Don't forget the last group
		if (count($currentGroup) > 1) {
			$groups[] = $currentGroup;
		}

		// Format the output
		return array_map(function (array $group) {
			return array_map(function (array $tx) {
				return [
					'id' => (int)$tx['id'],
					'accountId' => (int)$tx['account_id'],
					'accountName' => $tx['account_name'],
					'currency' => $tx['account_currency'],
					'date' => $tx['date'],
					'description' => $tx['description'],
					'vendor' => $tx['vendor'] ?? null,
					'amount' => (float)$tx['amount'],
					'type' => $tx['type'],
					'categoryName' => $tx['category_name'] ?? null,
					// A split has no category of its own, so the dialog showed
					// a dash where a categorised receipt belonged (#360).
					'isSplit' => (bool)($tx['is_split'] ?? false),
					'status' => $tx['status'] ?? 'cleared',
					'billId' => isset($tx['bill_id']) ? (int)$tx['bill_id'] : null,
				];
			}, $group);
		}, array_values($groups));
	}
}
