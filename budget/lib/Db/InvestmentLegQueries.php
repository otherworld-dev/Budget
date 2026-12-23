<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * Finding the cash side of investment transactions (#500), as
 * PensionLegQueries does for pensions.
 */
class InvestmentLegQueries {
	public function __construct(
		private IDBConnection $db,
	) {
	}

	/**
	 * Rows in the account that could be the cash of an investment
	 * transaction: money in the same direction, an amount within the range,
	 * dated within the window, and claimed by nothing else (a bill, a
	 * transfer, a pension or another investment transaction).
	 *
	 * @param bool $importedOnly only rows a statement or bank sync brought in
	 * @return list<array{id: int, date: string, description: string, vendor: ?string, amount: string, categorised: bool, imported: bool}>
	 */
	public function findFree(int $accountId, string $type, string $minAmount, string $maxAmount, string $from, string $to, bool $importedOnly): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('id', 'date', 'description', 'vendor', 'amount', 'category_id', 'is_split', 'import_id')
			->from('budget_transactions')
			->where($qb->expr()->eq('account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('type', $qb->createNamedParameter($type)))
			->andWhere($qb->expr()->gte('amount', $qb->createNamedParameter($minAmount)))
			->andWhere($qb->expr()->lte('amount', $qb->createNamedParameter($maxAmount)))
			->andWhere($qb->expr()->gte('date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('date', $qb->createNamedParameter($to)))
			->andWhere($qb->expr()->isNull('invest_tx_id'))
			->andWhere($qb->expr()->isNull('pension_contrib_id'))
			->andWhere($qb->expr()->isNull('linked_transaction_id'))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('bill_id'),
				$qb->expr()->eq('bill_id', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT))
			))
			->andWhere($qb->expr()->orX(
				$qb->expr()->neq('status', $qb->createNamedParameter('scheduled')),
				$qb->expr()->isNull('status')
			))
			->orderBy('date', 'ASC')
			->addOrderBy('id', 'ASC');
		if ($importedOnly) {
			$qb->andWhere($qb->expr()->isNotNull('import_id'))
				->andWhere($qb->expr()->neq('import_id', $qb->createNamedParameter('')));
		}

		$result = $qb->executeQuery();
		$rows = [];
		while ($row = $result->fetch()) {
			$rows[] = [
				'id' => (int)$row['id'],
				'date' => substr((string)$row['date'], 0, 10),
				'description' => (string)$row['description'],
				'vendor' => $row['vendor'] !== null ? (string)$row['vendor'] : null,
				'amount' => (string)$row['amount'],
				'categorised' => $row['category_id'] !== null || !empty($row['is_split']),
				'imported' => ($row['import_id'] ?? '') !== '',
			];
		}
		$result->closeCursor();
		return $rows;
	}

	/**
	 * Cash rows the app booked itself for investment transactions in the
	 * account, dated within the window and not reconciled: what the bank's
	 * own row of the same money takes the place of.
	 *
	 * @return list<array{id: int, date: string, type: string, amount: string, investTxId: int}>
	 */
	public function findAppCreated(int $accountId, string $from, string $to): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('t.id', 't.date', 't.type', 't.amount', 't.invest_tx_id')
			->from('budget_transactions', 't')
			->innerJoin('t', 'budget_inv_txs', 'i', $qb->expr()->eq('t.invest_tx_id', 'i.id'))
			->where($qb->expr()->eq('t.account_id', $qb->createNamedParameter($accountId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('i.cash_created', $qb->createNamedParameter(true, IQueryBuilder::PARAM_BOOL)))
			->andWhere($qb->expr()->orX(
				$qb->expr()->isNull('t.reconciled'),
				$qb->expr()->eq('t.reconciled', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL))
			))
			->andWhere($qb->expr()->gte('t.date', $qb->createNamedParameter($from)))
			->andWhere($qb->expr()->lte('t.date', $qb->createNamedParameter($to)))
			->orderBy('t.date', 'ASC')
			->addOrderBy('t.id', 'ASC');

		$result = $qb->executeQuery();
		$rows = [];
		while ($row = $result->fetch()) {
			$rows[] = [
				'id' => (int)$row['id'],
				'date' => substr((string)$row['date'], 0, 10),
				'type' => (string)$row['type'],
				'amount' => (string)$row['amount'],
				'investTxId' => (int)$row['invest_tx_id'],
			];
		}
		$result->closeCursor();
		return $rows;
	}

	/**
	 * The rows' investment transactions are going: they keep the mark that
	 * holds a buy or a sale out of spending and income (the money did move
	 * to or from an investment, tracked or not) and lose the link.
	 *
	 * @param int[] $investTxIds
	 */
	public function detach(array $investTxIds): void {
		foreach (array_chunk($investTxIds, 500) as $chunk) {
			$qb = $this->db->getQueryBuilder();
			$qb->update('budget_transactions')
				->set('invest_tx_id', $qb->createNamedParameter(null, IQueryBuilder::PARAM_NULL))
				->where($qb->expr()->in('invest_tx_id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)));
			$qb->executeStatement();
		}
	}
}
