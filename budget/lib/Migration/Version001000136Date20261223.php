<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Accounts left out of budgets (#503): reports still count them.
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

		return $schema;
	}
}
