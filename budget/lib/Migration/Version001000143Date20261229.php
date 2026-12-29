<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * The day a debt payoff scenario was made active:
 * budget_dscn.activated_at. Progress against the plan counts from it. NULL,
 * as on every existing row, falls back to the day it was created.
 */
class Version001000143Date20261229 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_dscn')) {
			return null;
		}
		$table = $schema->getTable('budget_dscn');
		if ($table->hasColumn('activated_at')) {
			return null;
		}
		$table->addColumn('activated_at', Types::STRING, [
			'notnull' => false,
			'length' => 19,
		]);
		return $schema;
	}
}
