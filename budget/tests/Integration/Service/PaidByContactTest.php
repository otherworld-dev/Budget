<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Exception\DuplicateSplitException;
use OCA\Budget\Service\FactoryResetService;
use OCA\Budget\Service\MigrationService;
use OCA\Budget\Service\SharedExpenseService;
use OCA\Budget\Service\TransactionService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;
use OCP\AppFramework\Db\DoesNotExistException;

/**
 * Shared expenses paid by a contact, with and without a transaction, against
 * a real database (#477, #489).
 */
class PaidByContactTest extends IntegrationTestCase {
	private SharedExpenseService $service;

	protected function setUp(): void {
		parent::setUp();
		$this->service = $this->service(SharedExpenseService::class);
	}

	private function contact(string $name, ?string $linkedTo = null, ?string $owner = null): int {
		return $this->insertRow('budget_contacts', [
			'user_id' => $owner ?? $this->userId, 'name' => $name, 'nextcloud_user_id' => $linkedTo, 'created_at' => $this->now(),
		]);
	}

	/** @return array<string, float> "contact name currency" => what they owe the user, from the contact cards */
	private function cards(?string $userId = null): array {
		$cards = [];
		foreach ($this->service->getBalanceSummary($userId ?? $this->userId)['contacts'] as $card) {
			foreach ($card['balances'] as $line) {
				$cards[$card['contact']['name'] . ' ' . $line['currency']] = round($line['amount'], 8);
			}
		}
		ksort($cards);
		return $cards;
	}

	/** The contact's details say the same as their card */
	private function assertDetailsAgree(int $contactId, ?string $userId = null): void {
		$userId ??= $this->userId;
		$name = $this->service->getContact($contactId, $userId)->getName();
		foreach ($this->service->getContactDetails($contactId, $userId)['balances'] as $currency => $amount) {
			$this->assertEqualsWithDelta($this->cards($userId)["$name $currency"] ?? 0.0, $amount, 1e-9, "$name $currency");
		}
	}

	/** Simon fronts 100 for four, himself included and the user not */
	private function rehearsalRoom(array $contacts, bool $allowDuplicate = false): int {
		return $this->service->savePaidExpense(
			$this->userId, null, 'Rehearsal room', '2026-12-01', '100', 'EUR',
			array_map(fn (int $id) => ['contactId' => $id, 'amount' => '25.00'], array_values($contacts)),
			$contacts['Simon'], 'Paid cash', $allowDuplicate
		)['expense']->getId();
	}

	/** @return array<string, int> */
	private function band(): array {
		return ['Simon' => $this->contact('Simon'), 'Ana' => $this->contact('Ana'), 'Ben' => $this->contact('Ben'), 'Cleo' => $this->contact('Cleo')];
	}

	public function testTheOthersOweTheirSharesAndTheUserOwesThePayerTheRest(): void {
		$band = $this->band();
		$before = $this->countEveryBudgetRow('budget_transactions');
		$id = $this->rehearsalRoom($band);

		$this->assertSame(['Ana EUR' => 25.0, 'Ben EUR' => 25.0, 'Cleo EUR' => 25.0, 'Simon EUR' => -75.0], $this->cards());
		array_map(fn (int $c) => $this->assertDetailsAgree($c), $band);
		$totals = $this->service->getBalanceSummary($this->userId)['totalsByCurrency']['EUR'];
		$this->assertEqualsWithDelta(75.0, $totals['owed'], 0.001);
		$this->assertEqualsWithDelta(75.0, $totals['owing'], 0.001);

		$line = $this->service->getContactDetails($band['Ana'], $this->userId)['shares'][0];
		$this->assertSame('Rehearsal room', $line['transaction']['description']);
		$this->assertSame('2026-12-01', $line['transaction']['date']);
		$this->assertSame('Paid cash', $line['notes']);
		$this->assertSame($band['Simon'], $line['paidByContactId']);
		$this->assertSame($id, $line['share']['expenseId']);
		$this->assertNull($line['share']['transactionId']);

		// Nothing but the balances here: no transaction, and no Shared badge on transaction 0
		$this->assertSame($before, $this->countEveryBudgetRow('budget_transactions'));
		$this->assertSame([], $this->service->getSharedTransactionStatuses($this->userId));
	}

