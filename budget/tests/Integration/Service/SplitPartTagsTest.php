<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Service;

use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Db\TransactionReportQueries;
use OCA\Budget\Db\TransactionTagMapper;
use OCA\Budget\Service\CategoryService;
use OCA\Budget\Service\FactoryResetService;
use OCA\Budget\Service\MigrationService;
use OCA\Budget\Service\SplitTagService;
use OCA\Budget\Service\TransactionService;
use OCA\Budget\Service\TransactionSplitService;
use OCA\Budget\Tests\Integration\FullDataset;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * Tags on the parts of a split transaction (#496, #515): what a save keeps,
 * what a delete takes with it, and what everything that adds up by tag counts.
 */
class SplitPartTagsTest extends IntegrationTestCase {
	use FullDataset;

	private TransactionSplitService $splits;
	private int $account;
	private int $food;
	private int $fun;
	/** Global tags */
	private int $trip;
	private int $car;
	/** A tag of $food's tag set */
	private int $organic;

	protected function setUp(): void {
		parent::setUp();
		$this->splits = $this->service(TransactionSplitService::class);
		$this->account = $this->makeAccount()->getId();
		$this->food = $this->makeCategory();
		$this->fun = $this->makeCategory(['name' => 'Fun']);
		$this->trip = $this->makeTag(null);
		$this->car = $this->makeTag(null);
		$this->organic = $this->makeTag($this->makeTagSet($this->food));
	}

	/** @return array<int, int[]> the tags on a transaction's parts, in the parts' order */
	private function partTags(int $transactionId): array {
		$tags = $this->service(SplitTagService::class)->tagIdsBySplit($this->splitIds($transactionId));
		return array_map(static fn (int $id): array => $tags[$id] ?? [], $this->splitIds($transactionId));
	}

	/** 30 of food, tagged $foodTag, and 20 of fun, tagged $funTag. */
	private function taggedSplit(?int $foodTag, ?int $funTag, array $overrides = []): int {
		$id = $this->makeSplitTransaction($this->account, [[$this->food, '30.00'], [$this->fun, '20.00']], $overrides);
		foreach ([$foodTag, $funTag] as $i => $tag) {
			if ($tag !== null) {
				$this->tagSplit($this->splitIds($id)[$i], $tag);
			}
		}
		return $id;
	}

	private function part(?int $category, string $amount, string $description, array $more = []): array {
		return ['categoryId' => $category, 'amount' => $amount, 'description' => $description] + $more;
	}

	// ===== Saving =====

	public function testAPartIsSavedWithItsTags(): void {
		$id = $this->makeTransaction($this->account, ['amount' => '50.00']);

		$this->splits->splitTransaction($id, $this->userId, [
			$this->part($this->food, '30.00', 'a', ['tagIds' => [$this->organic, $this->trip]]),
			$this->part($this->fun, '20.00', 'b', ['tagIds' => [$this->car]]),
		]);

		$this->assertEqualsCanonicalizing([$this->organic, $this->trip], $this->partTags($id)[0]);
		$this->assertSame([$this->car], $this->partTags($id)[1]);
		$this->assertSame(0, $this->countRows('budget_transaction_tags', ['transaction_id' => $id]));
	}

	public function testATagOfAnotherCategoryOrAnotherUserIsRefusedAndNothingChanges(): void {
		$id = $this->taggedSplit($this->trip, null);
		$theirs = $this->makeTag(null, $this->newUserId());

		foreach ([$this->organic, $theirs, 999999999] as $tag) {
			try {
				$this->splits->splitTransaction($id, $this->userId, [
					$this->part($this->food, '30.00', 'part'),
					$this->part($this->fun, '20.00', 'part', ['tagIds' => [$tag]]),
				]);
				$this->fail('Tag ' . $tag . ' was accepted');
			} catch (\InvalidArgumentException $e) {
				$this->assertSame([[$this->trip], []], $this->partTags($id));
			}
		}
	}

	/** The public API and older clients save parts without a word about tags. */
	public function testAPartSavedWithoutTagIdsKeepsItsTagsWhereItCanBeRecognised(): void {
		$id = $this->taggedSplit($this->organic, $this->trip);

		// Reordered, amounts changed: still the same category and description
		$this->splits->splitTransaction($id, $this->userId, [
			$this->part($this->fun, '10.00', 'part'),
			$this->part($this->food, '35.00', 'part'),
			$this->part(null, '5.00', 'new'),
		]);
		$this->assertSame([[$this->trip], [$this->organic], []], $this->partTags($id));

		// Reworded: the same category and amount
		$this->splits->splitTransaction($id, $this->userId, [
			$this->part($this->fun, '10.00', 'cinema'),
			$this->part($this->food, '40.00', 'eggs'),
		]);
		$this->assertSame([[$this->trip], []], $this->partTags($id), 'neither the amount nor the description of the food part is the same');
	}

	public function testAnIdFollowsThePartToAnotherCategoryAndDropsThatCategorysTags(): void {
		$id = $this->taggedSplit(null, $this->car);
		[$food, $fun] = $this->splitIds($id);
		$this->tagSplit($food, $this->organic);
		$this->tagSplit($food, $this->trip);

		$this->splits->splitTransaction($id, $this->userId, [
			$this->part($this->fun, '30.00', 'moved', ['id' => $food]),
			$this->part($this->fun, '20.00', 'part', ['id' => $fun, 'tagIds' => []]),
		]);

		$this->assertSame([[$this->trip], []], $this->partTags($id));
	}

	public function testEditingOnePartKeepsReplacesOrDropsItsTags(): void {
		$id = $this->taggedSplit($this->organic, null);
		$food = $this->splitIds($id)[0];

		$this->splits->updateSplit($food, $this->userId, ['description' => 'renamed']);
		$this->assertSame([$this->organic], $this->partTags($id)[0]);

		$this->splits->updateSplit($food, $this->userId, ['tagIds' => [$this->organic, $this->car]]);
		$this->assertEqualsCanonicalizing([$this->organic, $this->car], $this->partTags($id)[0]);

		$this->splits->updateSplit($food, $this->userId, ['categoryId' => $this->fun]);
		$this->assertSame([$this->car], $this->partTags($id)[0]);
	}

	/**
	 * Bob writes in Alice's account: he can put on her tags of a category she
	 * shares, not her global ones, and his save doesn't strip those.
	 */
	public function testOnASharedAccountTheOwnersHiddenTagsStayOn(): void {
		$bob = $this->newUserId();
		$now = $this->now();
		$share = $this->insertRow('budget_shares', [
			'owner_user_id' => $this->userId, 'shared_with_user_id' => $bob, 'status' => 'accepted',
			'created_at' => $now, 'updated_at' => $now,
		]);
		foreach ([['account', $this->account], ['category', $this->food], ['category', $this->fun]] as [$type, $entity]) {
			$this->insertRow('budget_share_items', [
				'share_id' => $share, 'entity_type' => $type, 'entity_id' => $entity, 'permission' => 'write',
				'created_at' => $now, 'updated_at' => $now,
			]);
		}
		$id = $this->taggedSplit($this->trip, null);

		$this->splits->splitTransaction($id, $this->userId, [
			$this->part($this->food, '30.00', 'part', ['tagIds' => [$this->organic]]),
			$this->part($this->fun, '20.00', 'part', ['tagIds' => []]),
		], $bob);
		$this->assertEqualsCanonicalizing([$this->organic, $this->trip], $this->partTags($id)[0]);

		foreach ([$this->car, $this->makeTag(null, $bob)] as $tag) {
			try {
				$this->splits->splitTransaction($id, $this->userId, [
					$this->part($this->food, '30.00', 'part'),
					$this->part($this->fun, '20.00', 'part', ['tagIds' => [$tag]]),
				], $bob);
				$this->fail('Tag ' . $tag . ' was accepted');
			} catch (\InvalidArgumentException $e) {
				$this->assertSame([], $this->partTags($id)[1]);
			}
		}
	}

	// ===== Removing =====

	public function testUnsplittingDeletingAndTagDeletionLeaveNoLinksBehind(): void {
		$unsplit = $this->taggedSplit($this->trip, $this->car);
		$this->splits->unsplitTransaction($unsplit, $this->userId);

		$deleted = $this->taggedSplit($this->trip, $this->car);
		$this->service(TransactionService::class)->delete($deleted, $this->userId);

		$kept = $this->taggedSplit($this->trip, $this->car);
		$this->service(TransactionTagMapper::class)->deleteByTag($this->car);

		$this->assertSame([[$this->trip], []], $this->partTags($kept));
		$this->assertSame([], $this->danglingReferences());
	}

	public function testDeletingACategoryTakesItsTagsOffTheParts(): void {
		$id = $this->taggedSplit($this->organic, $this->car);

		$this->service(CategoryService::class)->delete($this->food, $this->userId);

		$this->assertSame([[], [$this->car]], $this->partTags($id));
		$this->assertSame([], $this->danglingReferences());
	}

	public function testABackupBringsThePartsTagsBackAndAResetClearsThem(): void {
		$this->taggedSplit($this->organic, $this->car, ['description' => 'Market']);
		$migration = $this->service(MigrationService::class);

		$migration->importAll($this->userId, $migration->exportAll($this->userId)['content']);

		$names = $this->db()->executeQuery(
			'SELECT s.amount, tg.tag_set_id FROM *PREFIX*budget_split_tags st'
			. ' INNER JOIN *PREFIX*budget_tx_splits s ON s.id = st.split_id'
			. ' INNER JOIN *PREFIX*budget_tags tg ON tg.id = st.tag_id WHERE tg.user_id = ? ORDER BY s.amount',
			[$this->userId]
		)->fetchAll();
		$this->assertCount(2, $names);
		$this->assertNull($names[0]['tag_set_id'], 'the global tag is on the part of 20');
		$this->assertNotNull($names[1]['tag_set_id'], 'the tag of the set is on the part of 30');
		$this->assertSame([], $this->danglingReferences());

		$this->service(FactoryResetService::class)->executeFactoryReset($this->userId);
		$this->assertSame([], $this->danglingReferences());
	}

	// ===== Adding up =====

	/** #496: 500 moved to savings, 300 for one goal and 200 for the other. */
	public function testAGoalCountsThePartsCarryingItsTag(): void {
		$savings = $this->makeAccount(['name' => 'Savings', 'type' => 'savings'])->getId();
		$transfer = $this->makeSplitTransaction($savings, [[null, '300.00'], [null, '200.00']], ['type' => 'credit']);
		$this->tagSplit($this->splitIds($transfer)[0], $this->trip);
		$this->tagSplit($this->splitIds($transfer)[1], $this->car);
		$tags = $this->service(TransactionTagMapper::class);

		$this->assertEquals([$this->trip => 300.0, $this->car => 200.0], $tags->sumTransactionAmountsByTags([$this->trip, $this->car], $this->userId));
		$this->assertSame(200.0, $tags->sumTransactionAmountsByTag($this->car, $this->userId, $savings));

		// The whole transaction carries it too: whole, and once
		$this->tagTransaction($transfer, $this->trip);
		$this->assertSame(500.0, $tags->sumTransactionAmountsByTag($this->trip, $this->userId));
	}

	/** Both legs tagged, one of them on a part: the savings leg counts, as ever. */
	public function testATransferTaggedOnAPartOfOneLegCountsOnTheSavingsSide(): void {
		$savings = $this->makeAccount(['name' => 'Savings', 'type' => 'savings'])->getId();
		$in = $this->makeSplitTransaction($savings, [[null, '300.00'], [null, '200.00']], ['type' => 'credit']);
		$out = $this->makeTransaction($this->account, ['amount' => '500.00', 'linked_transaction_id' => $in]);
		$this->db()->executeStatement('UPDATE *PREFIX*budget_transactions SET linked_transaction_id = ? WHERE id = ?', [$out, $in]);
		$this->tagSplit($this->splitIds($in)[0], $this->trip);
		$this->tagTransaction($out, $this->trip);

		$this->assertSame(300.0, $this->service(TransactionTagMapper::class)->sumTransactionAmountsByTag($this->trip, $this->userId));
	}

	public function testTagReportsCountThePartAndAWholeTagOnce(): void {
		$set = (int)$this->fetchRow('budget_tags', $this->organic)['tag_set_id'];
		$local = $this->makeTag($set);
		$whole = $this->taggedSplit($this->organic, null);
		$this->tagTransaction($whole, $this->organic);
		$this->taggedSplit($local, null);
		$reports = $this->service(TransactionReportQueries::class);
		$totals = static fn (array $rows): array => array_column($rows, 'total', 'tagId');

		$this->assertEquals(
			[$this->organic => 50.0, $local => 30.0],
			$totals($reports->getSpendingByTag($this->userId, $set, '2026-03-01', '2026-03-31'))
		);
		$this->assertEquals(
			[$this->organic => 30.0, $local => 30.0],
			$totals($reports->getTagDimensionsForCategory($this->userId, $this->food, '2026-03-01', '2026-03-31')[0]['tags'])
		);
		$this->assertEquals(
			[$this->organic => 50.0, $local => 30.0],
			$totals($reports->getTagTrendByMonth($this->userId, [$this->organic, $local], '2026-03-01', '2026-03-31'))
		);
	}

	public function testTagCombinationsKeepTaggedPartsApart(): void {
		$set = (int)$this->fetchRow('budget_tags', $this->organic)['tag_set_id'];
		$other = $this->makeTag($this->makeTagSet($this->food));
		// The whole carries $trip and $other; the food part organic on top
		$id = $this->taggedSplit($this->organic, null);
		$this->tagTransaction($id, $this->trip);
		$this->tagTransaction($id, $other);
		$reports = $this->service(TransactionReportQueries::class);

		$combinations = [];
		foreach ($reports->getSpendingByTagCombination($this->userId, '2026-03-01', '2026-03-31') as $row) {
			$combinations[count($row['tagIds'])] = [$row['total'], $row['count']];
		}
		$this->assertEquals([3 => [30.0, 1], 2 => [20.0, 1]], $combinations);

		$otherSet = (int)$this->fetchRow('budget_tags', $other)['tag_set_id'];
		$cells = $reports->getTagCrossTabulation($this->userId, $set, $otherSet, '2026-03-01', '2026-03-31')['data'];
		$this->assertCount(1, $cells);
		$this->assertSame(30.0, $cells[0]['total']);
	}

	/** Every report behind the tag filter gives the same money for the same tags. */
	public function testATagFilteredReportCountsTheMatchingPartsEverywhere(): void {
		$this->taggedSplit($this->trip, $this->car);
		$this->taggedSplit($this->trip, null);
		$this->tagTransaction($this->makeTransaction($this->account, ['amount' => '7.00', 'category_id' => $this->fun]), $this->trip);
		$this->makeTransaction($this->account, ['amount' => '1.00', 'category_id' => $this->fun]);
		$wholeToo = $this->taggedSplit(null, $this->car);
		$this->tagTransaction($wholeToo, $this->trip);

		// 30 + 30 + 7 + 50; untagged adds the 20 of the second split and the 1
		foreach ([[false, 117.0], [true, 138.0]] as [$includeUntagged, $expected]) {
			$transactions = $this->service(TransactionMapper::class);
			$spending = $transactions->getSpendingSummary($this->userId, '2026-03-01', '2026-03-31', null, [$this->trip], $includeUntagged);
			$this->assertEqualsWithDelta($expected, array_sum(array_column($spending, 'total')), 0.001);

			$accounts = $transactions->getAccountSummaries($this->userId, '2026-03-01', '2026-03-31', [$this->trip], $includeUntagged);
			$this->assertEqualsWithDelta($expected, $accounts[$this->account]['expenses'], 0.001);
			$this->assertSame($includeUntagged ? 5 : 4, $accounts[$this->account]['count']);

			$flow = $this->service(TransactionReportQueries::class)->getCashFlowByMonth($this->userId, null, '2026-03-01', '2026-03-31', [$this->trip], $includeUntagged);
			$this->assertEqualsWithDelta($expected, $flow[0]['expenses'], 0.001);
		}
	}

	/** A split whose parts all carry other tags is neither chosen nor untagged. */
	public function testASplitTaggedOtherwiseOnEveryPartIsLeftOut(): void {
		$this->taggedSplit($this->car, $this->car);

		$this->assertSame([], $this->service(TransactionMapper::class)
			->getAccountSummaries($this->userId, '2026-03-01', '2026-03-31', [$this->trip], true));
	}

	// ===== Finding =====

	public function testTheListFindsASplitByAPartsTagAndShowsItsShare(): void {
		$byPart = $this->taggedSplit($this->trip, $this->car);
		$byWhole = $this->taggedSplit($this->car, $this->car);
		$this->tagTransaction($byWhole, $this->trip);
		$this->makeTransaction($this->account);
		$list = fn (array $filters): array => $this->service(TransactionService::class)
			->findWithFilters($this->userId, $filters + ['tagIds' => [$this->trip]], 50, 0);

		$result = $list([]);
		$rows = array_column($result['transactions'], null, 'id');
		$this->assertSame(2, (int)$result['total']);
		$this->assertEqualsCanonicalizing([$byPart, $byWhole], array_keys($rows));
		$this->assertSame(30.0, $rows[$byPart]['matchedSplitAmount']);
		$this->assertSame([true, false], array_column($rows[$byPart]['splitCategories'], 'matched'));
		$this->assertArrayNotHasKey('matchedSplitAmount', $rows[$byWhole]);

		// The tag and the category have to meet on one part
		$this->assertSame([$byWhole], array_column($list(['category' => (string)$this->fun])['transactions'], 'id'));
		// The public API's list is as it was
		$this->assertSame([$byWhole], array_column($list(['tagsOnParts' => false])['transactions'], 'id'));
	}

	/** The bank's row takes a booked payment's place: its parts take the tags of the same parts. */
	public function testReplacingABookedRowKeepsTheTagsOnItsParts(): void {
		$booked = $this->taggedSplit($this->organic, $this->trip);
		$bank = $this->taggedSplit(null, $this->trip);
		$transactions = $this->service(\OCA\Budget\Service\TransactionService::class);

		$transactions->replaceBookedRow($transactions->findTransaction($booked), $transactions->findTransaction($bank));

		$this->assertSame([[$this->organic], [$this->trip]], $this->partTags($bank));
		$this->assertNull($transactions->findTransaction($booked));
	}

	/** The tag filter finds a split by its parts, so removing the tag in bulk takes it off them too. */
	public function testBulkRemovalReachesTheParts(): void {
		$id = $this->taggedSplit($this->trip, $this->car);
		$other = $this->taggedSplit($this->trip, null);

		$this->service(\OCA\Budget\Service\TransactionTagService::class)->bulkUpdateTags($this->userId, [$id], [], [$this->trip]);

		$this->assertSame([[], [$this->car]], $this->partTags($id));
		$this->assertSame([[$this->trip], []], $this->partTags($other));
	}
}
