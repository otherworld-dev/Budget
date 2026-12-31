<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Widen the split and settlement amounts to 8 decimal places, as #331
 * (Version001000091Date20260726) did for transactions and accounts: a split
 * of a BTC transaction was rounded to hundredths of a coin on write.
 * Their currency column goes from 3 to 10 characters for the same reason:
 * USDT, DOGE and the like did not fit. Widening is lossless, and nullability
 * is unchanged.
 */
class Version001000141Date20261223 extends SimpleMigrationStep {
	public const TABLES = ['budget_expense_shares', 'budget_settlements'];

	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		foreach (self::TABLES as $tableName) {
			if (!$schema->hasTable($tableName)) {
				continue;
			}
			$table = $schema->getTable($tableName);
			$table->changeColumn('amount', [
				'notnull' => true,
				'precision' => 24,
				'scale' => 8,
			]);
			if ($table->hasColumn('currency')) {
				$table->changeColumn('currency', ['notnull' => false, 'length' => 10]);
			}
		}

		return $schema;
	}
}
