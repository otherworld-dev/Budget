<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Service\AccountService;
use OCA\Budget\Service\Investment\InvestmentCashService;
use OCA\Budget\Service\Investment\InvestmentService;
use OCA\Budget\Service\NetWorthService;
use OCA\Budget\Service\ReportService;
use OCA\Budget\Service\TransactionService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\Server;

/**
 * Investments (#500) against the real database: what the cash side does to
 * balances and reports, and that no link is left dangling.
 */
class InvestmentServiceTest extends IntegrationTestCase {
	private InvestmentService $service;
	private int $account;
	private int $portfolio;
	private int $security;

	protected function setUp(): void {
		parent::setUp();
		$this->service = Server::get(InvestmentService::class);
		$this->account = $this->makeAccount(['balance' => 5000, 'openingBalance' => 5000])->getId();
		$this->portfolio = $this->service->createPortfolio($this->userId, [
			'name' => 'Shares', 'currency' => 'GBP', 'accountId' => $this->account, 'notes' => null, 'inNetWorth' => true,
		])->getId();
		$this->security = $this->service->createSecurity($this->portfolio, $this->userId, [
			'name' => 'World ETF', 'isin' => 'ie00 b4l5 y983', 'ticker' => 'IWDA', 'exchange' => null,
		])->getId();
	}

	private function save(array $data, ?int $id = null): int {
		return $this->service->saveTransaction($this->portfolio, $id, $this->userId, $data + ['securityId' => $this->security])->getId();
	}

	private function buy(string $date, string $quantity, string $price, string $cash = 'none', array $more = []): int {
		return $this->save($more + ['type' => 'buy', 'date' => $date, 'quantity' => $quantity, 'price' => $price, 'cash' => $cash]);
	}

	/** @return array<string, mixed>|null */
	private function row(int $id): ?array {
		$row = $this->db()->executeQuery('SELECT * FROM *PREFIX*budget_transactions WHERE id = ?', [$id])->fetch();
		return $row ?: null;
	}

	private function entry(int $id): array {
		foreach ($this->service->get($this->portfolio, $this->userId)['transactions'] as $entry) {
			if ($entry['id'] === $id) {
				return $entry;
			}
		}
		$this->fail("no entry {$id}");
	}

	private function balance(): string {
		return number_format((float)$this->db()->executeQuery('SELECT balance FROM *PREFIX*budget_accounts WHERE id = ?', [$this->account])->fetchOne(), 2, '.', '');
	}

	private function totals(): array {
		$totals = Server::get(ReportService::class)->generateSummary($this->userId, '2026-01-01', '2026-12-31')['totals'];
		return [round((float)$totals['totalIncome'], 2), round((float)$totals['totalExpenses'], 2)];
	}

	public function testTheExampleOfTheRequest(): void {
		$this->buy('2026-01-10', '10', '100');
		$this->buy('2026-02-10', '10', '120');
		$this->save(['type' => 'sell', 'date' => '2026-03-10', 'quantity' => '12', 'price' => '130']);
		$this->service->savePrice($this->security, $this->userId, '2026-04-01', '140');

		$portfolio = $this->service->get($this->portfolio, $this->userId);
		$this->assertSame('320.00', $portfolio['realisedGain']);
		$this->assertSame('1120.00', $portfolio['value']);
		$this->assertSame('160.00', $portfolio['unrealisedGain']);
		$this->assertSame('480.00', $portfolio['totalReturn']);
		$this->assertSame('IE00B4L5Y983', $portfolio['holdings'][0]['isin']);
		$this->assertSame(['2026-01-10', '1000.00'], [$portfolio['history'][0]['date'], $portfolio['history'][0]['value']]);
	}

	public function testBookedCashMovesTheBalanceButIsNotSpendingOrIncome(): void {
		$buy = $this->buy('2026-01-10', '10', '100', 'create', ['fees' => '9.90']);
		$this->assertSame('3990.10', $this->balance());
		$this->save(['type' => 'sell', 'date' => '2026-02-10', 'quantity' => '5', 'price' => '130', 'cash' => 'create']);
		$this->assertSame('4640.10', $this->balance());
		$this->assertSame([0.0, 0.0], $this->totals());

		// A dividend is income and a fee is spending
		$this->save(['type' => 'dividend', 'date' => '2026-03-10', 'amount' => '20', 'tax' => '5', 'cash' => 'create']);
		$this->save(['type' => 'fee', 'date' => '2026-03-11', 'amount' => '3', 'securityId' => null, 'cash' => 'create']);
		$this->assertSame([15.0, 3.0], $this->totals());
		$this->assertSame('4652.10', $this->balance());

		$row = $this->row($this->entry($buy)['transactionId']);
		$this->assertSame('debit', $row['type']);
		$this->assertSame($buy, (int)$row['invest_tx_id']);
	}

