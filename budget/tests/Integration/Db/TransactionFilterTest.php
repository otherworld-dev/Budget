<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Integration\Db;

use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Tests\Integration\IntegrationTestCase;

/**
 * QueryFilterBuilder through findWithFilters(), as real SQL.
 *
 * The category filter reaches split parts through a correlated EXISTS (#359).
 * A join would repeat a transaction once per matching part, and because the
 * same predicate drives both COUNT(t.id) and the paged row query, the total
 * would stop matching the rows the pages actually return.
 */
class TransactionFilterTest extends IntegrationTestCase {
	private TransactionMapper $mapper;
	private int $accountId;
	private int $food;
	private int $fuel;

	protected function setUp(): void {
		parent::setUp();
		$this->mapper = $this->service(TransactionMapper::class);
		$this->accountId = $this->makeAccount()->getId();
		$this->food = $this->makeCategory(['name' => 'Food']);
		$this->fuel = $this->makeCategory(['name' => 'Fuel']);
	}

	public function testCategoryFilterCountMatchesTheRowsAcrossEveryPage(): void {
		$expected = [
			$this->makeTransaction($this->accountId, ['category_id' => $this->food, 'date' => '2026-03-01']),
			$this->makeTransaction($this->accountId, ['category_id' => $this->food, 'date' => '2026-03-02']),
			$this->makeTransaction($this->accountId, ['category_id' => $this->food, 'date' => '2026-03-03']),
			// Two parts in the filtered category: still exactly one row
			$this->makeSplitTransaction($this->accountId, [[$this->food, '2.00'], [$this->food, '3.00']], ['date' => '2026-03-04']),
			$this->makeSplitTransaction($this->accountId, [[$this->food, '4.00'], [$this->fuel, '6.00']], ['date' => '2026-03-05']),
		];
		$this->makeTransaction($this->accountId, ['category_id' => $this->fuel, 'date' => '2026-03-06']);
		$this->makeSplitTransaction($this->accountId, [[$this->fuel, '1.00'], [$this->fuel, '1.00']], ['date' => '2026-03-07']);

		$filters = ['category' => (string)$this->food];
		$seen = [];
		$totals = [];
		for ($offset = 0; $offset < 10; $offset += 2) {
			$page = $this->mapper->findWithFilters($this->userId, $filters, 2, $offset);
			$totals[] = $page['total'];
			foreach ($page['transactions'] as $row) {
				$seen[] = $row['id'];
			}
		}

		$this->assertSame([5], array_values(array_unique($totals)), 'The total must be the same on every page');
		$this->assertCount(5, $seen, 'Pages must return exactly the counted rows');
		$this->assertSame(count($seen), count(array_unique($seen)), 'No transaction may appear twice');
		sort($expected);
		sort($seen);
		$this->assertSame($expected, $seen);
	}

	public function testCategoryListFilterFindsSplitsWithPartsInParentAndChild(): void {
		$child = $this->makeCategory(['name' => 'Takeaway', 'parent_id' => $this->food]);
		$split = $this->makeSplitTransaction($this->accountId, [[$this->food, '2.00'], [$child, '3.00']]);
		$direct = $this->makeTransaction($this->accountId, ['category_id' => $child]);

		$page = $this->mapper->findWithFilters($this->userId, ['category' => $this->food . ',' . $child], 50, 0);

		$this->assertSame(2, $page['total']);
		$ids = array_column($page['transactions'], 'id');
		sort($ids);
		$expected = [$split, $direct];
		sort($expected);
		$this->assertSame($expected, $ids);
	}

	public function testCategoryFilterIgnoresStrayPartsUnderAnExplicitlyUnsplitRow(): void {
		$unsplit = $this->makeTransaction($this->accountId, ['category_id' => $this->fuel, 'is_split' => false]);
		$this->makeSplit($unsplit, $this->food, '3.00');

		$page = $this->mapper->findWithFilters($this->userId, ['category' => (string)$this->food], 50, 0);

		$this->assertSame(0, $page['total']);
		$this->assertSame([], $page['transactions']);
	}

