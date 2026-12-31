<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * A budget for one month only (#507, #508): a category's amount for that
 * budget month, after which its normal budget applies again.
 */
class Version001000137Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_month_bgts')) {
			$table = $schema->createTable('budget_month_bgts');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true]);
			$table->addColumn('user_id', Types::STRING, ['notnull' => true, 'length' => 64]);
			$table->addColumn('category_id', Types::BIGINT, ['notnull' => true]);
			// The budget month, YYYY-MM
			$table->addColumn('month', Types::STRING, ['notnull' => true, 'length' => 7]);
			$table->addColumn('amount', Types::DECIMAL, [
				'notnull' => true,
				'precision' => 24,
				'scale' => 8,
			]);

			$table->setPrimaryKey(['id'], 'budget_mbgt_pk');
			$table->addUniqueIndex(['user_id', 'category_id', 'month'], 'budget_mbgt_ucm');
		}

		return $schema;
	}
}