	private function countEveryBudgetRow(string $table): int {
		return (int)$this->db()->executeQuery("SELECT COUNT(*) FROM *PREFIX*$table")->fetchOne();
	}

	public function testAPersonalExpenseFromTheJointAccountNetsAgainstWhatItOwes(): void {
		$personal = $this->makeAccount(['name' => 'Personal', 'balance' => 500.0])->getId();
		$joint = $this->makeAccount(['name' => 'Joint', 'balance' => 800.0])->getId();
		$contact = $this->contact('Joint account');
		foreach ([['60.00', $personal], ['40.00', $personal]] as [$amount, $account]) {
			$tx = $this->makeTransaction($account, ['amount' => $amount]);
			$this->service->setTransactionShares($this->userId, $tx, [['contactId' => $contact, 'amount' => $amount]]);
		}
		$mine = $this->makeTransaction($joint, ['amount' => '25.00', 'description' => 'New shoes']);
		$row = $this->fetchRow('budget_transactions', $mine);
		$this->service->setTransactionShares($this->userId, $mine, [], null, null, $contact);

		$this->assertSame(['Joint account GBP' => 75.0], $this->cards());
		$this->assertDetailsAgree($contact);
		$this->assertSame($row, $this->fetchRow('budget_transactions', $mine));
		$this->assertEqualsWithDelta(800.0, (float)$this->fetchRow('budget_accounts', $joint)['balance'], 0.001);

		// Settling both ways is one payment of the difference
		$settlements = $this->service->settleWithContact($this->userId, $contact, '2026-12-20');
		$this->assertCount(1, $settlements);
		$this->assertEqualsWithDelta(75.0, $settlements[0]->getAmount(), 0.001);
		$this->assertSame([], $this->cards());
	}

	public function testPayingAContactBackIsRecordedAsMoneyOut(): void {
		$band = $this->band();
		$id = $this->rehearsalRoom($band);
		$shares = $this->service->getPaidExpense($id, $this->userId)['shares'];
		$owedToSimon = array_values(array_filter($shares, fn ($s) => $s->isPayer()))[0];

		$settled = $this->service->settleSelectedShares($this->userId, [$owedToSimon->getId()], '2026-12-05');

		$this->assertEqualsWithDelta(-75.0, $settled[0]->getAmount(), 0.001);
		$this->assertSame('EUR', $settled[0]->getCurrency());
		$this->assertSame(['Ana EUR' => 25.0, 'Ben EUR' => 25.0, 'Cleo EUR' => 25.0], $this->cards());

		// What he was paid back for is fixed from here on, the rest is not
		try {
			$this->service->savePaidExpense($this->userId, $id, 'Room', '2026-12-01', '120', 'EUR', [], $band['Simon']);
			$this->fail('The amount changed after the payer was paid back');
		} catch (\InvalidArgumentException $e) {
			$this->assertSame(SharedExpenseService::SPLIT_ERR_SETTLED, $e->getCode());
		}
		$this->service->savePaidExpense($this->userId, $id, 'Room', '2026-12-02', '100', 'EUR', [['contactId' => $band['Ana'], 'amount' => 75]], $band['Simon']);
		$this->assertSame(['Ana EUR' => 75.0], $this->cards());
	}

	public function testEditingKeepsTheDebtInStepAndDeletingTakesItAway(): void {
		$band = $this->band();
		$id = $this->rehearsalRoom($band);

		$this->service->savePaidExpense($this->userId, $id, 'Studio', '2026-12-03', '90', 'GBP', [
			['contactId' => $band['Ana'], 'amount' => 30],
			['contactId' => $band['Ben'], 'amount' => 30],
		], $band['Ana']);
		$this->assertSame(['Ana GBP' => -60.0, 'Ben GBP' => 30.0], $this->cards());

		$this->service->deletePaidExpense($id, $this->userId);
		$this->assertSame([], $this->cards());
		$this->assertSame(0, $this->countUser('budget_shared_expenses'));
		$this->assertSame(0, $this->countUser('budget_expense_shares'));
	}

