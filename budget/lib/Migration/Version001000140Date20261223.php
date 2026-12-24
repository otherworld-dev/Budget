<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Shared expenses paid by a contact (#477, #489).
 *
 * budget_shared_expenses holds an expense with no transaction of the user's
 * own behind it, because the contact paid it out of their pocket. Its splits
 * are ordinary budget_expense_shares rows with expense_id set and
 * transaction_id left NULL, so nothing that looks splits up by transaction
 * ever meets one, and transaction_id has to allow NULL.
 *
 * payer_share marks the split of the contact who paid: NULL on every other
 * row (and on every row from before), otherwise the part of the expense that
 * was the payer's own. The row's amount is what the user owes them for the
 * rest.
 */
class Version001000140Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_shared_expenses')) {
			$table = $schema->createTable('budget_shared_expenses');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('description', Types::STRING, ['notnull' => true, 'length' => 255]);
			$table->addColumn('date', Types::DATE, ['notnull' => true]);
			// The whole expense, always positive; 8 decimals as for transactions (#331)
			$table->addColumn('amount', Types::DECIMAL, ['notnull' => true, 'precision' => 24, 'scale' => 8]);
			$table->addColumn('currency', Types::STRING, ['notnull' => true, 'length' => 10]);
			$table->addColumn('notes', Types::TEXT, ['notnull' => false]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);
			$table->addColumn('updated_at', Types::DATETIME, ['notnull' => false]);

			$table->setPrimaryKey(['id'], 'budget_shexp_pk');
			$table->addIndex(['user_id'], 'budget_shexp_user');
		}

		if ($schema->hasTable('budget_expense_shares')) {
			$table = $schema->getTable('budget_expense_shares');
			$table->changeColumn('transaction_id', ['notnull' => false]);
			if (!$table->hasColumn('expense_id')) {
				$table->addColumn('expense_id', Types::BIGINT, ['notnull' => false]);
				$table->addIndex(['expense_id'], 'bgt_expshare_exp');
			}
			if (!$table->hasColumn('payer_share')) {
				$table->addColumn('payer_share', Types::DECIMAL, ['notnull' => false, 'precision' => 24, 'scale' => 8]);
			}
		}

		return $schema;
	}
}