	/** Bonus shares cost nothing: corrected to a price of 0, the booked row goes. */
	public function testTheBookedRowGoesWhenTheEntryNoLongerMovesMoney(): void {
		$buy = $this->buy('2026-01-10', '10', '100', 'create');
		$rowId = $this->entry($buy)['transactionId'];

		$this->save(['date' => '2026-01-10', 'quantity' => '10', 'price' => '0', 'cash' => 'keep'], $buy);

		$this->assertNull($this->row($rowId));
		$this->assertNull($this->entry($buy)['transactionId']);
		$this->assertSame('5000.00', $this->balance());
	}

	public function testTheBookedRowFollowsEditsAndGoesWithTheTransaction(): void {
		$buy = $this->buy('2026-01-10', '10', '100', 'create');
		$rowId = $this->entry($buy)['transactionId'];

		$this->save(['date' => '2026-01-12', 'quantity' => '8', 'price' => '100', 'cash' => 'keep'], $buy);
		$row = $this->row($rowId);
		$this->assertEqualsWithDelta(800.0, (float)$row['amount'], 0.001);
		$this->assertSame('2026-01-12', substr($row['date'], 0, 10));
		$this->assertSame('4200.00', $this->balance());

		$this->service->deleteTransaction($buy, $this->userId);
		$this->assertNull($this->row($rowId));
		$this->assertSame('5000.00', $this->balance());
	}

	public function testDeletingTheCashRowLeavesNoLink(): void {
		$buy = $this->buy('2026-01-10', '10', '100', 'create');
		Server::get(TransactionService::class)->delete($this->entry($buy)['transactionId'], $this->userId);

		$entry = $this->entry($buy);
		$this->assertNull($entry['transactionId']);
		$this->assertFalse($entry['cashCreated']);
		$this->assertSame('1000.00', $this->service->get($this->portfolio, $this->userId)['value']);
	}

	public function testAnExistingRowCanBeLinkedAndLetGo(): void {
		$rowId = $this->makeTransaction($this->account, ['amount' => '1002.00', 'date' => '2026-01-13', 'type' => 'debit', 'description' => 'BROKER 123']);
		$typed = ['type' => 'buy', 'date' => '2026-01-10', 'quantity' => '10', 'price' => '100'];
		$offered = $this->service->offerCashRows($this->portfolio, $this->userId, $typed);
		$this->assertSame([$rowId], array_column($offered, 'id'));

		$this->assertSame(1002.0, $this->totals()[1]);
		$buy = $this->save($typed + ['cash' => 'link', 'cashTransactionId' => $rowId]);
		$this->assertSame(0.0, $this->totals()[1]);
		// Taken now, so not offered or linkable a second time
		$this->assertSame([], $this->service->offerCashRows($this->portfolio, $this->userId, $typed));
		try {
			$this->save($typed + ['cash' => 'link', 'cashTransactionId' => $rowId]);
			$this->fail('linked twice');
		} catch (\InvalidArgumentException $e) {
			$this->assertStringContainsString('already belongs', $e->getMessage());
		}
		$this->assertCount(1, $this->service->get($this->portfolio, $this->userId)['transactions'], 'a refused save leaves nothing behind');

		$this->service->deleteTransaction($buy, $this->userId);
		$row = $this->row($rowId);
		$this->assertNotNull($row, 'the bank\'s own row stays');
		$this->assertNull($row['invest_tx_id']);
		$this->assertSame(1002.0, $this->totals()[1]);
	}

	public function testBookingUsesTheRowAnImportAlreadyBroughtIn(): void {
		$rowId = $this->makeTransaction($this->account, ['amount' => '1000.00', 'date' => '2026-01-12', 'type' => 'debit', 'description' => 'BUY WORLD ETF', 'import_id' => 'x1']);
		$entry = $this->entry($this->buy('2026-01-10', '10', '100', 'create'));
		$this->assertSame($rowId, $entry['transactionId']);
		$this->assertFalse($entry['cashCreated']);
	}

	public function testALaterImportTakesTheBookedRowsPlace(): void {
		$buy = $this->buy('2026-01-10', '10', '100', 'create');
		$booked = $this->entry($buy)['transactionId'];
		$imported = $this->makeTransaction($this->account, ['amount' => '1000.00', 'date' => '2026-01-12', 'type' => 'debit', 'description' => 'BUY WORLD ETF', 'import_id' => 'x1']);

		$replaced = Server::get(InvestmentCashService::class)->adoptImportedDuplicates([Server::get(TransactionMapper::class)->findById($imported)]);
		$this->assertSame(1, $replaced);
		$this->assertNull($this->row($booked));
		$entry = $this->entry($buy);
		$this->assertSame($imported, $entry['transactionId']);
		$this->assertFalse($entry['cashCreated']);
		$this->assertSame(0.0, $this->totals()[1]);
	}