	public function testCategoryFilterKeepsNullFlagSplitParents(): void {
		$legacy = $this->makeSplitTransaction($this->accountId, [[$this->food, '3.00']], ['is_split' => null]);

		$page = $this->mapper->findWithFilters($this->userId, ['category' => (string)$this->food], 50, 0);

		$this->assertSame(1, $page['total']);
		$this->assertSame($legacy, $page['transactions'][0]['id']);
	}

	public function testUncategorisedFilterDoesNotListSplitParents(): void {
		$plain = $this->makeTransaction($this->accountId, ['category_id' => null]);
		$this->makeSplitTransaction($this->accountId, [[$this->food, '3.00']]);
		$this->makeSplitTransaction($this->accountId, [[$this->food, '3.00']], ['is_split' => null]);

		$page = $this->mapper->findWithFilters($this->userId, ['category' => 'uncategorized'], 50, 0);

		$this->assertSame(1, $page['total']);
		$this->assertSame($plain, $page['transactions'][0]['id']);
	}

	/**
	 * Also a portability check: the search used to escape its pattern with
	 * $qb->escapeLikeParameter(), which the query builder only has from
	 * Nextcloud 31, so on 30 (the oldest version info.xml allows) every
	 * transaction search threw. It goes through IDBConnection now, which has
	 * it on every supported version - the stable30 CI legs prove it.
	 */
	public function testSearchFilterMatchesDescriptionRegardlessOfCase(): void {
		$match = $this->makeTransaction($this->accountId, ['description' => 'TESCO Metro 50%']);
		$this->makeTransaction($this->accountId, ['description' => 'Shell garage']);

		$page = $this->mapper->findWithFilters($this->userId, ['search' => 'tesco metro 50%'], 50, 0);

		$this->assertSame(1, $page['total']);
		$this->assertSame($match, $page['transactions'][0]['id']);
	}

	public function testSearchTreatsLikeWildcardsAsLiteralText(): void {
		$match = $this->makeTransaction($this->accountId, ['description' => 'Refund 100% of_fee']);
		$this->makeTransaction($this->accountId, ['description' => 'Refund 1000 offee']);

		$page = $this->mapper->findWithFilters($this->userId, ['search' => '100% of_'], 50, 0);
		$found = $this->mapper->search($this->userId, '100% of_');

		$this->assertSame(1, $page['total']);
		$this->assertSame($match, $page['transactions'][0]['id']);
		$this->assertSame([$match], array_map(static fn ($t) => $t->getId(), $found));
	}

	public function testFiltersNeverReachAnotherUsersTransactions(): void {
		$otherAccount = $this->makeAccount([], $this->newUserId())->getId();
		$this->makeTransaction($otherAccount, ['category_id' => $this->food]);
		$mine = $this->makeTransaction($this->accountId, ['category_id' => $this->food]);

		$page = $this->mapper->findWithFilters($this->userId, ['category' => (string)$this->food], 50, 0);

		$this->assertSame(1, $page['total']);
		$this->assertSame($mine, $page['transactions'][0]['id']);
	}

	/** What the spending report counts between two dates, by category (0 for none). */
	private function slices(array $tagIds = [], bool $includeUntagged = true): array {
		$slices = [];
		foreach ($this->mapper->getSpendingSummary(
			$this->userId, '2026-03-01', '2026-03-31', null, $tagIds, $includeUntagged,
			excludeTransfers: true, includeUncategorized: true
		) as $row) {
			$slices[(int)($row['id'] ?? 0)] = [(float)$row['total'], (int)$row['count']];
		}
		return $slices;
	}

	/** The transactions the list behind a slice holds. */
	private function behindSlice(int $categoryId, array $filters = []): array {
		$page = $this->mapper->findWithFilters($this->userId, $filters + [
			'category' => $categoryId === 0 ? 'uncategorized' : (string)$categoryId,
			'type' => 'debit', 'dateFrom' => '2026-03-01', 'dateTo' => '2026-03-31', 'inReports' => true,
		], 50, 0);
		$ids = array_column($page['transactions'], 'id');
		$this->assertCount($page['total'], $ids);
		sort($ids);
		return $ids;
	}

