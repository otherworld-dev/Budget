<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\EnvelopeMove;
use OCA\Budget\Db\EnvelopeMoveMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Db\TransactionSplitMapper;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCA\Budget\Service\BudgetCarryoverService;
use OCA\Budget\Service\CurrencyConversionService;
use OCA\Budget\Service\EnvelopeMoveService;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\RecurringBudgetService;
use OCA\Budget\Service\SettingService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;
use PHPUnit\Framework\TestCase;

/**
 * Money moved between envelopes (#495), with the real carryover on top of
 * mocked queries, so the ledger and what it does to the envelopes are
 * tested together.
 */
class EnvelopeMoveServiceTest extends TestCase {
	private EnvelopeMoveService $service;
	private BudgetCarryoverService $carryover;

	/** @var EnvelopeMove[] the table */
	private array $moves = [];
	/** @var Category[] */
	private array $categories = [];
	/** @var array<int, array<string, float>> */
	private array $spending = [];
	/** @var int[] ids bob was given Full control of */
	private array $managed = [];
	/** @var int[] ids shared with bob at all */
	private array $sharedWithBob = [];

	protected function setUp(): void {
		$mapper = $this->createMock(EnvelopeMoveMapper::class);
		$mapper->method('findAll')->willReturnCallback(function (string $userId): array {
			$rows = array_values(array_filter($this->moves, static fn (EnvelopeMove $m): bool => $m->getUserId() === $userId));
			usort($rows, static fn (EnvelopeMove $a, EnvelopeMove $b): int => [$b->getMonth(), $b->getId()] <=> [$a->getMonth(), $a->getId()]);
			return $rows;
		});
		$mapper->method('findById')->willReturnCallback(fn (int $id): EnvelopeMove => $this->moves[$id] ?? throw new DoesNotExistException(''));
		$mapper->method('insert')->willReturnCallback(function (EnvelopeMove $move): EnvelopeMove {
			$move->setId(count($this->moves) + 1);
			return $this->moves[$move->getId()] = $move;
		});
		$mapper->method('update')->willReturnArgument(0);
		$mapper->method('delete')->willReturnCallback(function (EnvelopeMove $move): EnvelopeMove {
			unset($this->moves[$move->getId()]);
			return $move;
		});

		$categoryMapper = $this->createMock(CategoryMapper::class);
		$categoryMapper->method('findAll')->willReturnCallback(fn (string $userId): array => $userId === 'alice' ? $this->categories : []);
		$transactions = $this->createMock(TransactionMapper::class);
		$transactions->method('getCategorySpendingByBucketBatch')->willReturnCallback(fn (): array => $this->spending);

		$this->carryover = new BudgetCarryoverService(
			$categoryMapper,
			$this->createMock(BudgetSnapshotMapper::class),
			$transactions,
			$this->createMock(TransactionSplitMapper::class),
			$this->createMock(RecurringBudgetService::class),
			$this->createMock(SettingService::class),
			moveMapper: $mapper,
		);

		$shares = $this->createMock(GranularShareService::class);
		$shares->method('getVisibleAccountIds')->willReturn([1]);
		$shares->method('ownerDisplayName')->willReturn('Alice');
		$shares->method('resolveOwner')->willReturnCallback(fn (string $user, string $type, int $id): ?string => match (true) {
			$id === 99 => $user === 'bob' ? 'bob' : null,
			$user === 'alice' || in_array($id, $this->sharedWithBob, true) => 'alice',
			default => null,
		});
		$shares->method('canManage')->willReturnCallback(fn (string $user, string $type, int $id): bool => $user === 'alice' || in_array($id, $this->managed, true));
		$shares->method('getSharedCategories')->willReturnCallback(fn (string $user): array => $user !== 'bob' ? []
			: array_map(static fn (int $id): array => ['id' => $id, 'userId' => 'alice'], $this->sharedWithBob));

		$currency = $this->createMock(CurrencyConversionService::class);
		$currency->method('getBaseCurrency')->willReturn('GBP');
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnArgument(0);

		$this->service = new EnvelopeMoveService($mapper, $categoryMapper, $this->carryover, $shares, $currency, $l);

		$this->categories = [
			$this->category(1, ['budgetAmount' => 100.0]),
			$this->category(2, ['budgetAmount' => 50.0]),
			$this->category(3, ['parentId' => 1, 'budgetRollover' => false, 'rolloverStart' => null]),
			$this->category(4, ['budgetAmount' => 20.0]),
		];
	}

