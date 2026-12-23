<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Money moved between envelope budgets (#495): a ledger of its own, so a move
 * never becomes a transaction. A deleted category leaves its side null.
 */
class Version001000135Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_env_moves')) {
			$table = $schema->createTable('budget_env_moves');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('from_category_id', Types::BIGINT, ['notnull' => false]);
			$table->addColumn('to_category_id', Types::BIGINT, ['notnull' => false]);
			$table->addColumn('amount', Types::DECIMAL, [
				'notnull' => true,
				'precision' => 24,
				'scale' => 8,
			]);
			// The budget month the money moves in, YYYY-MM
			$table->addColumn('month', Types::STRING, ['notnull' => true, 'length' => 7]);
			$table->addColumn('note', Types::STRING, ['notnull' => false, 'length' => 255]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);

			$table->setPrimaryKey(['id'], 'budget_envm_pk');
			$table->addIndex(['user_id', 'month'], 'budget_envm_um');
		}

		return $schema;
	}
}
