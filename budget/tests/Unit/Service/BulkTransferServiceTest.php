<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\Transaction;
use OCA\Budget\Service\BulkTransferService;
use OCA\Budget\Service\TransactionService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;
use PHPUnit\Framework\TestCase;

/**
 * Link as transfer for a selection of transactions (#510).
 */
class BulkTransferServiceTest extends TestCase {
	private const CURRENT = 1;
	private const BROKER = 2;
	private const EUROS = 3;

	private TransactionService $transactions;
	private BulkTransferService $service;
	/** @var array<int, Transaction> */
	private array $rows = [];
	/** @var Transaction[] the broker's own rows */
	private array $candidates = [];
	private bool $brokerClosed = false;

	protected function setUp(): void {
		$this->transactions = $this->createMock(TransactionService::class);
		$this->transactions->method('findForAccounts')->willReturnCallback(
			fn (int $id) => $this->rows[$id] ?? throw new DoesNotExistException('no')
		);
		$this->transactions->method('findAccountById')->willReturnCallback(function (int $id) {
			$account = new Account();
			$account->setId($id);
			$account->setCurrency($id === self::EUROS ? 'EUR' : 'GBP');
			$account->setClosed($id === self::BROKER && $this->brokerClosed);
			return $account;
		});
		// As the real search: unlinked rows only
		$this->transactions->method('findPotentialMatches')->willReturnCallback(
			fn () => array_values(array_filter($this->candidates, static fn (Transaction $c) => $c->getLinkedTransactionId() === null))
		);
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnCallback(static fn (string $text, array $p = []) => vsprintf($text, $p));
		$this->service = new BulkTransferService($this->transactions, $l);
	}

	private function row(int $id, string $date, array $set = []): Transaction {
		$row = new Transaction();
		$row->setId($id);
		$row->setAccountId($set['accountId'] ?? self::CURRENT);
		$row->setDate($date);
		$row->setAmount(50.0);
		$row->setType('debit');
		$row->setStatus($set['status'] ?? 'cleared');
		if (isset($set['linked'])) {
			$row->setLinkedTransactionId($set['linked']);
		}
		if (isset($set['pension'])) {
			$row->setPensionContribId($set['pension']);
		}
		if (isset($set['investment'])) {
			$row->setInvestTxId($set['investment']);
		}
		return $row;
	}

	private function run_(array $ids, bool $create = true): array {
		return $this->service->transferTo('user1', $ids, self::BROKER, $create, 3, [self::CURRENT, self::BROKER, self::EUROS]);
	}

	/** Two equal savings-plan payments each take their own side, the nearest date first, and the third gets one created. */
	public function testLinksTheNearestMatchAndCreatesTheRest(): void {
		$this->rows = [12 => $this->row(12, '2026-03-04'), 11 => $this->row(11, '2026-03-02'), 13 => $this->row(13, '2026-04-02')];
		$near = $this->row(21, '2026-03-03', ['accountId' => self::BROKER]);
		$far = $this->row(22, '2026-03-05', ['accountId' => self::BROKER]);
		$elsewhere = $this->row(23, '2026-03-02', ['accountId' => self::EUROS]);
		$this->candidates = [$elsewhere, $far, $near];
		$pairs = [];
		$this->transactions->method('linkTransactions')->willReturnCallback(function (int $id, int $target) use (&$pairs) {
			$pairs[] = [$id, $target];
			foreach ($this->candidates as $c) {
				if ($c->getId() === $target) {
					$c->setLinkedTransactionId($id);
				}
			}
			return [];
		});
		$this->transactions->expects($this->once())->method('convertToTransfer')->with(13, self::BROKER, 'user1');

		$result = $this->run_([12, 13, 11, 11]);

		$this->assertSame([[11, 21], [12, 22]], $pairs);
		$this->assertSame(['linked' => 2, 'created' => 1, 'skipped' => []], $result);
	}

	public function testMatchOnlyCreatesNothing(): void {
		$this->rows = [11 => $this->row(11, '2026-03-02')];
		$this->transactions->expects($this->never())->method('convertToTransfer');

		$result = $this->run_([11], false);

		$this->assertSame(0, $result['created']);
		$this->assertSame([['id' => 11, 'reason' => 'No match found']], $result['skipped']);
	}

	/** Rows that can't become a transfer are left alone, each with its reason, and the rest still go through. */
	public function testSkipsWhatCannotBeATransfer(): void {
		$this->rows = [
			1 => $this->row(1, '2026-01-01', ['accountId' => self::BROKER]),
			2 => $this->row(2, '2026-01-02', ['linked' => 99]),
			3 => $this->row(3, '2026-01-03', ['pension' => 7]),
			4 => $this->row(4, '2026-01-04', ['status' => 'scheduled']),
			5 => $this->row(5, '2026-01-05', ['accountId' => self::EUROS]),
			6 => $this->row(6, '2026-01-06'),
			7 => $this->row(7, '2026-01-07', ['investment' => 3]),
		];
		$this->transactions->expects($this->once())->method('convertToTransfer')->with(6);
		$this->transactions->expects($this->never())->method('linkTransactions');

		$result = $this->run_([1, 2, 3, 4, 5, 6, 7, 404]);

		$this->assertSame(1, $result['created']);
		$this->assertSame([404, 1, 2, 3, 4, 5, 7], array_column($result['skipped'], 'id'));
		$this->assertCount(7, array_unique(array_column($result['skipped'], 'reason')));
	}

	/** One row failing doesn't stop the ones after it. */
	public function testAFailureIsReportedAndTheRunCarriesOn(): void {
		$this->rows = [1 => $this->row(1, '2026-01-01'), 2 => $this->row(2, '2026-01-02')];
		$this->transactions->method('convertToTransfer')->willReturnCallback(
			fn (int $id) => $id === 1 ? throw new \Exception('SQLSTATE secret') : []
		);

		$result = $this->run_([1, 2]);

		$this->assertSame(1, $result['created']);
		$this->assertSame([['id' => 1, 'reason' => 'Could not be linked']], $result['skipped']);
	}

	public function testAClosedAccountGetsNoNewRows(): void {
		$this->brokerClosed = true;
		$this->rows = [11 => $this->row(11, '2026-03-02')];
		$this->transactions->expects($this->never())->method('convertToTransfer');

		$this->assertSame('No match found, and the account is closed', $this->run_([11])['skipped'][0]['reason']);
	}

	public function testAnAccountTheUserCannotWriteToIsRefused(): void {
		$this->transactions->expects($this->never())->method('findAccountById');
		$this->expectException(\InvalidArgumentException::class);

		$this->service->transferTo('user1', [1], self::BROKER, true, 3, [self::CURRENT]);
	}
}