	private function category(int $id, array $overrides): Category {
		$category = new Category();
		$values = $overrides + ['id' => $id, 'name' => 'Cat ' . $id, 'type' => 'expense', 'budgetAmount' => 0.0,
			'budgetPeriod' => 'monthly', 'budgetRollover' => true, 'rolloverStart' => '2026-03'];
		foreach ($values as $key => $value) {
			$category->{'set' . ucfirst($key)}($value);
		}
		return $category;
	}

	private function carried(string $month): array {
		return $this->carryover->getCarryovers('alice', $month, $this->categories);
	}

	private function left(string $month): array {
		return $this->carryover->envelopeBalances('alice', $month, $this->categories);
	}

	public function testAMoveCountsInItsMonthAndCarriesOn(): void {
		$this->spending = [1 => ['2026-03' => 60.0]];
		$before = $this->carried('2026-05');

		$this->service->create('alice', 1, 2, 30.0, '2026-04', ' Bigger shop ');

		$this->assertSame(['Bigger shop', '2026-04'], [$this->moves[1]->getNote(), $this->moves[1]->getMonth()]);
		// March is untouched, April holds the move, May carries it on
		$this->assertSame(40.0, $this->left('2026-03')[1]);
		$this->assertSame(10.0, $this->carried('2026-04')[1]);
		$this->assertSame(80.0, $this->carried('2026-04')[2]);
		$this->assertSame($before[1] - 30.0, $this->carried('2026-05')[1]);
		$this->assertSame($before[2] + 30.0, $this->carried('2026-05')[2]);
		// Nothing gained or lost overall
		$this->assertSame(array_sum($before), array_sum($this->carried('2026-05')));
	}

	public function testMoneyCanMoveInTheEnvelopesFirstMonth(): void {
		$this->service->create('alice', 1, 2, 25.5, '2026-03');

		$this->assertSame(-25.5, $this->carried('2026-03')[1]);
		$this->assertSame(25.5, $this->carried('2026-03')[2]);
		$this->assertSame([1 => -25.5, 2 => 25.5], $this->carryover->movedIn('alice', '2026-03'));
	}

	public function testSpendingOfAWholeBranchComesOutOfItsEnvelope(): void {
		$this->spending = [3 => ['2026-03' => 45.0]];

		$left = $this->left('2026-03');

		$this->assertSame(55.0, $left[1]);
		$this->assertArrayNotHasKey(3, $left, 'the subcategory sits in its parent\'s envelope');
	}

	public function testMovingMoreThanIsLeftIsAllowed(): void {
		$this->service->create('alice', 2, 1, 80.0, '2026-03');

		$this->assertSame(-30.0, $this->left('2026-03')[2]);
	}

	/** @dataProvider refusedMoves */
	public function testRefuses(int $from, int $to, float $amount, string $month): void {
		$this->expectException(\InvalidArgumentException::class);
		$this->service->create('alice', $from, $to, $amount, $month);
	}

	public static function refusedMoves(): array {
		return [
			'same envelope' => [1, 1, 10.0, '2026-03'],
			'inside a parent\'s envelope' => [1, 3, 10.0, '2026-03'],
			'before the envelope started' => [1, 2, 10.0, '2026-02'],
			'nothing' => [1, 2, 0.0, '2026-03'],
			'negative' => [1, 2, -5.0, '2026-03'],
			'rounds to nothing' => [1, 2, 0.001, '2026-03'],
			'not a number' => [1, 2, NAN, '2026-03'],
			'someone else\'s category' => [1, 99, 10.0, '2026-03'],
		];
	}

	public function testDeletingPutsTheMoneyBack(): void {
		$before = $this->carried('2026-06');
		$this->service->create('alice', 1, 2, 30.0, '2026-04');
		$this->service->delete('alice', 1);

		$this->assertSame($before, $this->carried('2026-06'));
	}

	public function testDeletingACategoryReturnsWhatItWasGiven(): void {
		$this->service->create('alice', 1, 2, 30.0, '2026-04');
		$before = $this->carried('2026-06')[1];

		$this->service->releaseCategory(2, 'alice');

		$this->assertSame([], $this->moves);
		$this->assertSame($before + 30.0, $this->carried('2026-06')[1]);
	}

