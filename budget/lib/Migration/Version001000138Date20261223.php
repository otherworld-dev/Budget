<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Investments (#500): portfolios, the securities held in them, the trades
 * that make up their history and the prices typed in for them. Lots, gains
 * and values are worked out from these rows when read, never stored.
 */
class Version001000138Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_inv_ports')) {
			$table = $schema->createTable('budget_inv_ports');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('name', Types::STRING, ['notnull' => true, 'length' => 255]);
			// The account buys are paid from and sales are paid into
			$table->addColumn('account_id', Types::BIGINT, ['notnull' => false]);
			$table->addColumn('currency', Types::STRING, ['notnull' => true, 'length' => 10]);
			$table->addColumn('notes', Types::TEXT, ['notnull' => false]);
			// NULL counts as included
			$table->addColumn('in_net_worth', Types::BOOLEAN, ['notnull' => false, 'default' => true]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);
			$table->addColumn('updated_at', Types::DATETIME, ['notnull' => false]);

			$table->setPrimaryKey(['id'], 'budget_ivp_pk');
			$table->addIndex(['user_id'], 'budget_ivp_user');
		}

		if (!$schema->hasTable('budget_inv_secs')) {
			$table = $schema->createTable('budget_inv_secs');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('portfolio_id', Types::BIGINT, ['notnull' => true]);
			$table->addColumn('name', Types::STRING, ['notnull' => true, 'length' => 255]);
			$table->addColumn('isin', Types::STRING, ['notnull' => false, 'length' => 12]);
			$table->addColumn('ticker', Types::STRING, ['notnull' => false, 'length' => 32]);
			$table->addColumn('exchange', Types::STRING, ['notnull' => false, 'length' => 64]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);
			$table->addColumn('updated_at', Types::DATETIME, ['notnull' => false]);

			$table->setPrimaryKey(['id'], 'budget_ivs_pk');
			$table->addIndex(['user_id'], 'budget_ivs_user');
			$table->addIndex(['portfolio_id'], 'budget_ivs_port');
		}

		if (!$schema->hasTable('budget_inv_txs')) {
			$decimal = ['notnull' => false, 'precision' => 24, 'scale' => 8];
			$table = $schema->createTable('budget_inv_txs');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('portfolio_id', Types::BIGINT, ['notnull' => true]);
			// NULL for a fee charged for the whole portfolio
			$table->addColumn('security_id', Types::BIGINT, ['notnull' => false]);
			// buy, sell, dividend, fee or split (a stock split)
			$table->addColumn('type', Types::STRING, ['notnull' => true, 'length' => 16]);
			$table->addColumn('date', Types::DATE, ['notnull' => true]);
			// buy and sell
			$table->addColumn('quantity', Types::DECIMAL, $decimal);
			$table->addColumn('price', Types::DECIMAL, $decimal);
			$table->addColumn('fees', Types::DECIMAL, $decimal);
			$table->addColumn('tax', Types::DECIMAL, $decimal);
			// dividend and fee
			$table->addColumn('amount', Types::DECIMAL, $decimal);
			// split: ratio_new shares for every ratio_old
			$table->addColumn('ratio_new', Types::DECIMAL, $decimal);
			$table->addColumn('ratio_old', Types::DECIMAL, $decimal);
			$table->addColumn('notes', Types::TEXT, ['notnull' => false]);
			// The cash transaction, and whether the app booked it for this
			// row (it follows edits and deletes) or the user linked one
			$table->addColumn('transaction_id', Types::BIGINT, ['notnull' => false]);
			$table->addColumn('cash_created', Types::BOOLEAN, ['notnull' => false, 'default' => false]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);
			$table->addColumn('updated_at', Types::DATETIME, ['notnull' => false]);

			$table->setPrimaryKey(['id'], 'budget_ivt_pk');
			$table->addIndex(['user_id'], 'budget_ivt_user');
			$table->addIndex(['portfolio_id'], 'budget_ivt_port');
			$table->addIndex(['transaction_id'], 'budget_ivt_tx');
		}

		if (!$schema->hasTable('budget_inv_prices')) {
			$table = $schema->createTable('budget_inv_prices');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('security_id', Types::BIGINT, ['notnull' => true]);
			$table->addColumn('date', Types::DATE, ['notnull' => true]);
			$table->addColumn('price', Types::DECIMAL, ['notnull' => true, 'precision' => 24, 'scale' => 8]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);

			$table->setPrimaryKey(['id'], 'budget_ivq_pk');
			$table->addIndex(['user_id'], 'budget_ivq_user');
			$table->addUniqueIndex(['security_id', 'date'], 'budget_ivq_day');
		}

		return $schema;
	}
}
