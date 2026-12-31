<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Widen the asset and reconciliation money columns to 8 decimal places, as
 * #331 (Version001000091Date20260726) did for transactions and accounts.
 *
 * An asset held in BTC saved 0.07500000 as 0.08, because the DECIMAL(15,2)
 * columns rounded on write; a BTC statement balance did the same in the
 * DECIMAL(20,2) reconciliation columns (#511). Widening is lossless: existing
 * values keep their digits, and nullability and defaults are unchanged.
 */
class Version001000133Date20261216 extends SimpleMigrationStep {
	/**
	 * table => [column => notnull]
	 */
	public const COLUMNS = [
		'budget_assets' => ['current_value' => false, 'purchase_price' => false],
		'budget_asset_snaps' => ['value' => true],
		'budget_recon_sessions' => ['statement_balance' => true, 'starting_balance' => true],
	];

	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		foreach (self::COLUMNS as $tableName => $columns) {
			if (!$schema->hasTable($tableName)) {
				continue;
			}
			$table = $schema->getTable($tableName);
			foreach ($columns as $column => $notNull) {
				if ($table->hasColumn($column)) {
					$table->changeColumn($column, [
						'notnull' => $notNull,
						'precision' => 24,
						'scale' => 8,
					]);
				}
			}
		}

		return $schema;
	}
}
