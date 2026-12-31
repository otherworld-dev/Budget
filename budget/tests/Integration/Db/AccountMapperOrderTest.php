<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Db;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * The dashboard lists its accounts with findByIds(). Without an ORDER BY,
 * Postgres returns a row that was just updated last, so the tile shuffled.
 */
class AccountMapperOrderTest extends IntegrationTestCase {
	public function testFindByIdsSortsByNameAlsoAfterAChange(): void {
		$mapper = \OCP\Server::get(AccountMapper::class);
		$ids = [];
		foreach (['Pocket', 'Card', 'Dollars'] as $name) {
			$ids[$name] = $this->makeAccount(['name' => $name])->getId();
		}

		$names = fn (): array => array_map(
			static fn ($account) => $account->getName(),
			$mapper->findByIds(array_values($ids)),
		);
		$this->assertSame(['Card', 'Dollars', 'Pocket'], $names());

		$card = $mapper->findById($ids['Card']);
		$card->setBalance(5.0);
		$mapper->update($card);
		$this->assertSame(['Card', 'Dollars', 'Pocket'], $names());
	}
}
