<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * The cash side of an investment transaction (#500).
 *
 * - invest_tx_id is the investment transaction a row in an account belongs
 *   to, as pension_contrib_id is for pensions.
 * - invest_move marks the cash of a buy or a sale: money that changed form,
 *   so reports, budgets and averages leave it out. Dividends and fees carry
 *   invest_tx_id only, as they are real income and spending. It outlives the
 *   investment transaction when a portfolio is deleted.
 */
class Version001000139Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_transactions')) {
			return null;
		}
		$table = $schema->getTable('budget_transactions');
		$changed = false;
		if (!$table->hasColumn('invest_tx_id')) {
			$table->addColumn('invest_tx_id', Types::BIGINT, ['notnull' => false]);
			$changed = true;
		}
		if (!$table->hasColumn('invest_move')) {
			$table->addColumn('invest_move', Types::BOOLEAN, ['notnull' => false]);
			$changed = true;
		}
		return $changed ? $schema : null;
	}
}
