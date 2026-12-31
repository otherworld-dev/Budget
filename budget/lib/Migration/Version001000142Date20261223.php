<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Recurring income can pay a different amount in some months (#508):
 * budget_recurring_income.month_amounts, a JSON object of month => amount.
 * NULL, as on every existing row, means the same amount all year.
 */
class Version001000142Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_recurring_income')) {
			return null;
		}
		$table = $schema->getTable('budget_recurring_income');
		if ($table->hasColumn('month_amounts')) {
			return null;
		}
		$table->addColumn('month_amounts', Types::STRING, [
			'notnull' => false,
			'length' => 512,
		]);
		return $schema;
	}
}
