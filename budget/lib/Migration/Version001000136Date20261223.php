<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Accounts left out of budgets, which reports still count, and combined
 * budgets: one limit over any chosen categories and accounts (#503).
 */
class Version001000136Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if ($schema->hasTable('budget_accounts')) {
			$table = $schema->getTable('budget_accounts');
			if (!$table->hasColumn('excluded_from_budget')) {
				$table->addColumn('excluded_from_budget', Types::BOOLEAN, ['notnull' => false, 'default' => false]);
			}
		}

		if (!$schema->hasTable('budget_cmb_budgets')) {
			$table = $schema->createTable('budget_cmb_budgets');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('name', Types::STRING, ['notnull' => true, 'length' => 255]);
			$table->addColumn('amount', Types::DECIMAL, [
				'notnull' => true,
				'precision' => 24,
				'scale' => 8,
			]);
			$table->addColumn('period', Types::STRING, ['notnull' => true, 'length' => 16, 'default' => 'monthly']);
			// {"categoryIds": [...], "accountIds": [...]}; no accountIds means
			// every account that counts towards budgets
			$table->addColumn('scope', Types::TEXT, ['notnull' => true]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);
			$table->addColumn('updated_at', Types::DATETIME, ['notnull' => true]);

			$table->setPrimaryKey(['id'], 'budget_cmb_pk');
			$table->addIndex(['user_id'], 'budget_cmb_user');
		}

		return $schema;
	}
}
