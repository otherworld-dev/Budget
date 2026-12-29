<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\Contact;
use OCA\Budget\Db\ContactMapper;
use OCA\Budget\Db\ExpenseShare;
use OCA\Budget\Db\ExpenseShareMapper;
use OCA\Budget\Db\Settlement;
use OCA\Budget\Db\SettlementMapper;
use OCA\Budget\Db\SharedExpenseMapper;
use OCA\Budget\Db\Transaction;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Service\SharedExpenseService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IDBConnection;
use OCP\IUser;
use OCP\IUserManager;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class SharedExpenseServiceTest extends TestCase {
	private SharedExpenseService $service;
	private ContactMapper $contactMapper;
	private ExpenseShareMapper $expenseShareMapper;
	private SettlementMapper $settlementMapper;
	private TransactionMapper $transactionMapper;
	private IUserManager $userManager;
	private IDBConnection $db;
	private SharedExpenseMapper $sharedExpenseMapper;

	/** Shares findByTransaction() returns; seed it per test (a re-stub can't beat setUp's) */
	private array $existingShares = [];

	protected function setUp(): void {
		$this->contactMapper = $this->createMock(ContactMapper::class);
		$this->expenseShareMapper = $this->createMock(ExpenseShareMapper::class);
		$this->settlementMapper = $this->createMock(SettlementMapper::class);
		$this->transactionMapper = $this->createMock(TransactionMapper::class);
		$accountMapper = $this->createMock(AccountMapper::class);
		$this->userManager = $this->createMock(IUserManager::class);
		$this->db = $this->createMock(IDBConnection::class);
		$this->sharedExpenseMapper = $this->createMock(SharedExpenseMapper::class);

		// Default: accountMapper->find returns an account with USD currency
		$account = new \OCA\Budget\Db\Account();
		$account->setId(1);
		$account->setCurrency('USD');
		$accountMapper->method('find')->willReturn($account);
		$accountMapper->method('findById')->willReturn($account);

		$this->expenseShareMapper->method('findByTransaction')
			->willReturnCallback(fn () => $this->existingShares);

		$this->service = new SharedExpenseService(
			$this->contactMapper,
			$this->expenseShareMapper,
			$this->settlementMapper,
			$this->transactionMapper,
			$accountMapper,
			$this->userManager,
			$this->db,
			$this->sharedExpenseMapper
		);
	}

	public function testGetExpensesSharedWithMeEnrichesOwnerAndTransaction(): void {
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')
			->with('bob')
			->willReturn([
				[
					'id' => 7,
					'owner_user_id' => 'alice',
					'transaction_id' => 10,
					'amount' => 25.0,
					'is_settled' => false,
					'notes' => null,
					'currency' => 'USD',
					'created_at' => '2026-06-01 00:00:00',
					'contact_name' => 'Bob',
					'transaction_description' => 'Dinner',
					'transaction_date' => '2026-05-30',
					'transaction_amount' => 50.0,
					'transaction_type' => 'debit',
				],
			]);

		$aliceUser = $this->createMock(IUser::class);
		$aliceUser->method('getDisplayName')->willReturn('Alice Smith');
		$this->userManager->method('get')->with('alice')->willReturn($aliceUser);

		$result = $this->service->getExpensesSharedWithMe('bob');

		$this->assertCount(1, $result);
		$this->assertSame('alice', $result[0]['ownerUserId']);
		$this->assertSame('Alice Smith', $result[0]['ownerName']);
		$this->assertSame('Dinner', $result[0]['transactionDescription']);
		$this->assertEqualsWithDelta(25.0, $result[0]['amount'], 0.001);
		$this->assertFalse($result[0]['isSettled']);
	}

	public function testGetExpensesSharedWithMeFallsBackToUidWhenUserMissing(): void {
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')->willReturn([
			['id' => 1, 'owner_user_id' => 'ghost', 'transaction_id' => 0, 'amount' => 5.0,
				'is_settled' => true, 'notes' => null, 'currency' => null, 'created_at' => '2026-06-01',
				'contact_name' => null, 'transaction_description' => null, 'transaction_date' => null,
				'transaction_amount' => null, 'transaction_type' => null],
		]);
		$this->userManager->method('get')->willReturn(null);

		$result = $this->service->getExpensesSharedWithMe('bob');

		$this->assertSame('ghost', $result[0]['ownerName']);
		$this->assertTrue($result[0]['isSettled']);
	}

	/** Shared with me: a split whose transaction its sharer can no longer see keeps a label, never an empty line */
	public function testGetExpensesSharedWithMeLabelsASplitWithoutItsTransaction(): void {
		$row = ['id' => 1, 'owner_user_id' => 'alice', 'transaction_id' => 5, 'amount' => 5.0,
			'is_settled' => false, 'notes' => null, 'currency' => 'GBP', 'created_at' => '2026-06-01',
			'contact_name' => 'Bob', 'transaction_description' => null, 'transaction_date' => null,
			'transaction_amount' => null, 'transaction_type' => null];
		$noted = ['id' => 2, 'notes' => 'Taxi home'] + $row;
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')->willReturn([$row, $noted]);
		$this->userManager->method('get')->willReturn(null);

		$result = $this->service->getExpensesSharedWithMe('bob');

		$this->assertSame('Shared expense', $result[0]['transactionDescription']);
		$this->assertSame('Taxi home', $result[1]['transactionDescription']);
		$this->assertNull($result[0]['transactionDate']);
		$this->assertEqualsWithDelta(5.0, $result[0]['amount'], 0.001);
	}

	private function makeContact(int $id = 1, string $name = 'Alice', ?string $nextcloudUserId = null): Contact {
		$contact = new Contact();
		$contact->setId($id);
		$contact->setUserId('user1');
		$contact->setName($name);
		$contact->setNextcloudUserId($nextcloudUserId);
		return $contact;
	}

	private function makeShare(int $id, float $amount, bool $settled = false, int $contactId = 1, int $txId = 10): ExpenseShare {
		$share = new ExpenseShare();
		$share->setId($id);
		$share->setUserId('user1');
		$share->setTransactionId($txId);
		$share->setContactId($contactId);
		$share->setAmount($amount);
		$share->setIsSettled($settled);
		return $share;
	}

	private function makeTransaction(int $id, float $amount): Transaction {
		$tx = new Transaction();
		$tx->setId($id);
		$tx->setAmount($amount);
		$tx->setAccountId(1);
		$tx->setDate('2026-03-01');
		$tx->setDescription('Test transaction');
		$tx->setType($amount < 0 ? 'debit' : 'credit');
		return $tx;
	}

	// ===== Contact CRUD =====

	public function testCreateContact(): void {
		$this->contactMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (Contact $c) {
				$this->assertEquals('user1', $c->getUserId());
				$this->assertEquals('Bob', $c->getName());
				$this->assertEquals('bob@test.com', $c->getEmail());
				$c->setId(1);
				return $c;
			});

		$result = $this->service->createContact('user1', 'Bob', 'bob@test.com');
		$this->assertEquals('Bob', $result->getName());
	}

	public function testUpdateContact(): void {
		$contact = $this->makeContact();
		$this->contactMapper->method('find')->willReturn($contact);
		$this->contactMapper->expects($this->once())->method('update')
			->willReturnCallback(function (Contact $c) {
				$this->assertEquals('Updated', $c->getName());
				return $c;
			});

		$this->service->updateContact(1, 'user1', 'Updated');
	}

	public function testDeleteContactRemovesItsSplitsAndSettlements(): void {
		$contact = $this->makeContact();
		$this->contactMapper->method('find')->willReturn($contact);

		// Left behind, they kept a Shared badge on the transaction that
		// nothing could clear, and dropped out of every balance
		$this->expenseShareMapper->expects($this->once())->method('deleteByContact')->with(1, 'user1');
		$this->settlementMapper->expects($this->once())->method('deleteByContact')->with(1, 'user1');
		$this->contactMapper->expects($this->once())->method('delete')
			->with($contact)->willReturn($contact);
		$this->db->expects($this->once())->method('beginTransaction');
		$this->db->expects($this->once())->method('commit');

		$this->service->deleteContact(1, 'user1');
	}

	public function testDeleteContactRollsBackWhenACleanupFails(): void {
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->settlementMapper->method('deleteByContact')->willThrowException(new \RuntimeException('db down'));
		$this->contactMapper->expects($this->never())->method('delete');
		$this->db->expects($this->once())->method('rollBack');

		$this->expectException(\RuntimeException::class);
		$this->service->deleteContact(1, 'user1');
	}

	// ===== shareExpense =====

	public function testShareExpenseCreatesShare(): void {
		$tx = $this->makeTransaction(10, -100.0);
		$contact = $this->makeContact();
		$this->transactionMapper->method('find')->willReturn($tx);
		$this->contactMapper->method('find')->willReturn($contact);

		$this->expenseShareMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (ExpenseShare $s) {
				$this->assertEquals(10, $s->getTransactionId());
				$this->assertEquals(1, $s->getContactId());
				$this->assertEquals(50.0, $s->getAmount());
				$this->assertFalse($s->getIsSettled());
				$s->setId(1);
				return $s;
			});

		$this->service->shareExpense('user1', 10, 1, 50.0);
	}

	/**
	 * A transaction in an account shared with the user is someone else's
	 * row, so the user-scoped lookups found neither it nor its account and
	 * the split was stored with no currency, which every balance then
	 * showed as US dollars.
	 */
	public function testShareExpenseOnASharedAccountKeepsItsCurrency(): void {
		$this->transactionMapper->method('find')->willThrowException(new DoesNotExistException('not yours'));
		$this->transactionMapper->method('findForAccounts')->with(10, [1, 7])->willReturn($this->makeTransaction(10, -100.0));
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('insert')->willReturnArgument(0);

		$share = $this->service->shareExpense('user1', 10, 1, 50.0, null, [1, 7]);

		$this->assertSame('USD', $share->getCurrency());
	}

	public function testSplitFiftyFiftyOnASharedAccountKeepsItsCurrency(): void {
		$this->transactionMapper->method('find')->willThrowException(new DoesNotExistException('not yours'));
		$this->transactionMapper->method('findForAccounts')->willReturn($this->makeTransaction(10, -100.0));
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('insert')->willReturnArgument(0);

		$share = $this->service->splitFiftyFifty('user1', 10, 1, null, [1, 7]);

		$this->assertSame('USD', $share->getCurrency());
		$this->assertEquals(50.0, $share->getAmount());
	}

	// ===== splitFiftyFifty =====

	public function testSplitFiftyFiftyExpensePositiveShare(): void {
		$tx = $this->makeTransaction(10, -100.0);
		$contact = $this->makeContact();
		$this->transactionMapper->method('find')->willReturn($tx);
		$this->contactMapper->method('find')->willReturn($contact);

		$this->expenseShareMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (ExpenseShare $s) {
				// Expense: they owe you half = positive 50
				$this->assertEquals(50.0, $s->getAmount());
				$s->setId(1);
				return $s;
			});

		$this->service->splitFiftyFifty('user1', 10, 1);
	}

	public function testSplitFiftyFiftyIncomeNegativeShare(): void {
		$tx = $this->makeTransaction(10, 200.0);
		$contact = $this->makeContact();
		$this->transactionMapper->method('find')->willReturn($tx);
		$this->contactMapper->method('find')->willReturn($contact);

		$this->expenseShareMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (ExpenseShare $s) {
				// Income: you owe them half = negative -100
				$this->assertEquals(-100.0, $s->getAmount());
				$s->setId(1);
				return $s;
			});

		$this->service->splitFiftyFifty('user1', 10, 1);
	}

	// ===== setTransactionShares (#391) =====

	/** Stub the transaction and let every contact id resolve as the user's own */
	private function givenTransaction(float $amount): void {
		$this->transactionMapper->method('find')->willReturn($this->makeTransaction(10, $amount));
		$this->contactMapper->method('find')
			->willReturnCallback(fn (int $id) => $this->makeContact($id));
	}

	public function testSetTransactionSharesAddsOneSplitPerPerson(): void {
		$this->givenTransaction(-90.0);

		$inserted = [];
		$this->expenseShareMapper->expects($this->exactly(2))->method('insert')
			->willReturnCallback(function (ExpenseShare $s) use (&$inserted) {
				$inserted[$s->getContactId()] = $s;
				return $s;
			});
		$this->db->expects($this->once())->method('beginTransaction');
		$this->db->expects($this->once())->method('commit');

		$result = $this->service->setTransactionShares('user1', 10, [
			['contactId' => 1, 'amount' => 30],
			['contactId' => 2, 'amount' => '30.00'],
		], 'Tiles');

		$this->assertCount(2, $result);
		$this->assertSame(30.0, $inserted[1]->getAmount());
		$this->assertSame(30.0, $inserted[2]->getAmount());
		$this->assertSame(10, $inserted[2]->getTransactionId());
		$this->assertSame('USD', $inserted[2]->getCurrency());
		$this->assertSame('Tiles', $inserted[2]->getNotes());
		$this->assertFalse($inserted[2]->getIsSettled());
	}

	public function testSetTransactionSharesUpdatesChangedSplitsAndRemovesDroppedOnes(): void {
		$this->givenTransaction(-90.0);
		$kept = $this->makeShare(1, 20.0, false, 1);
		$dropped = $this->makeShare(2, 20.0, false, 2);
		$this->existingShares = [$kept, $dropped];

		$this->expenseShareMapper->expects($this->once())->method('update')
			->willReturnCallback(function (ExpenseShare $s) {
				$this->assertSame(1, $s->getId());
				$this->assertSame(45.0, $s->getAmount());
				return $s;
			});
		$this->expenseShareMapper->expects($this->once())->method('delete')->with($dropped);
		$this->expenseShareMapper->expects($this->never())->method('insert');

		$result = $this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => 45]]);

		$this->assertSame([$kept], $result);
	}

	public function testSetTransactionSharesLeavesSettledSplitsAlone(): void {
		$this->givenTransaction(-90.0);
		$settled = $this->makeShare(3, 30.0, true, 3);
		$this->existingShares = [$settled];

		$this->expenseShareMapper->expects($this->never())->method('delete');
		$this->expenseShareMapper->expects($this->never())->method('update');
		$this->expenseShareMapper->expects($this->once())->method('insert')->willReturnArgument(0);

		$result = $this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => 30]]);

		$this->assertContains($settled, $result);
		$this->assertCount(2, $result);
	}

	public function testSetTransactionSharesWithNoSplitsRemovesEveryOpenOne(): void {
		$this->givenTransaction(-90.0);
		$open = $this->makeShare(1, 45.0, false, 1);
		$this->existingShares = [$open];

		$this->expenseShareMapper->expects($this->once())->method('delete')->with($open);

		$this->assertSame([], $this->service->setTransactionShares('user1', 10, []));
	}

	public function testSetTransactionSharesRefusesChangingASettledSplit(): void {
		$this->givenTransaction(-90.0);
		$this->existingShares = [$this->makeShare(3, 30.0, true, 3)];
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_SETTLED);
		$this->service->setTransactionShares('user1', 10, [['contactId' => 3, 'amount' => 20]]);
	}

	public function testSetTransactionSharesRefusesMoreThanTheTransaction(): void {
		$this->givenTransaction(-90.0);
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_OVER_TOTAL);
		$this->service->setTransactionShares('user1', 10, [
			['contactId' => 1, 'amount' => 45.01],
			['contactId' => 2, 'amount' => 45],
		]);
	}

	public function testSetTransactionSharesAllowsSplittingTheWholeTransaction(): void {
		$this->givenTransaction(-90.0);
		$this->expenseShareMapper->method('insert')->willReturnArgument(0);

		$result = $this->service->setTransactionShares('user1', 10, [
			['contactId' => 1, 'amount' => 45],
			['contactId' => 2, 'amount' => 45],
		]);

		$this->assertCount(2, $result);
	}

	public function testSetTransactionSharesCountsSettledSplitsTowardsTheTotal(): void {
		$this->givenTransaction(-90.0);
		$this->existingShares = [$this->makeShare(3, 60.0, true, 3)];
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_OVER_TOTAL);
		$this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => 40]]);
	}

	public function testSetTransactionSharesMeasuresMoneyInTheSameWay(): void {
		// Money in: splits are negative (you owe them), capped by the same total
		$this->givenTransaction(200.0);
		$this->expenseShareMapper->method('insert')->willReturnArgument(0);

		$result = $this->service->setTransactionShares('user1', 10, [
			['contactId' => 1, 'amount' => -100],
			['contactId' => 2, 'amount' => -100],
		]);

		$this->assertSame(-100.0, $result[0]->getAmount());
	}

	public function testSetTransactionSharesRefusesTheSamePersonTwice(): void {
		$this->givenTransaction(-90.0);
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_DUPLICATE);
		$this->service->setTransactionShares('user1', 10, [
			['contactId' => 1, 'amount' => 10],
			['contactId' => 1, 'amount' => 20],
		]);
	}

	#[DataProvider('unusableAmounts')]
	public function testSetTransactionSharesRefusesAnUnusableAmount(mixed $amount): void {
		$this->givenTransaction(-90.0);
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_AMOUNT);
		$this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => $amount]]);
	}

	public static function unusableAmounts(): array {
		return [
			'zero' => [0],
			'rounds to zero' => ['0.004'],
			'missing' => [null],
			'not a number' => ['abc'],
		];
	}

	public function testSetTransactionSharesRefusesASplitThatIsNotAnObject(): void {
		$this->givenTransaction(-90.0);
		$this->expectNoWrites();

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_AMOUNT);
		$this->service->setTransactionShares('user1', 10, [45]);
	}

	public function testSetTransactionSharesRefusesSomeoneElsesContact(): void {
		$this->transactionMapper->method('find')->willReturn($this->makeTransaction(10, -90.0));
		$this->contactMapper->method('find')->willThrowException(new DoesNotExistException('nope'));
		$this->expectNoWrites();

		$this->expectException(DoesNotExistException::class);
		$this->service->setTransactionShares('user1', 10, [['contactId' => 99, 'amount' => 10]]);
	}

	public function testSetTransactionSharesReachesATransactionInASharedAccount(): void {
		$this->transactionMapper->method('find')->willThrowException(new DoesNotExistException('not yours'));
		$this->transactionMapper->expects($this->once())->method('findForAccounts')
			->with(10, [1, 7])->willReturn($this->makeTransaction(10, -90.0));
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('insert')->willReturnArgument(0);

		$result = $this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => 45]], null, [1, 7]);

		$this->assertSame('USD', $result[0]->getCurrency());
	}

	public function testSetTransactionSharesRollsBackWhenAWriteFails(): void {
		$this->givenTransaction(-90.0);
		$this->expenseShareMapper->method('insert')->willThrowException(new \RuntimeException('db down'));
		$this->db->expects($this->once())->method('beginTransaction');
		$this->db->expects($this->once())->method('rollBack');
		$this->db->expects($this->never())->method('commit');

		$this->expectException(\RuntimeException::class);
		$this->service->setTransactionShares('user1', 10, [['contactId' => 1, 'amount' => 45]]);
	}

	private function expectNoWrites(): void {
		$this->expenseShareMapper->expects($this->never())->method('insert');
		$this->expenseShareMapper->expects($this->never())->method('update');
		$this->expenseShareMapper->expects($this->never())->method('delete');
		$this->db->expects($this->never())->method('beginTransaction');
	}

	// ===== settlement =====

	public function testRecordSettlement(): void {
		$contact = $this->makeContact();
		$this->contactMapper->method('find')->willReturn($contact);

		$this->settlementMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (Settlement $s) {
				$this->assertEquals(1, $s->getContactId());
				$this->assertEquals(150.0, $s->getAmount());
				$this->assertEquals('2026-03-08', $s->getDate());
				$s->setId(1);
				return $s;
			});

		$this->service->recordSettlement('user1', 1, 150.0, '2026-03-08');
	}

	public function testSettleWithContactMarksAllAndRecords(): void {
		$share1 = $this->makeShare(1, 50.0, false);
		$share2 = $this->makeShare(2, 30.0, false);

		$this->expenseShareMapper->method('findUnsettledByContact')
			->willReturn([$share1, $share2]);

		// Each share gets settled
		$this->expenseShareMapper->expects($this->exactly(2))->method('update')
			->willReturnCallback(function (ExpenseShare $s) {
				$this->assertTrue($s->getIsSettled());
				return $s;
			});

		$contact = $this->makeContact();
		$this->contactMapper->method('find')->willReturn($contact);

		// Settlement recorded with total = 50 + 30 = 80
		$this->settlementMapper->expects($this->once())->method('insert')
			->willReturnCallback(function (Settlement $s) {
				$this->assertEquals(80.0, $s->getAmount());
				$s->setId(1);
				return $s;
			});

		$this->service->settleWithContact('user1', 1, '2026-03-08');
	}

	/**
	 * Settling a selection that spans two people recorded the whole sum
	 * against the first one: one was shown as paid what both owed, the other
	 * as having paid nothing.
	 */
	public function testSettleSelectedRecordsWhatEachPersonPaid(): void {
		$doraGbp = $this->makeShare(6, 30.0, false, 5);
		$doraGbp->setCurrency('GBP');
		$walt = $this->makeShare(7, 40.0, false, 4);
		$walt->setCurrency('GBP');
		$doraUsd = $this->makeShare(8, 50.0, false, 5);
		$doraUsd->setCurrency('USD');
		$shares = [6 => $doraGbp, 7 => $walt, 8 => $doraUsd];
		$this->expenseShareMapper->method('find')->willReturnCallback(fn (int $id) => $shares[$id]);
		$this->expenseShareMapper->method('update')->willReturnArgument(0);
		$this->contactMapper->method('find')->willReturnCallback(fn (int $id) => $this->makeContact($id));
		$recorded = [];
		$this->settlementMapper->method('insert')->willReturnCallback(function (Settlement $s) use (&$recorded) {
			$recorded[] = [$s->getContactId(), $s->getCurrency(), $s->getAmount()];
			$s->setId($s->getContactId() * 100 + ($s->getCurrency() === 'USD' ? 1 : 0));
			return $s;
		});

		$this->service->settleSelectedShares('user1', [6, 7, 8], '2026-10-04');

		$this->assertEqualsCanonicalizing([[5, 'GBP', 30.0], [5, 'USD', 50.0], [4, 'GBP', 40.0]], $recorded);
		$this->assertTrue($doraGbp->getIsSettled() && $walt->getIsSettled() && $doraUsd->getIsSettled());
		$this->assertSame([500, 400, 501], [$doraGbp->getSettlementId(), $walt->getSettlementId(), $doraUsd->getSettlementId()], 'each knows its settlement');
	}

	public function testSettleSelectedChangesNothingWhenOneIsNotTheUsers(): void {
		$mine = $this->makeShare(6, 30.0, false, 5);
		$this->expenseShareMapper->method('find')->willReturnCallback(function (int $id) use ($mine) {
			if ($id !== 6) {
				throw new DoesNotExistException('not yours');
			}
			return $mine;
		});
		$this->expenseShareMapper->expects($this->never())->method('update');
		$this->settlementMapper->expects($this->never())->method('insert');

		try {
			$this->service->settleSelectedShares('user1', [6, 99], '2026-10-04');
			$this->fail('expected a refusal');
		} catch (DoesNotExistException $e) {
			$this->assertFalse($mine->getIsSettled());
		}
	}

	/** Someone else's contact id was answered "settled" with nothing done; it is not the user's */
	public function testSettlingWithSomeoneElsesContactIsRefused(): void {
		$this->contactMapper->method('find')->willThrowException(new DoesNotExistException('not yours'));
		$this->expenseShareMapper->expects($this->never())->method('update');
		$this->settlementMapper->expects($this->never())->method('insert');

		$this->expectException(DoesNotExistException::class);
		$this->service->settleWithContact('user1', 9, '2026-10-04');
	}

	// ===== getBalanceSummary =====

	public function testGetBalanceSummaryCalculatesDirections(): void {
		$alice = $this->makeContact(1, 'Alice');
		$bob = $this->makeContact(2, 'Bob');

		$this->contactMapper->method('findAll')->willReturn([$alice, $bob]);
		$this->expenseShareMapper->method('getBalancesByContact')
			->willReturn([1 => ['USD' => 50.0], 2 => ['USD' => -30.0]]);

		$result = $this->service->getBalanceSummary('user1');

		$this->assertEquals(50.0, $result['totalOwed']);
		$this->assertEquals(30.0, $result['totalOwing']);
		$this->assertEquals(20.0, $result['netBalance']);
		$this->assertEquals('owed', $result['contacts'][0]['direction']);
		$this->assertEquals('owing', $result['contacts'][1]['direction']);
	}

	public function testGetBalanceSummarySettledDirection(): void {
		$alice = $this->makeContact(1, 'Alice');
		$this->contactMapper->method('findAll')->willReturn([$alice]);
		$this->expenseShareMapper->method('getBalancesByContact')->willReturn([]);

		$result = $this->service->getBalanceSummary('user1');

		$this->assertEquals('settled', $result['contacts'][0]['direction']);
	}

	public function testGetBalanceSummaryCountsWhatALinkedUserSplitWithMe(): void {
		// alice split £60 with user1, so user1's card for alice must say
		// "you owe £60" — her +60 ("owes you") is user1's -60 (#390)
		$alice = $this->makeContact(1, 'Alice', 'alice');
		$this->contactMapper->method('findAll')->willReturn([$alice]);
		$this->expenseShareMapper->method('getBalancesByContact')->willReturn([]);
		$this->expenseShareMapper->method('getIncomingBalancesByOwner')
			->with('user1')
			->willReturn(['alice' => ['GBP' => 60.0]]);

		$result = $this->service->getBalanceSummary('user1');

		$card = $result['contacts'][0];
		$this->assertSame('owing', $card['direction']);
		$this->assertEquals([['currency' => 'GBP', 'amount' => -60.0, 'direction' => 'owing']], $card['balances']);
		$this->assertEqualsWithDelta(-60.0, $card['balance'], 0.001);
		$this->assertEqualsWithDelta(60.0, $result['totalsByCurrency']['GBP']['owing'], 0.001);
		$this->assertEqualsWithDelta(60.0, $result['totalOwing'], 0.001);
	}

	public function testGetBalanceSummaryNetsBothDirectionsForALinkedUser(): void {
		// user1 split £25 with alice, alice split £60 with user1 → user1 owes £35
		$alice = $this->makeContact(1, 'Alice', 'alice');
		$this->contactMapper->method('findAll')->willReturn([$alice]);
		$this->expenseShareMapper->method('getBalancesByContact')->willReturn([1 => ['GBP' => 25.0]]);
		$this->expenseShareMapper->method('getIncomingBalancesByOwner')
			->willReturn(['alice' => ['GBP' => 60.0]]);

		$result = $this->service->getBalanceSummary('user1');

		$this->assertSame('owing', $result['contacts'][0]['direction']);
		$this->assertEqualsWithDelta(-35.0, $result['contacts'][0]['balances'][0]['amount'], 0.001);
		$this->assertEqualsWithDelta(0.0, $result['totalOwed'], 0.001);
		$this->assertEqualsWithDelta(35.0, $result['totalOwing'], 0.001);
	}

	public function testGetBalanceSummaryIgnoresIncomingForUnlinkedContacts(): void {
		// A manual contact named like the sharer, and a contact linked to
		// user1 itself, must not pick up alice's splits
		$manual = $this->makeContact(1, 'Alice');
		$self = $this->makeContact(2, 'Me', 'user1');
		$this->contactMapper->method('findAll')->willReturn([$manual, $self]);
		$this->expenseShareMapper->method('getBalancesByContact')->willReturn([]);
		$this->expenseShareMapper->method('getIncomingBalancesByOwner')
			->willReturn(['alice' => ['GBP' => 60.0], 'user1' => ['GBP' => 5.0]]);

		$result = $this->service->getBalanceSummary('user1');

		$this->assertSame('settled', $result['contacts'][0]['direction']);
		$this->assertSame('settled', $result['contacts'][1]['direction']);
		$this->assertSame([], $result['totalsByCurrency']);
	}

	// ===== getContactDetails =====

	public function testGetContactDetailsEnrichesShares(): void {
		$contact = $this->makeContact();
		$share = $this->makeShare(1, 50.0, false, 1, 10);
		$tx = $this->makeTransaction(10, -100.0);

		$this->contactMapper->method('find')->willReturn($contact);
		$this->expenseShareMapper->method('findByContact')->willReturn([$share]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->transactionMapper->method('find')->willReturn($tx);

		$result = $this->service->getContactDetails(1, 'user1');

		$this->assertCount(1, $result['shares']);
		$this->assertEquals(10, $result['shares'][0]['transaction']['id']);
		$this->assertEquals(50.0, $result['balance']);
		$this->assertEquals('owed', $result['direction']);
	}

	/**
	 * A split is the user's own record of what the contact owes, so it stays
	 * listed (and can be settled one by one) when its transaction is gone or
	 * sits in an account no longer shared with them. It was left out while
	 * still counting in the balance.
	 */
	public function testGetContactDetailsListsASplitWhoseTransactionIsGone(): void {
		$contact = $this->makeContact();
		$share = $this->makeShare(1, 50.0, false, 1, 999);

		$this->contactMapper->method('find')->willReturn($contact);
		$this->expenseShareMapper->method('findByContact')->willReturn([$share]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->transactionMapper->method('find')
			->willThrowException(new DoesNotExistException('Not found'));
		$this->transactionMapper->method('findForAccounts')
			->willThrowException(new DoesNotExistException('Not found'));

		$result = $this->service->getContactDetails(1, 'user1', [1, 7]);

		$this->assertCount(1, $result['shares']);
		$this->assertSame(['id' => 999, 'date' => '', 'description' => 'Shared expense', 'amount' => null], $result['shares'][0]['transaction']);
		$this->assertEquals(50.0, $result['balance']);
	}

	public function testASplitWithoutItsTransactionIsLabelledWithItsOwnNote(): void {
		$share = $this->makeShare(1, 50.0, false, 1, 999);
		$share->setNotes('Half the big shop');
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('findByContact')->willReturn([$share]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->transactionMapper->method('find')->willThrowException(new DoesNotExistException('Not found'));

		$result = $this->service->getContactDetails(1, 'user1');

		$this->assertSame('Half the big shop', $result['shares'][0]['transaction']['description']);
	}

	/** A split of a transaction in an account shared with the user is listed, so it can be settled */
	public function testGetContactDetailsListsSplitsOfTransactionsInSharedAccounts(): void {
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('findByContact')->willReturn([$this->makeShare(1, 30.0, false, 1, 10)]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->transactionMapper->method('find')->willThrowException(new DoesNotExistException('not yours'));
		$this->transactionMapper->method('findForAccounts')->with(10, [1, 7])->willReturn($this->makeTransaction(10, -60.0));

		$result = $this->service->getContactDetails(1, 'user1', [1, 7]);

		$this->assertCount(1, $result['shares']);
		$this->assertSame(10, $result['shares'][0]['transaction']['id']);
		$this->assertEquals(30.0, $result['balance']);
	}

	private function makeIncomingRow(int $id, float $amount, bool $settled, int $txId, string $createdAt): array {
		return [
			'id' => $id,
			'owner_user_id' => 'alice',
			'transaction_id' => $txId,
			'amount' => $amount,
			'is_settled' => $settled ? 1 : 0,
			'notes' => null,
			'currency' => 'GBP',
			'created_at' => $createdAt,
			'contact_name' => 'User One',
			'transaction_description' => 'Groceries',
			'transaction_date' => '2026-09-10',
			'transaction_amount' => 80.0,
			'transaction_type' => 'debit',
		];
	}

	public function testGetContactDetailsIncludesWhatALinkedUserSplitWithMe(): void {
		$contact = $this->makeContact(1, 'Alice', 'alice');
		$this->contactMapper->method('find')->willReturn($contact);
		$this->expenseShareMapper->method('findByContact')->willReturn([]);
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')
			->with('user1', 'alice')
			->willReturn([
				$this->makeIncomingRow(7, 40.0, false, 1224, '2026-09-10 10:00:00'),
				$this->makeIncomingRow(8, 20.0, true, 1225, '2026-09-09 10:00:00'),
			]);

		$aliceSettlement = new Settlement();
		$aliceSettlement->setId(3);
		$aliceSettlement->setUserId('alice');
		$aliceSettlement->setContactId(99);
		$aliceSettlement->setAmount(20.0);
		$aliceSettlement->setDate('2026-09-11');
		$aliceSettlement->setCurrency('GBP');
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->settlementMapper->method('findSharedWithNextcloudUser')
			->with('user1', 'alice')
			->willReturn([$aliceSettlement]);

		$result = $this->service->getContactDetails(1, 'user1');

		// Both of alice's splits are listed, from user1's side of the ledger
		$this->assertCount(2, $result['shares']);
		$first = $result['shares'][0];
		$this->assertTrue($first['incoming']);
		$this->assertSame(7, $first['share']['id']);
		$this->assertEqualsWithDelta(-40.0, $first['share']['amount'], 0.001);
		$this->assertFalse($first['share']['isSettled']);
		$this->assertSame('Groceries', $first['transaction']['description']);
		$this->assertTrue($result['shares'][1]['share']['isSettled']);

		// Only the open one counts: user1 owes alice £40
		$this->assertEquals(['GBP' => -40.0], $result['balances']);
		$this->assertSame('owing', $result['direction']);

		// alice's "received £20" is user1's "paid £20"
		$this->assertCount(1, $result['settlements']);
		$this->assertTrue($result['settlements'][0]['incoming']);
		$this->assertEqualsWithDelta(-20.0, $result['settlements'][0]['amount'], 0.001);
	}

	/** What the linked user split with me stays listed when I can't see its transaction */
	public function testGetContactDetailsListsAnIncomingSplitWithoutItsTransaction(): void {
		$this->contactMapper->method('find')->willReturn($this->makeContact(1, 'Alice', 'alice'));
		$this->expenseShareMapper->method('findByContact')->willReturn([]);
		$gone = $this->makeIncomingRow(7, 40.0, false, 1224, '2026-09-10 10:00:00');
		$gone['transaction_description'] = null;
		$gone['transaction_date'] = null;
		$gone['transaction_amount'] = null;
		$gone['transaction_type'] = null;
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')->willReturn([$gone]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->settlementMapper->method('findSharedWithNextcloudUser')->willReturn([]);

		$result = $this->service->getContactDetails(1, 'user1');

		$this->assertCount(1, $result['shares']);
		$this->assertTrue($result['shares'][0]['incoming']);
		$this->assertSame(['id' => 1224, 'date' => '', 'description' => 'Shared expense', 'amount' => null], $result['shares'][0]['transaction']);
		$this->assertEquals(['GBP' => -40.0], $result['balances']);
	}

	public function testGetContactDetailsMarksOwnSharesAsNotIncoming(): void {
		$contact = $this->makeContact(1, 'Alice', 'alice');
		$share = $this->makeShare(1, 50.0, false, 1, 10);
		$this->contactMapper->method('find')->willReturn($contact);
		$this->expenseShareMapper->method('findByContact')->willReturn([$share]);
		$this->expenseShareMapper->method('findSharedWithNextcloudUser')->willReturn([]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->settlementMapper->method('findSharedWithNextcloudUser')->willReturn([]);
		$this->transactionMapper->method('find')->willReturn($this->makeTransaction(10, -100.0));

		$result = $this->service->getContactDetails(1, 'user1');

		$this->assertFalse($result['shares'][0]['incoming']);
		$this->assertEquals(['USD' => 50.0], $result['balances']);
	}

	public function testGetContactDetailsSkipsIncomingForUnlinkedContact(): void {
		$contact = $this->makeContact(1, 'Alice');
		$this->contactMapper->method('find')->willReturn($contact);
		$this->expenseShareMapper->method('findByContact')->willReturn([]);
		$this->settlementMapper->method('findByContact')->willReturn([]);
		$this->expenseShareMapper->expects($this->never())->method('findSharedWithNextcloudUser');
		$this->settlementMapper->expects($this->never())->method('findSharedWithNextcloudUser');

		$result = $this->service->getContactDetails(1, 'user1');

		$this->assertSame('settled', $result['direction']);
	}

	// ===== paid by a contact (#477, #489) =====

	/** @return array<int, ExpenseShare> contact id => the split written for them */
	private function save(array $splits, ?int $payer): array {
		$written = [];
		$keep = function (ExpenseShare $s) use (&$written) {
			$written[$s->getContactId()] = $s;
			return $s;
		};
		$this->expenseShareMapper->method('insert')->willReturnCallback($keep);
		$this->expenseShareMapper->method('update')->willReturnCallback($keep);
		$this->service->setTransactionShares('user1', 10, $splits, null, null, $payer);
		return $written;
	}

	public function testAContactWhoPaidIsOwedEverythingButTheirOwnPart(): void {
		$this->givenTransaction(-100.0);

		$written = $this->save(array_map(fn (int $id) => ['contactId' => $id, 'amount' => 25], [1, 2, 3, 4]), 1);

		$this->assertSame(-75.0, $written[1]->getAmount());
		$this->assertSame(25.0, $written[1]->getPayerShare());
		foreach ([2, 3, 4] as $id) {
			$this->assertSame(25.0, $written[$id]->getAmount());
			$this->assertNull($written[$id]->getPayerShare());
		}
	}

	public function testAPayerWhoTookNoPartIsOwedAllOfIt(): void {
		$this->givenTransaction(-25.0);

		$written = $this->save([], 1);

		$this->assertCount(1, $written);
		$this->assertSame(-25.0, $written[1]->getAmount());
		$this->assertSame(0.0, $written[1]->getPayerShare());
	}

	/** What someone else has already settled was still fronted by the payer */
	public function testASettledPartIsStillOwedToThePayer(): void {
		$this->givenTransaction(-90.0);
		$this->existingShares = [$this->makeShare(2, 30.0, true, 2)];

		$written = $this->save([['contactId' => 1, 'amount' => 30]], 1);

		$this->assertSame(-60.0, $written[1]->getAmount());
	}

	public function testGoingBackToYouTurnsThePayersSplitRound(): void {
		$this->givenTransaction(-90.0);
		$payer = $this->makeShare(1, -60.0, false, 1);
		$payer->setPayerShare(30.0);
		$this->existingShares = [$payer];

		$written = $this->save([['contactId' => 1, 'amount' => 30]], null);

		$this->assertSame(30.0, $written[1]->getAmount());
		$this->assertNull($written[1]->getPayerShare());
	}

	#[DataProvider('refusedPayers')]
	public function testRefusesAPayerThatMakesNoSense(int $code, array $splits, int $payer, array $settled = []): void {
		$this->givenTransaction(-90.0);
		foreach ($settled as $contactId => $payerShare) {
			$share = $this->makeShare($contactId, $payerShare === null ? 30.0 : -60.0, true, $contactId);
			$share->setPayerShare($payerShare);
			$this->existingShares[] = $share;
		}
		$this->db->expects($this->never())->method('beginTransaction');

		$this->expectException(\InvalidArgumentException::class);
		$this->expectExceptionCode($code);
		$this->service->setTransactionShares('user1', 10, $splits, null, null, $payer);
	}

	public static function refusedPayers(): array {
		return [
			'only the payer took part' => [SharedExpenseService::SPLIT_ERR_PAYER_ONLY, [['contactId' => 1, 'amount' => 90]], 1],
			'a negative part' => [SharedExpenseService::SPLIT_ERR_AMOUNT, [['contactId' => 2, 'amount' => -30]], 1],
			'more than there is' => [SharedExpenseService::SPLIT_ERR_OVER_TOTAL, [['contactId' => 1, 'amount' => 60], ['contactId' => 2, 'amount' => 31]], 1],
			'someone who has settled their part' => [SharedExpenseService::SPLIT_ERR_SETTLED, [], 2, [2 => null]],
			'another payer after the first was paid back' => [SharedExpenseService::SPLIT_ERR_SETTLED, [], 1, [2 => 30.0]],
		];
	}

	public function testMoneyInCannotBePaidByAContact(): void {
		$tx = $this->makeTransaction(10, 90.0);
		$tx->setType('credit');
		$this->transactionMapper->method('find')->willReturn($tx);

		$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_PAYER_INCOME);
		$this->service->setTransactionShares('user1', 10, [], null, null, 1);
	}

	#[DataProvider('refusedExpenses')]
	public function testRefusesAnUnusableExpense(int $code, array $change): void {
		$this->sharedExpenseMapper->expects($this->never())->method('insert');
		$a = $change + ['description' => 'Room', 'date' => '2026-12-01', 'amount' => '100', 'currency' => 'EUR', 'payer' => 1];

		$this->expectException(\InvalidArgumentException::class);
		$this->expectExceptionCode($code);
		$this->service->savePaidExpense('user1', null, $a['description'], $a['date'], $a['amount'], $a['currency'], [], $a['payer']);
	}

	public static function refusedExpenses(): array {
		return [
			'no description' => [SharedExpenseService::SPLIT_ERR_DESCRIPTION, ['description' => '  ']],
			'not a date' => [SharedExpenseService::SPLIT_ERR_DATE, ['date' => '2026-02-30']],
			'nothing' => [SharedExpenseService::SPLIT_ERR_TOTAL, ['amount' => '0.001']],
			'negative' => [SharedExpenseService::SPLIT_ERR_TOTAL, ['amount' => '-5']],
			'not a number' => [SharedExpenseService::SPLIT_ERR_TOTAL, ['amount' => 'ten']],
			'too much for the column' => [SharedExpenseService::SPLIT_ERR_TOTAL, ['amount' => '1e30']],
			'no such currency' => [SharedExpenseService::SPLIT_ERR_CURRENCY, ['currency' => 'XXQ']],
			'nobody paid' => [SharedExpenseService::SPLIT_ERR_NO_PAYER, ['payer' => null]],
		];
	}

	#[DataProvider('settlementCurrencies')]
	public function testRecordSettlementTakesOnlyACurrencyTheAppKnows(?string $given, ?string $stored): void {
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->settlementMapper->method('insert')->willReturnArgument(0);
		if ($given !== null && $stored === null) {
			$this->expectExceptionCode(SharedExpenseService::SPLIT_ERR_CURRENCY);
		}

		$this->assertSame($stored, $this->service->recordSettlement('user1', 1, 5.0, '2026-12-01', null, $given)->getCurrency());
	}

	public static function settlementCurrencies(): array {
		return [
			'none, as before' => [null, null],
			'lower case' => [' eur', 'EUR'],
			'crypto' => ['DOGE', 'DOGE'],
			'markup' => ['<img src=x onerror=alert(1)>', null],
			'unknown' => ['XXQ', null],
		];
	}

	public function testUndoingASettlementOpensTheSplitsItSettled(): void {
		$settlement = new Settlement();
		$settlement->setId(9);
		$shares = [$this->makeShare(1, 10.0, true), $this->makeShare(2, 5.0, true)];
		foreach ($shares as $share) {
			$share->setSettlementId(9);
		}
		$this->settlementMapper->method('find')->with(9, 'user1')->willReturn($settlement);
		$this->expenseShareMapper->method('findBySettlement')->with(9, 'user1')->willReturn($shares);
		$this->expenseShareMapper->expects($this->exactly(2))->method('update')->willReturnArgument(0);
		$this->settlementMapper->expects($this->once())->method('delete')->with($settlement);
		$this->db->expects($this->once())->method('commit');

		$this->assertSame(2, $this->service->deleteSettlement(9, 'user1'));

		foreach ($shares as $share) {
			$this->assertSame([false, null], [$share->getIsSettled(), $share->getSettlementId()]);
		}
	}

	public function testAFailedUndoRollsBack(): void {
		$this->settlementMapper->method('find')->willReturn(new Settlement());
		$this->settlementMapper->method('delete')->willThrowException(new \RuntimeException('locked'));
		$this->db->expects($this->once())->method('rollBack');
		$this->db->expects($this->never())->method('commit');

		$this->expectException(\RuntimeException::class);
		$this->service->deleteSettlement(9, 'user1');
	}

	/** Refusing would leave a split from before that nobody could ever settle */
	public function testASplitInAnOddCurrencyCanStillBeSettled(): void {
		$share = $this->makeShare(1, 5.0);
		$share->setCurrency('OLD');
		$this->contactMapper->method('find')->willReturn($this->makeContact());
		$this->expenseShareMapper->method('findUnsettledByContact')->willReturn([$share]);
		$this->settlementMapper->method('insert')->willReturnCallback(function (Settlement $s) {
			$s->setId(3);
			return $s;
		});

		$this->assertSame('OLD', $this->service->settleWithContact('user1', 1, '2026-12-01')[0]->getCurrency());
	}
}
