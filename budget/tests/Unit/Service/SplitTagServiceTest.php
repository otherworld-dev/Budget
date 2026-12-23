<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\SplitTagMapper;
use OCA\Budget\Db\TagMapper;
use OCA\Budget\Db\TransactionSplit;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\SplitTagService;
use OCA\Budget\Service\TransactionTagService;
use PHPUnit\Framework\TestCase;

/**
 * Which old part a submitted one continues, and what rules leave on a part.
 * The saving itself is covered against a database by SplitPartTagsTest.
 */
class SplitTagServiceTest extends TestCase {
	private function old(int $id, ?int $category, string $amount, ?string $description): TransactionSplit {
		$part = new TransactionSplit();
		$part->setId($id);
		$part->setCategoryId($category);
		$part->setAmount($amount);
		$part->setDescription($description);
		return $part;
	}

	private function new(?int $category, string $amount, ?string $description, mixed $id = null): array {
		return ['id' => $id, 'categoryId' => $category, 'amount' => $amount, 'description' => $description];
	}

	/** @return array<int|string, int> new key => old id */
	private function match(array $old, array $new): array {
		$matches = array_map(static fn (TransactionSplit $p): int => (int)$p->getId(), SplitTagService::matchParts($old, $new));
		ksort($matches);
		return $matches;
	}

	public function testTheSentIdWinsOverEverythingElse(): void {
		$old = [$this->old(1, 5, '10.00', 'a'), $this->old(2, 6, '20.00', 'b')];

		$this->assertSame([0 => 2, 1 => 1], $this->match($old, [$this->new(5, '10.00', 'a', 2), $this->new(6, '20.00', 'b', '1')]));
	}

	public function testAnIdOfAnotherTransactionsPartMatchesNothingByItself(): void {
		$this->assertSame([], $this->match([$this->old(1, 5, '10.00', 'a')], [$this->new(6, '1.00', 'z', 99)]));
	}

	public function testIdenticalPartsPairUpInOrder(): void {
		$old = [$this->old(1, 5, '10.00000000', null), $this->old(2, 5, '10.00000000', null)];

		$this->assertSame([0 => 1, 1 => 2], $this->match($old, [$this->new(5, '10', ''), $this->new(5, '10', null)]));
	}

	/** Two food parts whose amounts both changed: neither can be told from the other. */
	public function testAnAmbiguousPartIsLeftUnmatched(): void {
		$old = [$this->old(1, 5, '10.00', ''), $this->old(2, 5, '20.00', ''), $this->old(3, null, '5.00', 'tip')];

		$this->assertSame([2 => 3], $this->match($old, [$this->new(5, '11.00', ''), $this->new(5, '19.00', ''), $this->new(null, '6.00', 'tip')]));
	}

	public function testRuleTagsSkipWhatTheCategoryRefusesAndWhatTheWholeCarries(): void {
		$tags = $this->createMock(TransactionTagService::class);
		// Tag 9 belongs to another category
		$tags->method('tagsUsableOn')->willReturnCallback(static fn (?int $c, array $ids): array => array_values(array_diff($ids, [9])));
		$service = new SplitTagService($this->createMock(SplitTagMapper::class), $this->createMock(TagMapper::class), $tags, $this->createMock(GranularShareService::class));

		$this->assertSame([1, 2], $service->applyRuleTags([1], 5, 5, [3], [['tagIds' => [2, 3, 9], 'behavior' => 'merge']], 'user1'));
		$this->assertSame([2], $service->applyRuleTags([1], 5, 5, [], [['tagIds' => [2], 'behavior' => 'replace']], 'user1'));
		$this->assertSame([], $service->applyRuleTags([9], 5, 6, [], [], 'user1'), 'moved to another category');
	}
}
