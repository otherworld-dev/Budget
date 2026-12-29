<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * Builds query filters for transaction queries.
 * Eliminates duplication between main queries and count queries.
 */
class QueryFilterBuilder {
	/**
	 * @param IDBConnection|null $db Escapes LIKE patterns. The query builder
	 *                               only gained escapeLikeParameter() in Nextcloud 31, so on 30 (the
	 *                               oldest server info.xml allows) calling it there made every
	 *                               transaction search throw; the connection has had it throughout.
	 */
	public function __construct(
		private ?IDBConnection $db = null,
	) {
	}

	/**
	 * Escape the LIKE wildcards in user input. Without a connection (unit
	 * tests) this is the server's own implementation, which is the same on
	 * every supported version.
	 */
	public function escapeLike(string $value): string {
		return $this->db !== null ? $this->db->escapeLikeParameter($value) : addcslashes($value, '\\_%');
	}
	/**
	 * The ids a category filter names: a single id, or the comma-separated list
	 * a chart drill-down from an aggregated top-level slice passes (#317).
	 *
	 * 'uncategorized', an empty value and anything non-numeric all yield an
	 * empty list. Shared with TransactionService so the SQL and the split
	 * portion it attaches to each row can never disagree about what was asked
	 * for (#359).
	 *
	 * @return int[]
	 */
	public static function parseCategoryIds(mixed $category): array {
		if ($category === null || $category === '' || $category === 'uncategorized') {
			return [];
		}

		return array_values(array_filter(array_map('intval', explode(',', (string)$category))));
	}

	/**
	 * Correlated EXISTS testing whether a transaction has any rows in
	 * budget_tx_splits. The one shared "does this row have parts?" expression:
	 * TransactionMapper and ImportRuleService build their split-partition
	 * predicates from it, so every surface asks the question with the same SQL.
	 *
	 * Deliberately not a join: callers guard aggregates that sum t.amount and
	 * pageable row queries that count COUNT(t.id), and a join would repeat the
	 * row once per part. Identifiers stay unquoted — none are reserved, and
	 * unquoted folds to the lowercase the table was created with on PostgreSQL.
	 */
	public static function hasSplitPartsExpr(IQueryBuilder $qb, string $alias): string {
		return 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_tx_splits') . ' bsx'
			. ' WHERE bsx.transaction_id = ' . $alias . '.id)';
	}

	/**
	 * Apply transaction filters to a query builder.
	 *
	 * @param IQueryBuilder $qb The query builder to modify
	 * @param array $filters The filters to apply
	 * @param string $alias The table alias (default: 't')
	 */
	public function applyTransactionFilters(IQueryBuilder $qb, array $filters, string $alias = 't'): void {
		// Account filter
		if (!empty($filters['accountId'])) {
			$qb->andWhere($qb->expr()->eq(
				"{$alias}.account_id",
				$qb->createNamedParameter($filters['accountId'], IQueryBuilder::PARAM_INT)
			));
		}

		// Category filter — accepts a single id or a comma-separated id list
		// (a pie-chart drill-down from an aggregated top-level slice passes
		// the parent plus all its subcategories, #317)
		if (!empty($filters['category'])) {
			if ($filters['category'] === 'uncategorized') {
				$noCategory = $qb->expr()->isNull("{$alias}.category_id");
				// A split parent's own category is deliberately cleared when
				// the transaction is split (the categories move to the split
				// rows), so "category_id IS NULL" alone matches every split
				// transaction and listed them all as uncategorised (#356).
				// The guard is the same partition complement findUncategorized
				// uses — explicitly-unsplit rows, or rows with no parts at
				// all. Plain true-or-NULL still passed a NULL-flag row
				// (is_split predates its own default) that HAS parts, and
				// inline categorisation from this very list is how rows
				// carrying both a category and parts get minted (#360).
				$notSplit = $qb->expr()->orX(
					$qb->expr()->eq("{$alias}.is_split", $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)),
					'NOT ' . self::hasSplitPartsExpr($qb, $alias)
				);
				if (empty($filters['inReports'])) {
					$qb->andWhere($noCategory)->andWhere($notSplit);
				} else {
					// A report counts a split's part with no category as
					// uncategorised money, so the list behind it shows the split
					$qb->andWhere($qb->expr()->orX(
						$qb->expr()->andX($noCategory, $notSplit),
						$qb->expr()->andX(
							ReportScope::splitParentPredicate($qb, $alias),
							'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_tx_splits') . ' bsu'
								. ' WHERE bsu.transaction_id = ' . $alias . '.id AND bsu.category_id IS NULL)'
						)
					));
				}
			} else {
				$ids = self::parseCategoryIds($filters['category']);
				if (count($ids) > 1) {
					$ownCategory = $qb->expr()->in(
						"{$alias}.category_id",
						$qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)
					);
				} else {
					$ownCategory = $qb->expr()->eq(
						"{$alias}.category_id",
						$qb->createNamedParameter($ids[0] ?? 0, IQueryBuilder::PARAM_INT)
					);
				}

