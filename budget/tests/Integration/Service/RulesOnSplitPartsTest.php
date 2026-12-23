<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Service\ImportRuleService;
use OCA\Budget\Service\SplitTagService;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * "Run rules" over the parts of split transactions (#506): each part is
 * matched on its own description and amount, and only its category,
 * description and tags are ever changed.
 */
class RulesOnSplitPartsTest extends IntegrationTestCase {
	private int $account;
	private int $food;
	private int $fun;
	private int $home;

	protected function setUp(): void {
		parent::setUp();
		$this->account = $this->makeAccount()->getId();
		$this->food = $this->makeCategory();
		$this->fun = $this->makeCategory(['name' => 'Fun']);
		$this->home = $this->makeCategory(['name' => 'Home']);
	}

	private function condition(string $field, string $matchType, mixed $pattern, bool $negate = false): array {
		return ['type' => 'condition', 'field' => $field, 'matchType' => $matchType, 'pattern' => $pattern, 'negate' => $negate];
	}

	private function rule(array $conditions, array $actions, int $priority = 0, bool $stop = true, string $operator = 'AND'): int {
		return $this->insertRow('budget_import_rules', [
			'user_id' => $this->userId, 'name' => 'Rule ' . $priority, 'pattern' => '', 'field' => 'description',
			'match_type' => 'contains', 'priority' => $priority, 'active' => true, 'apply_on_import' => true,
			'schema_version' => 2, 'stop_processing' => $stop,
			'criteria' => json_encode(['version' => 2, 'root' => ['operator' => $operator, 'conditions' => $conditions]]),
			'actions' => json_encode(['version' => 2, 'actions' => $actions]),
			'created_at' => $this->now(),
		]);
	}

	/**
	 * A Tesco receipt of 60.
	 *
	 * @param list<array{0: ?int, 1: string, 2: ?string}> $parts category, amount, description
	 */
	private function receipt(array $parts, array $overrides = []): int {
		$id = $this->makeTransaction($this->account, $overrides + [
			'description' => 'TESCO STORES', 'vendor' => 'Tesco', 'amount' => '60.00', 'is_split' => true,
		]);
		foreach ($parts as [$category, $amount, $description]) {
			$this->insertRow('budget_tx_splits', [
				'transaction_id' => $id, 'category_id' => $category, 'amount' => $amount,
				'description' => $description, 'created_at' => $this->now(),
			]);
		}
		return $id;
	}

	/** @return list<array{0: ?int, 1: float, 2: ?string}> */
	private function parts(int $transactionId): array {
		return array_map(function (int $id): array {
			$row = $this->fetchRow('budget_tx_splits', $id);
			return [$row['category_id'] === null ? null : (int)$row['category_id'], (float)$row['amount'], $row['description']];
		}, $this->splitIds($transactionId));
	}

	private function runRules(array $filters = []): array {
		return $this->service(ImportRuleService::class)->applyRulesToTransactions($this->userId, [], $filters);
	}

	private function preview(array $filters = []): array {
		return $this->service(ImportRuleService::class)->previewRuleApplication($this->userId, [], $filters);
	}

	public function testAPartIsRecategorisedByItsOwnDescriptionAndNothingElseMoves(): void {
		$id = $this->receipt([[$this->food, '40.00', 'cinema ticket'], [$this->food, '20.00', 'milk'], [null, '0.50', null]]);
		$before = $this->fetchRow('budget_transactions', $id);
		$this->rule([$this->condition('description', 'contains', 'cinema')], [
			['type' => 'set_category', 'value' => $this->fun],
			['type' => 'set_vendor', 'value' => 'Odeon'],
			['type' => 'set_notes', 'value' => 'from a part'],
			['type' => 'set_type', 'value' => 'income'],
			['type' => 'change_case', 'field' => 'description', 'mode' => 'upper'],
			['type' => 'regex_replace', 'field' => 'vendor', 'target' => 'description', 'pattern' => '.*', 'replacement' => 'x'],
		]);

		$preview = $this->preview();
		$this->assertSame(0, $preview['matchCount']);
		$this->assertSame(1, $preview['splitPartCount']);
		$this->assertSame('cinema ticket', $preview['preview'][0]['partDescription']);
		$this->assertSame($this->fun, $preview['preview'][0]['newCategoryId']);

		$result = $this->runRules();

		$this->assertSame([[$this->fun, 40.0, 'CINEMA TICKET'], [$this->food, 20.0, 'milk'], [null, 0.5, null]], $this->parts($id));
		$after = $this->fetchRow('budget_transactions', $id);
		foreach (['vendor', 'notes', 'type', 'description', 'category_id', 'amount', 'account_id'] as $column) {
			$this->assertSame($before[$column], $after[$column], $column);
		}
		$this->assertSame([1, 0, 0, 1], [$result['success'], $result['failed'], $result['skipped'], $result['splitParts']]);
		$this->assertSame($this->splitIds($id)[0], $result['applied'][0]['splitId']);
		$this->assertFalse($result['appliedTruncated']);

		// Again: nothing left to do
		$this->assertSame(0, $this->runRules()['splitParts']);
	}

	/** The transaction's own text must not put every part into one category. */
	public function testARuleOnTheTransactionsTextLeavesThePartsAlone(): void {
		$id = $this->receipt([[$this->fun, '40.00', null], [null, '20.00', null]]);
		$this->rule([$this->condition('description', 'contains', 'tesco')], [['type' => 'set_category', 'value' => $this->food]]);

		$this->runRules();

		$this->assertSame([$this->fun, null], array_column($this->parts($id), 0));
		$this->assertNull($this->fetchRow('budget_transactions', $id)['category_id']);
	}

	/** Vendor says nothing about one part over another: it fills gaps only. */
	public function testARuleOnTheVendorOnlyFillsInAPartWithoutACategory(): void {
		$id = $this->receipt([[$this->fun, '30.00', 'cinema'], [null, '20.00', 'milk'], [$this->fun, '10.00', null]]);
		$this->rule([$this->condition('vendor', 'equals', 'Tesco')], [['type' => 'set_category', 'value' => $this->food]]);

		$this->runRules();

		$this->assertSame([$this->fun, $this->food, $this->fun], array_column($this->parts($id), 0));
	}

	/** Matched through the vendor half of an OR, not through the part. */
	public function testAnOrThatMatchesOnTheVendorDoesNotOverwriteAPart(): void {
		$id = $this->receipt([[$this->fun, '30.00', 'cinema'], [$this->fun, '30.00', 'milk']]);
		$this->rule([$this->condition('vendor', 'equals', 'Tesco'), $this->condition('description', 'contains', 'milk')],
			[['type' => 'set_category', 'value' => $this->food]], 0, true, 'OR');

		$this->runRules();

		$this->assertSame([$this->fun, $this->fun], array_column($this->parts($id), 0));
	}

	public function testVendorAndDescriptionOrAmountTogetherPickThePart(): void {
		$id = $this->receipt([[$this->fun, '45.00', 'cinema'], [$this->fun, '15.00', 'milk']]);
		$this->rule([$this->condition('vendor', 'equals', 'Tesco'), $this->condition('description', 'contains', 'milk')],
			[['type' => 'set_category', 'value' => $this->food]], 5);
		$this->rule([$this->condition('amount', 'greater_than', 40)], [['type' => 'set_category', 'value' => $this->home]], 1);

		$this->runRules();

		// 60 is over 40 as well, but the 15 is not
		$this->assertSame([$this->home, $this->food], array_column($this->parts($id), 0));
	}

	public function testPriorityStopProcessingAndOnlyIfEmptyMeanTheSame(): void {
		$id = $this->receipt([[null, '20.00', 'milk'], [$this->fun, '20.00', 'milk'], [null, '20.00', 'bread']]);
		$milk = [$this->condition('description', 'contains', 'milk')];
		$this->rule($milk, [['type' => 'set_category', 'value' => $this->food, 'behavior' => 'if_empty']], 9, false);
		$this->rule($milk, [['type' => 'set_description', 'value' => 'Dairy']], 8, true);
		$this->rule($milk, [['type' => 'set_category', 'value' => $this->home]], 7);

		$this->runRules();

		$this->assertSame([[$this->food, 20.0, 'Dairy'], [$this->fun, 20.0, 'Dairy'], [null, 20.0, 'bread']], $this->parts($id));
	}

	public function testOnlyUncategorisedReachesThePartsWithoutACategoryAndNoTransactionOfItsOwn(): void {
		$id = $this->receipt([[null, '30.00', 'milk'], [$this->fun, '30.00', 'milk']]);
		$done = $this->receipt([[$this->fun, '60.00', 'milk']]);
		$this->rule([$this->condition('description', 'contains', 'milk')], [['type' => 'set_category', 'value' => $this->food]], 1);
		$this->rule([$this->condition('description', 'contains', 'tesco')], [['type' => 'set_vendor', 'value' => 'changed']]);

		$preview = $this->preview(['uncategorizedOnly' => true]);
		$this->assertSame([1, 0, 1], [$preview['totalTransactions'], $preview['matchCount'], $preview['splitPartCount']]);
		$result = $this->runRules(['uncategorizedOnly' => true]);

		$this->assertSame(1, $result['totalTransactions']);
		$this->assertSame([$this->food, $this->fun], array_column($this->parts($id), 0));
		$this->assertSame([$this->fun], array_column($this->parts($done), 0));
		$this->assertSame('Tesco', $this->fetchRow('budget_transactions', $id)['vendor']);
	}

	public function testTagsGoOnThePartUnlessTheTransactionHasThem(): void {
		$id = $this->receipt([[$this->food, '40.00', 'milk'], [$this->fun, '20.00', 'milk']]);
		$global = $this->makeTag(null);
		$onWhole = $this->makeTag(null);
		$organic = $this->makeTag($this->makeTagSet($this->food));
		$this->tagTransaction($id, $onWhole);
		$this->rule([$this->condition('description', 'contains', 'milk')], [['type' => 'add_tags', 'value' => [$global, $onWhole, $organic], 'behavior' => 'merge']]);

		$this->assertSame(2, $this->preview()['splitPartCount']);
		$result = $this->runRules();

		[$food, $fun] = $this->splitIds($id);
		$tags = $this->service(SplitTagService::class)->tagIdsBySplit([$food, $fun]);
		$this->assertEqualsCanonicalizing([$global, $organic], $tags[$food]);
		$this->assertSame([$global], $tags[$fun]);
		$this->assertSame(1, $this->countRows('budget_transaction_tags', ['transaction_id' => $id]));
		$this->assertSame(2, $result['splitParts']);
		$this->assertSame(0, $this->runRules()['splitParts']);
	}

	/** The rule matches the transaction and a part: the tag goes on the whole, and the preview says so. */
	public function testATagTheRunPutsOnTheWholeIsNotRepeatedOnTheParts(): void {
		$id = $this->receipt([[$this->food, '40.00', 'tesco milk'], [$this->fun, '20.00', null]]);
		$this->rule([$this->condition('description', 'contains', 'tesco')], [['type' => 'add_tags', 'value' => [$this->makeTag(null)], 'behavior' => 'merge']]);

		$this->assertSame([1, 0], [$this->preview()['matchCount'], $this->preview()['splitPartCount']]);
		$result = $this->runRules();

		$this->assertSame([1, 0], [$result['success'], $result['splitParts']]);
		$this->assertSame([], $this->service(SplitTagService::class)->tagIdsBySplit($this->splitIds($id)));
	}

	public function testTheRuleTesterListsPartsToo(): void {
		$this->receipt([[$this->food, '40.00', 'milk'], [$this->fun, '20.00', 'cinema']]);

		$found = $this->service(ImportRuleService::class)->testUnsavedRule(
			$this->userId, ['version' => 2, 'root' => ['operator' => 'AND', 'conditions' => [$this->condition('description', 'contains', 'milk')]]], 2, []
		);

		$this->assertSame(1, $found['totalMatches']);
		$this->assertSame('milk', $found['matches'][0]['partDescription']);
		$this->assertSame(40.0, $found['matches'][0]['amount']);
	}
}