	private function countUser(string $table, ?string $userId = null): int {
		return (int)$this->db()->executeQuery("SELECT COUNT(*) FROM *PREFIX*$table WHERE user_id = ?", [$userId ?? $this->userId])->fetchOne();
	}

	public function testDeletingThePayerLeavesWhatTheOthersOwe(): void {
		$band = $this->band();
		$id = $this->rehearsalRoom($band);

		$this->service->deleteContact($band['Simon'], $this->userId);
		$this->assertSame(['Ana EUR' => 25.0, 'Ben EUR' => 25.0, 'Cleo EUR' => 25.0], $this->cards());
		$this->assertNull($this->service->getContactDetails($band['Ana'], $this->userId)['shares'][0]['paidByContactId']);

		// The expense goes with the last person in it
		foreach (['Ana', 'Ben', 'Cleo'] as $name) {
			$this->assertNotNull($this->service->getPaidExpense($id, $this->userId));
			$this->service->deleteContact($band[$name], $this->userId);
		}
		$this->assertSame(0, $this->countUser('budget_shared_expenses'));
	}

	public function testDeletingTheTransactionTakesThePayersSplitToo(): void {
		$account = $this->makeAccount()->getId();
		$tx = $this->makeTransaction($account, ['amount' => '25.00']);
		$this->service->setTransactionShares($this->userId, $tx, [], null, null, $this->contact('Joint'));

		$this->service(TransactionService::class)->delete($tx, $this->userId);

		$this->assertSame(0, $this->countUser('budget_expense_shares'));
	}

	public function testALinkedPayerSeesTheMirrorImage(): void {
		$bob = $this->newUserId();
		$bobHere = $this->contact('Bob', $bob);
		$meThere = $this->contact('Me', $this->userId, $bob);
		$ana = $this->contact('Ana');
		$this->service->savePaidExpense($this->userId, null, 'Hotel', '2026-12-01', '90', 'EUR', [
			['contactId' => $bobHere, 'amount' => 30], ['contactId' => $ana, 'amount' => 30],
		], $bobHere, 'Booked by Bob');

		$this->assertSame(['Ana EUR' => 30.0, 'Bob EUR' => -60.0], $this->cards());
		$this->assertSame(['Me EUR' => 60.0], $this->cards($bob));
		$this->assertDetailsAgree($bobHere);
		$this->assertDetailsAgree($meThere, $bob);

		$line = $this->service->getContactDetails($meThere, $bob)['shares'][0];
		$this->assertTrue($line['incoming']);
		$this->assertTrue($line['paidByMe']);
		$this->assertSame('Hotel', $line['transaction']['description']);

		$row = $this->service->getExpensesSharedWithMe($bob)[0];
		$this->assertSame(['Hotel', '2026-12-01', null, true, 'Booked by Bob'], [
			$row['transactionDescription'], substr((string)$row['transactionDate'], 0, 10), $row['transactionId'], $row['paidByMe'], $row['notes'],
		]);

		$this->service->settleWithContact($this->userId, $bobHere, '2026-12-20');
		$this->assertSame([], $this->cards($bob));
		$this->assertEqualsWithDelta(60.0, $this->service->getContactDetails($meThere, $bob)['settlements'][0]['amount'], 0.001);
	}

	public function testAnExpenseTheLinkedPayerAlreadySplitIsNotCountedTwice(): void {
		$bob = $this->newUserId();
		$bobHere = $this->contact('Bob', $bob);
		$meThere = $this->contact('Me', $this->userId, $bob);
		$account = $this->makeAccount(['name' => 'Bob current', 'currency' => 'EUR'], $bob)->getId();
		$tx = $this->makeTransaction($account, ['amount' => '100.00', 'date' => '2026-12-01', 'description' => 'Groceries']);
		$this->service->setTransactionShares($bob, $tx, [['contactId' => $meThere, 'amount' => 50]]);

		$record = fn (string $amount, string $date, bool $anyway = false) => $this->service->savePaidExpense(
			$this->userId, null, 'Food', $date, $amount, 'EUR', [['contactId' => $bobHere, 'amount' => 50]], $bobHere, null, $anyway
		);
		try {
			$record('100', '2026-12-03');
			$this->fail('The same debt was counted twice');
		} catch (DuplicateSplitException $e) {
			$this->assertSame(['Bob', 'Groceries'], [$e->contactName, $e->description]);
		}
		$this->assertSame(['Bob EUR' => -50.0], $this->cards());
		$this->assertSame(0, $this->countUser('budget_shared_expenses'));

		// Another amount or another week is another expense, and the user can insist
		$record('80', '2026-12-01');
		$record('100', '2026-12-09');
		$record('100', '2026-12-01', true);
		$this->assertSame(['Bob EUR' => -180.0], $this->cards());
		$this->assertSame(['Me EUR' => 180.0], $this->cards($bob));
	}

