<?php

declare(strict_types=1);

namespace OCA\Budget\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Tags on the parts of a split transaction (#496, #515), next to the tags
 * the whole transaction already has in budget_transaction_tags.
 */
class Version001000134Date20261223 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('budget_split_tags')) {
			$table = $schema->createTable('budget_split_tags');
			$table->addColumn('id', Types::BIGINT, ['autoincrement' => true, 'notnull' => true, 'unsigned' => true]);
			$table->addColumn('split_id', Types::BIGINT, ['notnull' => true, 'unsigned' => true]);
			$table->addColumn('tag_id', Types::BIGINT, ['notnull' => true, 'unsigned' => true]);
			$table->addColumn('created_at', Types::DATETIME, ['notnull' => true]);

			$table->setPrimaryKey(['id'], 'budget_spt_pk');
			$table->addUniqueIndex(['split_id', 'tag_id'], 'budget_spt_uniq');
			$table->addIndex(['tag_id'], 'budget_spt_tag');
		}

		return $schema;
	}
}
