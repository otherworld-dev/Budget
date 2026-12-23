<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Service\FactoryResetService;
use OCA\Budget\Service\Investment\InvestmentService;
use OCA\Budget\Service\MigrationService;
use OCA\Budget\Service\TransactionService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * Investments (#500) paid from an account another user shares: Ann's
 * portfolio books its cash into Bob's account. Whichever of them restores a
 * backup or resets, neither may be left with an id that leads nowhere.
 */
class InvestmentLinksTest extends IntegrationTestCase {
	private string $bob;
	private int $joint;
	private int $portfolio;
	private int $buy;

	protected function setUp(): void {
		parent::setUp();
		$now = $this->now();
		$this->bob = $this->newUserId();
		$this->joint = $this->makeAccount(['name' => 'Joint', 'balance' => 5000, 'openingBalance' => 5000], $this->bob)->getId();
		$share = $this->insertRow('budget_shares', [
			'owner_user_id' => $this->bob, 'shared_with_user_id' => $this->userId, 'status' => 'accepted',
			'created_at' => $now, 'updated_at' => $now,
		]);
		$this->insertRow('budget_share_items', [
			'share_id' => $share, 'entity_type' => 'account', 'entity_id' => $this->joint, 'permission' => 'write',
			'created_at' => $now, 'updated_at' => $now,
		]);
		$investments = $this->service(InvestmentService::class);
		$this->portfolio = $investments->createPortfolio($this->userId, [
			'name' => 'Shares', 'currency' => 'GBP', 'accountId' => $this->joint, 'notes' => null, 'inNetWorth' => true,
		])->getId();
		$security = $investments->createSecurity($this->portfolio, $this->userId, [
			'name' => 'World ETF', 'isin' => null, 'ticker' => null, 'exchange' => null,
		])->getId();
		$this->buy = $investments->saveTransaction($this->portfolio, null, $this->userId, [
			'securityId' => $security, 'type' => 'buy', 'date' => '2026-01-10', 'quantity' => '10', 'price' => '50', 'cash' => 'create',
		])->getId();
	}

	/** @return array<string, mixed> */
	private function only(string $sql, array $params): array {
		$rows = $this->db()->executeQuery($sql, $params)->fetchAll();
		$this->assertCount(1, $rows);
		return $rows[0];
	}

	private function entry(): array {
		return $this->only('SELECT * FROM *PREFIX*budget_inv_txs WHERE user_id = ?', [$this->userId]);
	}

	private function cashRow(): array {
		return $this->only('SELECT t.* FROM *PREFIX*budget_transactions t JOIN *PREFIX*budget_accounts a ON a.id = t.account_id WHERE a.user_id = ?', [$this->bob]);
	}

	private function restore(string $userId): void {
		$migration = $this->service(MigrationService::class);
		$migration->importAll($userId, $migration->exportAll($userId)['content']);
	}

	private function assertLinked(): void {
		$entry = $this->entry();
		$row = $this->cashRow();
		$this->assertSame((int)$row['id'], (int)$entry['transaction_id']);
		$this->assertSame((int)$entry['id'], (int)$row['invest_tx_id']);
		$this->assertTrue((bool)$entry['cash_created']);
		$this->assertTrue((bool)$row['invest_move']);
	}

	public function testTheInvestorsRestoreKeepsTheSharedAccountAndTheCash(): void {
		$this->restore($this->userId);

		$this->assertNotSame($this->buy, (int)$this->entry()['id']);
		$this->assertLinked();
		$portfolio = $this->only('SELECT * FROM *PREFIX*budget_inv_ports WHERE user_id = ?', [$this->userId]);
		$this->assertSame($this->joint, (int)$portfolio['account_id']);
	}

	public function testTheAccountOwnersRestoreKeepsTheCash(): void {
		$before = (int)$this->cashRow()['id'];

		$this->restore($this->bob);

		$this->assertNotSame($before, (int)$this->cashRow()['id']);
		$this->assertLinked();
	}

	public function testTheInvestorsResetLetsTheRowGo(): void {
		$this->service(FactoryResetService::class)->executeFactoryReset($this->userId);

		$row = $this->cashRow();
		$this->assertNull($row['invest_tx_id']);
		$this->assertTrue((bool)$row['invest_move']);
	}

	public function testTheAccountOwnersResetLetsTheInvestmentGo(): void {
		$this->service(FactoryResetService::class)->executeFactoryReset($this->bob);

		$entry = $this->entry();
		$this->assertNull($entry['transaction_id']);
		$this->assertFalse((bool)$entry['cash_created']);
	}

	/** What a deleted portfolio leaves behind is still not the other side of a transfer. */
	public function testADeletedPortfoliosCashIsNotATransferMatch(): void {
		$own = $this->makeAccount(['name' => 'Own'])->getId();
		$credit = $this->makeTransaction($own, ['date' => '2026-01-11', 'amount' => '500.00', 'type' => 'credit']);
		$this->service(InvestmentService::class)->deletePortfolio($this->portfolio, $this->userId);
		$this->assertNull($this->cashRow()['invest_tx_id']);

		$matches = $this->service(TransactionService::class)->findPotentialMatches($credit, $this->userId, 3, false, [$own, $this->joint]);

		$this->assertSame([], $matches);
	}
}