	public function testThePayerSplittingItAfterwardsIsWarnedToo(): void {
		$bob = $this->newUserId();
		$bobHere = $this->contact('Bob', $bob);
		$meThere = $this->contact('Me', $this->userId, $bob);
		$this->service->savePaidExpense($this->userId, null, 'Food', '2026-12-01', '100', 'GBP', [['contactId' => $bobHere, 'amount' => 50]], $bobHere);
		$account = $this->makeAccount(['name' => 'Bob current'], $bob)->getId();
		$tx = $this->makeTransaction($account, ['amount' => '100.00', 'date' => '2026-12-01']);

		$this->expectException(DuplicateSplitException::class);
		$this->service->setTransactionShares($bob, $tx, [['contactId' => $meThere, 'amount' => 50]]);
	}

	public function testSomeoneElsesExpenseAndContactAreNotFound(): void {
		$id = $this->rehearsalRoom($this->band());
		$other = $this->newUserId();
		$calls = [
			fn () => $this->service->getPaidExpense($id, $other),
			fn () => $this->service->deletePaidExpense($id, $other),
			fn () => $this->service->savePaidExpense($other, $id, 'Mine now', '2026-12-01', '1', 'EUR', [], $this->contact('X', null, $other)),
			fn () => $this->service->savePaidExpense($this->userId, null, 'Room', '2026-12-01', '1', 'EUR', [], $this->contact('Y', null, $other)),
		];
		foreach ($calls as $i => $call) {
			try {
				$call();
				$this->fail("Call $i reached another user's row");
			} catch (DoesNotExistException) {
				$this->addToAssertionCount(1);
			}
		}
		$this->assertSame(1, $this->countUser('budget_shared_expenses'));
	}

	public function testCryptoKeepsItsDecimals(): void {
		$contact = $this->contact('Sat');
		$this->service->savePaidExpense($this->userId, null, 'Fee', '2026-12-01', '0.00300000', 'BTC', [['contactId' => $contact, 'amount' => '0.00100001']], $contact);

		$this->assertSame(['Sat BTC' => -0.00199999], $this->cards());
		$this->assertDetailsAgree($contact);
	}

	public function testABackupBringsItBackUnderNewIds(): void {
		$band = $this->band();
		$this->rehearsalRoom($band);
		$account = $this->makeAccount()->getId();
		$tx = $this->makeTransaction($account, ['amount' => '25.00']);
		$this->service->setTransactionShares($this->userId, $tx, [], null, null, $band['Ben']);
		$cards = $this->cards();
		$zip = $this->service(MigrationService::class)->exportAll($this->userId)['content'];

		// Into another user, so every id is a new one
		$other = $this->newUserId();
		$this->service(MigrationService::class)->importAll($other, $zip);

		$this->assertSame($cards, $this->cards($other));
		$contacts = [];
		foreach ($this->service->getContacts($other) as $contact) {
			$contacts[$contact->getName()] = $contact->getId();
		}
		$line = $this->service->getContactDetails($contacts['Ana'], $other)['shares'][0];
		$this->assertSame('Rehearsal room', $line['transaction']['description']);
		$this->assertSame($contacts['Simon'], $line['paidByContactId']);
		$shares = $this->service->getPaidExpense($line['share']['expenseId'], $other)['shares'];
		$this->assertSame([25.0], array_values(array_filter(array_map(fn ($s) => $s->getPayerShare(), $shares), fn ($p) => $p !== null)));

		$this->service(FactoryResetService::class)->executeFactoryReset($other);
		$this->assertSame(0, $this->countUser('budget_shared_expenses', $other));
		$this->assertSame(0, $this->countUser('budget_expense_shares', $other));
		$this->assertSame($cards, $this->cards());
	}