				if ($ids === []) {
					$qb->andWhere($ownCategory);
				} else {
					// A split transaction's own category_id is deliberately NULL —
					// its categories moved to its budget_tx_splits rows — so the
					// test above can never match one. Filtering by a category
					// therefore hid every split that spent in it, while the
					// spending charts, which do read the split rows, counted the
					// same money: the slice and the list it opens disagreed (#359).
					//
					// Correlated EXISTS, deliberately not a join: findWithFilters()
					// counts with COUNT(t.id) and pages this same predicate, so a
					// receipt with two parts in the filtered category has to stay
					// exactly one row. Identifiers inside stay unquoted — none are
					// reserved, and unquoted folds to the lowercase the table was
					// created with on PostgreSQL.
					$splitIds = $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY);
					$splitMatch = 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_tx_splits') . ' bsx'
						. ' WHERE bsx.transaction_id = ' . $alias . '.id'
						. ' AND bsx.category_id IN (' . $splitIds . '))';

					// Guarded by is_split so the splits table alone can never
					// put a transaction in a category: a row explicitly marked
					// unsplit is not a split, whatever rows happen to reference
					// it. NULL is kept because is_split post-dates its own
					// default and old rows hold it (#356).
					$qb->andWhere($qb->expr()->orX(
						$ownCategory,
						$qb->expr()->andX(
							$splitMatch,
							$qb->expr()->orX(
								$qb->expr()->eq("{$alias}.is_split", $qb->createNamedParameter(true, IQueryBuilder::PARAM_BOOL)),
								$qb->expr()->isNull("{$alias}.is_split")
							)
						)
					));
				}
			}
		}

		// Everything the uncategorised filter above leaves out, and nothing it
		// keeps: a category of its own, or a split parent that has parts (its
		// categories are on them). The exact negation of that branch, spelled
		// out because NOT over a NULL is_split is NULL, never true: the flag
		// half is splitParentPredicate(), true or NULL (#356).
		if (!empty($filters['categorized'])) {
			$qb->andWhere($qb->expr()->orX(
				$qb->expr()->isNotNull("{$alias}.category_id"),
				$qb->expr()->andX(
					ReportScope::splitParentPredicate($qb, $alias),
					self::hasSplitPartsExpr($qb, $alias)
				)
			));
		}

		// Type filter (debit/credit/split)
		if (!empty($filters['type'])) {
			if ($filters['type'] === 'split') {
				$qb->andWhere($qb->expr()->eq(
					"{$alias}.is_split",
					$qb->createNamedParameter(true, IQueryBuilder::PARAM_BOOL)
				));
			} else {
				$qb->andWhere($qb->expr()->eq(
					"{$alias}.type",
					$qb->createNamedParameter($filters['type'])
				));
			}
		}

		// Date range filters
		if (!empty($filters['dateFrom'])) {
			$qb->andWhere($qb->expr()->gte(
				"{$alias}.date",
				$qb->createNamedParameter($filters['dateFrom'])
			));
		}

		if (!empty($filters['dateTo'])) {
			$qb->andWhere($qb->expr()->lte(
				"{$alias}.date",
				$qb->createNamedParameter($filters['dateTo'])
			));
		}

		// Creation date range filters (created_at is DATETIME, so date-only
		// values are normalized: "from" uses >= start of day, "to" uses < next day)
		if (!empty($filters['createdAtFrom'])) {
			$timestamp = strtotime($filters['createdAtFrom']);
			if ($timestamp !== false) {
				$qb->andWhere($qb->expr()->gte(
					"{$alias}.created_at",
					$qb->createNamedParameter(date('Y-m-d', $timestamp))
				));
			}
		}

		if (!empty($filters['createdAtTo'])) {
			$timestamp = strtotime($filters['createdAtTo'] . ' +1 day');
			if ($timestamp !== false) {
				$qb->andWhere($qb->expr()->lt(
					"{$alias}.created_at",
					$qb->createNamedParameter(date('Y-m-d', $timestamp))
				));
			}
		}

		// Amount range filters
		if (!empty($filters['amountMin'])) {
			$qb->andWhere($qb->expr()->gte(
				"{$alias}.amount",
				$qb->createNamedParameter($filters['amountMin'])
			));
		}

		if (!empty($filters['amountMax'])) {
			$qb->andWhere($qb->expr()->lte(
				"{$alias}.amount",
				$qb->createNamedParameter($filters['amountMax'])
			));
		}

		// Text search filter
		// iLike + lowered pattern: plain LIKE is case-sensitive on PostgreSQL and SQLite
		if (!empty($filters['search'])) {
			$searchPattern = '%' . $this->escapeLike(mb_strtolower($filters['search'])) . '%';
			$qb->andWhere(
				$qb->expr()->orX(
					$qb->expr()->iLike("{$alias}.description", $qb->createNamedParameter($searchPattern)),
					$qb->expr()->iLike("{$alias}.vendor", $qb->createNamedParameter($searchPattern)),
					$qb->expr()->iLike("{$alias}.reference", $qb->createNamedParameter($searchPattern)),
					$qb->expr()->iLike("{$alias}.notes", $qb->createNamedParameter($searchPattern))
				)
			);
		}

		// Reconciled filter. The column is nullable, and a row that holds NULL
		// has never been reconciled, so it belongs with the unreconciled
		// ones, as every reconciliation query treats it. Comparing with 0
		// alone left such a row out of both halves of the list.
		if (isset($filters['reconciled']) && $filters['reconciled'] !== null) {
			$matches = $qb->expr()->eq(
				"{$alias}.reconciled",
				$qb->createNamedParameter($filters['reconciled'] ? 1 : 0, IQueryBuilder::PARAM_INT)
			);
			$qb->andWhere($filters['reconciled']
				? $matches
				: $qb->expr()->orX($matches, $qb->expr()->isNull("{$alias}.reconciled")));
		}

		// Status filter (cleared/scheduled/pending)
		if (!empty($filters['status'])) {
			if ($filters['status'] === 'scheduled') {
				$qb->andWhere($qb->expr()->eq(
					"{$alias}.status",
					$qb->createNamedParameter('scheduled')
				));
			} elseif ($filters['status'] === 'pending') {
				$qb->andWhere($qb->expr()->eq(
					"{$alias}.status",
					$qb->createNamedParameter('pending')
				));
			} elseif ($filters['status'] === 'cleared') {
				$qb->andWhere(
					$qb->expr()->orX(
						$qb->expr()->eq("{$alias}.status", $qb->createNamedParameter('cleared')),
						$qb->expr()->isNull("{$alias}.status")
					)
				);
			}
		}

		// Vendor filter
		if (!empty($filters['vendor'])) {
			$qb->andWhere($qb->expr()->eq(
				"{$alias}.vendor",
				$qb->createNamedParameter($filters['vendor'])
			));
		}

		// Tag filter: any of the tags, on the whole transaction or on one of
		// its parts (#496). With a category chosen as well, the part carrying
		// the tag has to be one filed under it. EXISTS, never a join, for the
		// reason the category filter gives. The public API asks for tags on
		// the whole transaction only ('tagsOnParts' false): it lists no
		// part's tags, so a row matched through one would come without reason.
		if (!empty($filters['tagIds']) && is_array($filters['tagIds'])) {
			$tagIds = $qb->createNamedParameter(array_map('intval', array_values($filters['tagIds'])), IQueryBuilder::PARAM_INT_ARRAY);
			$onWhole = 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_transaction_tags') . ' btt'
				. ' WHERE btt.transaction_id = ' . $alias . '.id AND btt.tag_id IN (' . $tagIds . '))';
			if (($filters['tagsOnParts'] ?? true) === false) {
				$qb->andWhere($onWhole);
			} else {
				$categoryIds = self::parseCategoryIds($filters['category'] ?? null);
				$onPart = 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_tx_splits') . ' bsp'
					. ' INNER JOIN ' . $qb->getTableName('budget_split_tags') . ' bst ON bst.split_id = bsp.id'
					. ' WHERE bsp.transaction_id = ' . $alias . '.id AND bst.tag_id IN (' . $tagIds . ')'
					. ($categoryIds === [] ? '' : ' AND bsp.category_id IN (' . implode(', ', $categoryIds) . ')')
					. ')';
				$tagged = $qb->expr()->orX(
					$onWhole,
					$qb->expr()->andX($onPart, ReportScope::splitParentPredicate($qb, $alias))
				);
				if (!empty($filters['inReports']) && !empty($filters['includeUntagged'])) {
					$untaggedPart = 'EXISTS (SELECT 1 FROM ' . $qb->getTableName('budget_tx_splits') . ' bsq'
						. ' WHERE bsq.transaction_id = ' . $alias . '.id AND ' . ReportScope::partUntagged($qb, 'bsq')
						. ($categoryIds === [] ? '' : ' AND bsq.category_id IN (' . implode(', ', $categoryIds) . ')')
						. ')';
					$tagged = $qb->expr()->orX($tagged, $qb->expr()->andX(
						ReportScope::wholeUntagged($qb),
						$qb->expr()->orX(ReportScope::directRowPredicate($qb, $alias), $untaggedPart)
					));
				}
				$qb->andWhere($tagged);
			}
		}

		// The list behind a report's slice: only what the reports count, so
		// that it adds up to the slice. With no single account, as there,
		// transfers and accounts left out of reports don't count.
		if (!empty($filters['inReports'])) {
			ReportScope::excludeScheduledFuture($qb, $alias, $filters['today'] ?? null);
			if (empty($filters['accountId'])) {
				ReportScope::excludeReportExcludedAccounts($qb);
				$qb->andWhere($qb->expr()->isNull("{$alias}.linked_transaction_id"));
			}
		}
	}

	/**
	 * Apply sorting to a query builder.
	 *
	 * @param IQueryBuilder $qb The query builder to modify
	 * @param string|null $sortField The field to sort by
	 * @param string|null $sortDirection The sort direction (ASC/DESC)
	 * @param string $alias The table alias
	 */
	public function applySorting(
		IQueryBuilder $qb,
		?string $sortField = null,
		?string $sortDirection = null,
		string $alias = 't',
	): void {
		$sortField = $sortField ?? 'date';
		// Straight from the request: orderBy() does not quote its direction,
		// so anything but ASC/DESC would be written into the SQL verbatim
		$sortDirection = strtoupper(trim((string)$sortDirection)) === 'ASC' ? 'ASC' : 'DESC';

		// Map frontend sort fields to database fields
		$sortFieldMap = [
			'date' => "{$alias}.date",
			'description' => "{$alias}.description",
			'amount' => "{$alias}.amount",
			'type' => "{$alias}.type",
			'category' => "{$alias}.category_id",
			'account' => "{$alias}.account_id",
			'vendor' => "{$alias}.vendor",
			'reconciled' => "{$alias}.reconciled",
			'status' => "{$alias}.status",
			'createdAt' => "{$alias}.created_at",
		];

		$dbSortField = $sortFieldMap[$sortField] ?? "{$alias}.date";
		$qb->orderBy($dbSortField, $sortDirection);

		// Add secondary sort by ID for consistency
		$qb->addOrderBy("{$alias}.id", 'DESC');
	}

	/**
	 * Apply pagination to a query builder.
	 *
	 * @param IQueryBuilder $qb The query builder to modify
	 * @param int $limit Maximum results
	 * @param int $offset Starting offset
	 */
	public function applyPagination(IQueryBuilder $qb, int $limit, int $offset): void {
		$qb->setMaxResults($limit);
		$qb->setFirstResult($offset);
	}

	/**
	 * Get list of supported filter keys.
	 *
	 * @return array<string>
	 */
	public function getSupportedFilters(): array {
		return [
			'accountId',
			'category',
			'type',
			'dateFrom',
			'dateTo',
			'amountMin',
			'amountMax',
			'search',
			'reconciled',
			'status',
			'vendor',
			'tagIds',
			'createdAtFrom',
			'createdAtTo',
		];
	}

	/**
	 * Get list of supported sort fields.
	 *
	 * @return array<string>
	 */
	public function getSupportedSortFields(): array {
		return [
			'date',
			'description',
			'amount',
			'type',
			'category',
			'account',
			'vendor',
			'reconciled',
			'status',
			'createdAt',
		];
	}
}