	public function testAnInvestmentsCashIsNoTransferOrBill(): void {
		$other = $this->makeAccount(['name' => 'Broker cash'])->getId();
		$row = $this->entry($this->buy('2026-01-10', '10', '100', 'create'))['transactionId'];
		$credit = $this->makeTransaction($other, ['amount' => '1000.00', 'date' => '2026-01-10', 'type' => 'credit']);
		$transactions = Server::get(TransactionService::class);
		foreach ([
			fn () => $transactions->linkTransactions($credit, $row, $this->userId),
			fn () => $transactions->convertToTransfer($row, $other, $this->userId),
		] as $attempt) {
			try {
				$attempt();
				$this->fail('claimed twice');
			} catch (\InvalidArgumentException $e) {
				$this->assertStringContainsString('belongs to an investment', $e->getMessage());
			}
		}
		$this->assertSame([], $transactions->findPotentialMatches($credit, $this->userId));
	}

	public function testNothingMayLeaveASaleShort(): void {
		$buy = $this->buy('2026-01-10', '10', '100');
		$sell = $this->save(['type' => 'sell', 'date' => '2026-02-10', 'quantity' => '8', 'price' => '130']);

		$refused = [
			'sell more' => fn () => $this->save(['type' => 'sell', 'date' => '2026-03-10', 'quantity' => '2.5', 'price' => '130']),
			'sell before the purchase' => fn () => $this->save(['date' => '2026-01-09', 'quantity' => '8', 'price' => '130'], $sell),
			'shrink the purchase' => fn () => $this->save(['date' => '2026-01-10', 'quantity' => '7', 'price' => '100'], $buy),
			'delete the purchase' => fn () => $this->service->deleteTransaction($buy, $this->userId),
			'a split that halves them' => fn () => $this->save(['type' => 'split', 'date' => '2026-02-01', 'ratioNew' => '1', 'ratioOld' => '2']),
		];
		foreach ($refused as $what => $attempt) {
			try {
				$attempt();
				$this->fail($what . ' was accepted');
			} catch (\InvalidArgumentException $e) {
				$this->assertStringContainsString('World ETF', $e->getMessage(), $what);
			}
		}
		$this->assertSame('2.00000000', $this->service->get($this->portfolio, $this->userId)['holdings'][0]['quantity']);
	}

	public function testNetWorthCountsThePortfolioOnceAndOnlyWhenAsked(): void {
		$netWorth = fn () => round((float)Server::get(NetWorthService::class)->calculateNetWorth($this->userId)['netWorth'], 2);
		$before = $netWorth();
		$this->buy('2026-01-10', '10', '100', 'create');
		$this->assertSame($before, $netWorth(), 'money moved into shares, unpriced at cost');
		$this->service->savePrice($this->security, $this->userId, '2026-02-01', '150');
		$this->assertSame(round($before + 500, 2), $netWorth());

		$this->service->updatePortfolio($this->portfolio, $this->userId, ['inNetWorth' => false]);
		$this->assertSame(round($before - 1000, 2), $netWorth());
	}

	public function testNobodyElseReachesAPortfolio(): void {
		$entry = $this->buy('2026-01-10', '10', '100');
		$stranger = $this->newUserId();
		foreach ([
			fn () => $this->service->get($this->portfolio, $stranger),
			fn () => $this->service->deletePortfolio($this->portfolio, $stranger),
			fn () => $this->service->savePrice($this->security, $stranger, '2026-01-10', '1'),
			fn () => $this->service->deleteTransaction($entry, $stranger),
			fn () => $this->service->saveTransaction($this->portfolio, $entry, $stranger, ['date' => '2026-01-10', 'quantity' => '1', 'price' => '1', 'securityId' => $this->security]),
		] as $attempt) {
			try {
				$attempt();
				$this->fail('reached by a stranger');
			} catch (DoesNotExistException $e) {
				$this->addToAssertionCount(1);
			}
		}
		// Nor can their account be the cash account
		$this->expectException(\InvalidArgumentException::class);
		$this->service->createPortfolio($stranger, ['name' => 'Mine', 'currency' => 'GBP', 'accountId' => $this->account]);
	}

	public function testDeletingThePortfolioKeepsTheCashOutOfSpending(): void {
		$rowId = $this->entry($this->buy('2026-01-10', '10', '100', 'create'))['transactionId'];
		$this->service->deletePortfolio($this->portfolio, $this->userId);

		$this->assertSame([], $this->service->findAll($this->userId));
		$row = $this->row($rowId);
		$this->assertNull($row['invest_tx_id']);
		$this->assertSame([0.0, 0.0], $this->totals());
	}

	public function testDeletingTheAccountUnlinksThePortfolio(): void {
		Server::get(AccountService::class)->delete($this->account, $this->userId);
		$this->assertNull($this->service->get($this->portfolio, $this->userId)['accountId']);
	}
}