	/**
	 * A crafted or damaged backup can hold any text in a date or currency,
	 * and a linked contact is shown both. A backup from before currencies
	 * were kept has none, and still comes back.
	 */
	public function testARestoreLeavesOutRowsThatCouldNotHaveBeenSaved(): void {
		$sam = $this->contact('Sam');
		$tx = $this->makeTransaction($this->makeAccount()->getId());
		$now = $this->now();
		$expense = fn (array $change) => $this->insertRow('budget_shared_expenses', $change + [
			'user_id' => $this->userId, 'description' => 'Good', 'date' => '2026-12-01', 'amount' => '10.00', 'currency' => 'EUR', 'created_at' => $now,
		]);
		$ids = ['good' => $expense([]), 'day' => $expense(['description' => 'Day']), 'code' => $expense(['description' => 'Code']), 'sum' => $expense(['description' => 'Sum'])];
		foreach ($ids as $id) {
			$this->insertRow('budget_expense_shares', [
				'user_id' => $this->userId, 'expense_id' => $id, 'contact_id' => $sam, 'amount' => '-10.00', 'payer_share' => '0',
				'currency' => 'EUR', 'is_settled' => false, 'created_at' => $now,
			]);
		}
		foreach ([null, 'GBP'] as $currency) {
			$this->insertRow('budget_expense_shares', [
				'user_id' => $this->userId, 'transaction_id' => $tx, 'contact_id' => $sam, 'amount' => '5.00',
				'currency' => $currency, 'is_settled' => false, 'created_at' => $now,
			]);
			$this->insertRow('budget_settlements', [
				'user_id' => $this->userId, 'contact_id' => $sam, 'amount' => '5.00', 'date' => '2026-12-01', 'currency' => $currency, 'created_at' => $now,
			]);
		}

		$zip = $this->tampered(function (string $file, array $rows): array {
			$hostile = '<img src=x onerror=alert(1)>';
			foreach ($rows as &$row) {
				if ($file === 'shared_expenses.json') {
					$row = match ($row['description']) {
						'Day' => ['date' => $hostile] + $row,
						'Code' => ['currency' => $hostile] + $row,
						'Sum' => ['amount' => '-10'] + $row,
						default => $row,
					};
				} elseif (($row['currency'] ?? null) === 'GBP') {
					$row['currency'] = $hostile;
				}
			}
			return $rows;
		});
		$other = $this->newUserId();
		$result = $this->service(MigrationService::class)->importAll($other, $zip);

		$expenses = $this->db()->executeQuery('SELECT description FROM *PREFIX*budget_shared_expenses WHERE user_id = ?', [$other])->fetchAll();
		$this->assertSame(['Good'], array_column($expenses, 'description'));
		// The good expense's split and the one without a currency
		$shares = $this->db()->executeQuery('SELECT currency FROM *PREFIX*budget_expense_shares WHERE user_id = ? ORDER BY id', [$other])->fetchAll();
		$this->assertEqualsCanonicalizing(['EUR', null], array_column($shares, 'currency'));
		$settlements = $this->db()->executeQuery('SELECT currency FROM *PREFIX*budget_settlements WHERE user_id = ?', [$other])->fetchAll();
		$this->assertSame([null], array_column($settlements, 'currency'));
		$this->assertStringContainsString('5 shared expense records', implode(' ', $result['warnings']));
	}

	/** This user's backup with its shared expense files passed through $change */
	private function tampered(callable $change): string {
		$path = tempnam(sys_get_temp_dir(), 'bgt');
		file_put_contents($path, $this->service(MigrationService::class)->exportAll($this->userId)['content']);
		$zip = new \ZipArchive();
		$zip->open($path);
		foreach (['shared_expenses.json', 'expense_shares.json', 'settlements.json'] as $file) {
			$zip->addFromString($file, json_encode($change($file, json_decode($zip->getFromName($file), true))));
		}
		$zip->close();
		$content = file_get_contents($path);
		unlink($path);
		return $content;
	}
}
