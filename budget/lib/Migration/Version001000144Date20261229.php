<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * - budget_expense_shares.settlement_id: the settlement that settled a
 *   split, so that undoing it opens the split again. NULL on open splits and
 *   on those settled before this column existed.
 * - budget_savings_goals.saved_log: what a goal without a tag held on the
 *   days its amount changed, as JSON ([["2026-12-29", 150]]). The forecast
 *   reads the pace of saving from it. NULL until the amount next changes.
 */
class Version001000144Date20261229 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();
		$changed = false;

		if ($schema->hasTable('budget_expense_shares')) {
			$table = $schema->getTable('budget_expense_shares');
			if (!$table->hasColumn('settlement_id')) {
				$table->addColumn('settlement_id', Types::BIGINT, [
					'notnull' => false,
					'unsigned' => true,
				]);
				$changed = true;
			}
		}
		if ($schema->hasTable('budget_savings_goals')) {
			$table = $schema->getTable('budget_savings_goals');
			if (!$table->hasColumn('saved_log')) {
				$table->addColumn('saved_log', Types::TEXT, [
					'notnull' => false,
				]);
				$changed = true;
			}
		}

		return $changed ? $schema : null;
	}
}