	public function testTheListBehindAReportSliceHoldsWhatTheSliceCounted(): void {
		$march = ['date' => '2026-03-05'];
		$unreported = $this->makeAccount(['excludedFromReports' => true])->getId();
		$food = $this->makeTransaction($this->accountId, ['category_id' => $this->food, 'amount' => '10.00'] + $march);
		$none = $this->makeTransaction($this->accountId, ['amount' => '15.00'] + $march);
		$split = $this->makeSplitTransaction($this->accountId, [[$this->food, '4.00'], [null, '6.00']], $march);
		foreach ([$this->food, null] as $category) {
			$this->makeTransaction($unreported, ['category_id' => $category, 'amount' => '99.00'] + $march);
			$this->makeTransaction($this->accountId, ['category_id' => $category, 'amount' => '300.00', 'linked_transaction_id' => 999999] + $march);
			$this->makeTransaction($this->accountId, ['category_id' => $category, 'amount' => '50.00', 'pension_contrib_id' => 999999] + $march);
		}

		$this->assertSame([14.0, 2], $this->slices()[$this->food]);
		$this->assertSame([$food, $split], $this->behindSlice($this->food));
		$this->assertSame([21.0, 2], $this->slices()[0]);
		$this->assertSame([$none, $split], $this->behindSlice(0));

		// The list by itself leaves nothing out
		$all = $this->mapper->findWithFilters($this->userId, ['category' => (string)$this->food], 50, 0);
		$this->assertSame(5, $all['total']);
	}

	public function testTheListBehindASliceFollowsTheReportsTags(): void {
		$march = ['date' => '2026-03-05', 'category_id' => $this->food];
		$tag = $this->makeTag(null);
		$other = $this->makeTag(null);
		$tagged = $this->makeTransaction($this->accountId, ['amount' => '10.00'] + $march);
		$this->tagTransaction($tagged, $tag);
		$otherwise = $this->makeTransaction($this->accountId, ['amount' => '20.00'] + $march);
		$this->tagTransaction($otherwise, $other);
		$untagged = $this->makeTransaction($this->accountId, ['amount' => '40.00'] + $march);
		$split = $this->makeSplitTransaction($this->accountId, [[$this->food, '3.00'], [$this->fuel, '5.00']], ['date' => '2026-03-05']);
		$this->tagSplit($this->splitIds($split)[0], $tag);

		$this->assertSame([13.0, 2], $this->slices([$tag], false)[$this->food]);
		$this->assertSame([$tagged, $split], $this->behindSlice($this->food, ['tagIds' => [$tag], 'includeUntagged' => false]));

		$with = $this->slices([$tag], true);
		$this->assertSame([53.0, 3], $with[$this->food]);
		$this->assertSame([$tagged, $untagged, $split], $this->behindSlice($this->food, ['tagIds' => [$tag], 'includeUntagged' => true]));
		$this->assertSame([5.0, 1], $with[$this->fuel], 'the untagged part of the split');
		$this->assertSame([$split], $this->behindSlice($this->fuel, ['tagIds' => [$tag], 'includeUntagged' => true]));
	}

	public function testSpendingByVendorTakesTheTagFilter(): void {
		$tag = $this->makeTag(null);
		$tagged = $this->makeTransaction($this->accountId, ['amount' => '10.00', 'vendor' => 'Shop', 'date' => '2026-03-05']);
		$this->tagTransaction($tagged, $tag);
		$this->makeTransaction($this->accountId, ['amount' => '20.00', 'vendor' => 'Shop', 'date' => '2026-03-05']);
		$split = $this->makeSplitTransaction($this->accountId, [[$this->food, '3.00'], [$this->fuel, '5.00']], ['vendor' => 'Shop', 'date' => '2026-03-05']);
		$this->tagSplit($this->splitIds($split)[0], $tag);
		$reports = $this->service(\OCA\Budget\Db\TransactionReportQueries::class);

		$rows = $reports->getSpendingByVendor($this->userId, null, '2026-03-01', '2026-03-31', 15, null, [$tag], false);

		$this->assertSame([['name' => 'Shop', 'unknown' => false, 'total' => 13.0, 'count' => 2]], $rows);
	}
}