	public function testDeletingACategoryKeepsWhatItPassedOn(): void {
		$this->service->create('alice', 1, 2, 30.0, '2026-04');
		$this->service->create('alice', 2, 4, 10.0, '2026-05');
		$carriedBefore = $this->carried('2026-06');

		$this->service->releaseCategory(2, 'alice');

		$after = $this->carried('2026-06');
		$this->assertSame($carriedBefore[4], $after[4], 'the 10 stays where it went');
		$this->assertSame($carriedBefore[1] + 20.0, $after[1], 'the other 20 goes back');
		$this->assertNull($this->moves[1]->getToCategoryId());
		$this->assertNull($this->moves[2]->getFromCategoryId());
	}

	public function testASwitchedOffEnvelopeIsMarkedAsNotCounted(): void {
		$this->service->create('alice', 1, 2, 30.0, '2026-04');
		$given = $this->carried('2026-05')[2];
		$this->categories[0]->setBudgetRollover(false);
		$this->categories[0]->setRolloverStart(null);

		$move = $this->service->overview('alice', '2026-05')['moves'][0];

		$this->assertFalse($move['fromCounts']);
		$this->assertTrue($move['toCounts']);
		$this->assertSame($given, $this->carried('2026-05')[2]);
	}

	public function testARecipientNeedsFullControlOfBothSides(): void {
		$this->sharedWithBob = [1, 2];
		$this->managed = [1];
		try {
			$this->service->create('bob', 1, 2, 5.0, '2026-03');
			$this->fail('Expected the move to be refused');
		} catch (ReadOnlyShareException) {
		}
		$this->managed = [1, 2];
		$this->service->create('bob', 1, 2, 5.0, '2026-03');
		$this->assertSame('alice', $this->moves[1]->getUserId());
	}

	public function testARecipientDoesNotSeeTheNameOfAnUnsharedSide(): void {
		$this->service->create('alice', 1, 2, 5.0, '2026-03', 'for Cat 2');
		$this->service->create('alice', 2, 4, 5.0, '2026-03');
		$this->sharedWithBob = $this->managed = [1];

		$overview = $this->service->overview('bob', '2026-03');

		$this->assertCount(1, $overview['moves']);
		$this->assertTrue($overview['moves'][0]['toHidden']);
		$this->assertNull($overview['moves'][0]['toName']);
		$this->assertNull($overview['moves'][0]['toCategoryId']);
		$this->assertNull($overview['moves'][0]['note'], 'a note can name the hidden category');
		$this->assertStringNotContainsString('Cat 2', json_encode($overview));
		$this->assertFalse($overview['moves'][0]['canDelete']);
		$this->assertSame([1], array_column($overview['envelopes'], 'categoryId'));
		$this->expectException(ReadOnlyShareException::class);
		$this->service->delete('bob', 1);
	}

	public function testANoteStaysHiddenOnceTheUnsharedSideIsDeleted(): void {
		// 1 passes its money on, so the first move outlives category 1's end
		$this->service->create('alice', 4, 1, 30.0, '2026-03', 'for Cat 1');
		$this->service->create('alice', 1, 2, 30.0, '2026-03', 'from Cat 1');
		$this->sharedWithBob = [2, 4];
		$this->service->releaseCategory(1, 'alice');

		$bobs = $this->service->overview('bob', '2026-03')['moves'];
		$this->assertCount(2, $bobs);
		$this->assertSame([null, null], array_column($bobs, 'note'));
		$this->assertSame(['from Cat 1', 'for Cat 1'], array_column($this->service->overview('alice', '2026-03')['moves'], 'note'));
	}

	public function testARecipientOfBothSidesReadsTheNote(): void {
		$this->service->create('alice', 1, 2, 5.0, '2026-03', 'for Cat 2');
		$this->sharedWithBob = [1, 2];

		$this->assertSame('for Cat 2', $this->service->overview('bob', '2026-03')['moves'][0]['note']);
	}

	public function testKnowsWhichCategoriesHaveMoves(): void {
		$this->service->create('alice', 1, 2, 5.0, '2026-03');

		$this->assertTrue($this->service->hasMoves(1, 'alice'));
		$this->assertTrue($this->service->hasMoves(2, 'alice'));
		$this->assertFalse($this->service->hasMoves(4, 'alice'));
	}

	public function testAStrangerCannotDelete(): void {
		$this->service->create('alice', 1, 2, 5.0, '2026-03');
		$this->expectException(DoesNotExistException::class);
		$this->service->delete('bob', 1);
	}
}
