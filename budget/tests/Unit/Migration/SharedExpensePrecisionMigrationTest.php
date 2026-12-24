<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Migration;

use OCA\Budget\Migration\Version001000141Date20261223;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use PHPUnit\Framework\TestCase;

/**
 * A split of a BTC transaction was rounded to hundredths of a coin, and a
 * four-letter currency code did not fit. The migration widens both columns
 * on both tables and touches nothing else.
 */
class SharedExpensePrecisionMigrationTest extends TestCase {
	public function testWidensAmountAndCurrencyOnBothTables(): void {
		$changes = new \ArrayObject();
		$table = new class($changes) {
			public function __construct(
				private \ArrayObject $changes,
			) {
			}

			public function hasColumn(string $name): bool {
				return $name === 'currency';
			}

			public function changeColumn(string $name, array $options): void {
				$this->changes[] = [$name, $options];
			}
		};
		$schema = $this->createMock(ISchemaWrapper::class);
		$schema->method('hasTable')->willReturn(true);
		$schema->method('getTable')->willReturn($table);

		(new Version001000141Date20261223())->changeSchema($this->createMock(IOutput::class), fn () => $schema, []);

		$expected = [
			['amount', ['notnull' => true, 'precision' => 24, 'scale' => 8]],
			['currency', ['notnull' => false, 'length' => 10]],
		];
		$this->assertSame([...$expected, ...$expected], $changes->getArrayCopy());
	}
}
