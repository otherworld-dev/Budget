<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Migration;

use OCA\Budget\Migration\Version001000133Date20261216;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use PHPUnit\Framework\TestCase;

/**
 * An asset or statement balance in BTC was rounded to 2dp by its column
 * (#511). The migration widens exactly those five columns to DECIMAL(24,8),
 * keeping each column's nullability, and skips what is not there.
 */
class AssetReconPrecisionMigrationTest extends TestCase {

	/**
	 * A stand-in for a Doctrine table that records changeColumn() calls.
	 */
	private function fakeTable(array $columns): object {
		return new class($columns) {
			public array $changes = [];

			public function __construct(
				private array $columns,
			) {
			}

			public function hasColumn(string $name): bool {
				return in_array($name, $this->columns, true);
			}

			public function changeColumn(string $name, array $options): void {
				$this->changes[$name] = $options;
			}
		};
	}

	private function migrate(array $tables): ?ISchemaWrapper {
		$schema = $this->createMock(ISchemaWrapper::class);
		$schema->method('hasTable')->willReturnCallback(fn (string $t) => isset($tables[$t]));
		$schema->method('getTable')->willReturnCallback(fn (string $t) => $tables[$t]);

		return (new Version001000133Date20261216())->changeSchema(
			$this->createMock(IOutput::class),
			fn () => $schema,
			[]
		);
	}

	public function testWidensTheFiveMoneyColumnsTo8Decimals(): void {
		$assets = $this->fakeTable(['current_value', 'purchase_price', 'currency']);
		$snaps = $this->fakeTable(['value']);
		$sessions = $this->fakeTable(['statement_balance', 'starting_balance', 'status']);

		$this->assertNotNull($this->migrate([
			'budget_assets' => $assets,
			'budget_asset_snaps' => $snaps,
			'budget_recon_sessions' => $sessions,
		]));

		$wide = fn (bool $notNull) => ['notnull' => $notNull, 'precision' => 24, 'scale' => 8];
		$this->assertSame([
			'current_value' => $wide(false),
			'purchase_price' => $wide(false),
		], $assets->changes);
		$this->assertSame(['value' => $wide(true)], $snaps->changes);
		$this->assertSame([
			'statement_balance' => $wide(true),
			'starting_balance' => $wide(true),
		], $sessions->changes);
	}

	public function testMissingTablesAndColumnsAreSkipped(): void {
		$assets = $this->fakeTable(['current_value']);

		$this->migrate(['budget_assets' => $assets]);

		$this->assertSame(['current_value'], array_keys($assets->changes));
	}
}
