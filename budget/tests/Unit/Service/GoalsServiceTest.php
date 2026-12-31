<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service;

use OCA\Budget\Db\SavingsGoal;
use OCA\Budget\Db\SavingsGoalMapper;
use OCA\Budget\Db\TransactionTagMapper;
use OCA\Budget\Service\GoalsService;
use OCA\Budget\Service\UserClock;
use OCP\AppFramework\Db\DoesNotExistException;
use PHPUnit\Framework\TestCase;

class GoalsServiceTest extends TestCase {
	private SavingsGoalMapper $mapper;
	private TransactionTagMapper $transactionTagMapper;
	private GoalsService $service;

	protected function setUp(): void {
		$this->mapper = $this->createMock(SavingsGoalMapper::class);
		$this->transactionTagMapper = $this->createMock(TransactionTagMapper::class);
		$this->service = new GoalsService($this->mapper, $this->transactionTagMapper);
	}

	private function makeGoal(array $overrides = []): SavingsGoal {
		$g = new SavingsGoal();
		$g->setId($overrides['id'] ?? 1);
		$g->setUserId($overrides['userId'] ?? 'user1');
		$g->setName($overrides['name'] ?? 'Emergency Fund');
		$g->setTargetAmount($overrides['targetAmount'] ?? 5000.0);
		$g->setCurrentAmount($overrides['currentAmount'] ?? 1000.0);
		$g->setTargetMonths($overrides['targetMonths'] ?? null);
		$g->setDescription($overrides['description'] ?? null);
		$g->setTargetDate($overrides['targetDate'] ?? null);
		$g->setTagId($overrides['tagId'] ?? null);
		$g->setAccountId($overrides['accountId'] ?? null);
		return $g;
	}

	/**
	 * A tag-linked goal with a linked account counts the tagged money going
	 * in and out of that account: a tagged transfer puts its tag on both
	 * legs, and summed over every account each payment came to nothing.
	 */
	public function testATagLinkedGoalWithALinkedAccountCountsThatAccountOnly(): void {
		$this->mapper->method('findAll')->willReturn([
			$this->makeGoal(['id' => 1, 'tagId' => 5, 'accountId' => 7]),
			$this->makeGoal(['id' => 2, 'tagId' => 6]),
		]);
		$this->transactionTagMapper->method('sumTransactionAmountsByTag')
			->with(5, 'user1', 7)->willReturn(300.0);
		$this->transactionTagMapper->method('sumTransactionAmountsByTags')
			->with([6], 'user1')->willReturn([6 => 40.0]);

		$goals = $this->service->findAll('user1');

		$this->assertSame([300.0, 40.0], [$goals[0]->getCurrentAmount(), $goals[1]->getCurrentAmount()]);
	}

	public function testFindingOneGoalCountsItsLinkedAccount(): void {
		$this->mapper->method('find')->willReturn($this->makeGoal(['tagId' => 5, 'accountId' => 7]));
		$this->transactionTagMapper->expects($this->once())->method('sumTransactionAmountsByTag')
			->with(5, 'user1', 7)->willReturn(300.0);

		$this->assertSame(300.0, $this->service->find(1, 'user1')->getCurrentAmount());
	}

	// ── findAll ─────────────────────────────────────────────────────

	public function testFindAllReturnsGoals(): void {
		$goals = [$this->makeGoal(), $this->makeGoal(['id' => 2, 'name' => 'Vacation'])];
		$this->mapper->method('findAll')->with('user1')->willReturn($goals);

		$result = $this->service->findAll('user1');

		$this->assertCount(2, $result);
	}

	public function testFindAllEnrichesTagLinkedGoals(): void {
		$goals = [
			$this->makeGoal(['id' => 1, 'tagId' => 5, 'currentAmount' => 0]),
			$this->makeGoal(['id' => 2, 'name' => 'Manual', 'currentAmount' => 500]),
		];
		$this->mapper->method('findAll')->willReturn($goals);
		$this->transactionTagMapper->method('sumTransactionAmountsByTags')
			->with([5], 'user1')
			->willReturn([5 => 1234.56]);

		$result = $this->service->findAll('user1');

		$this->assertEquals(1234.56, $result[0]->getCurrentAmount());
		$this->assertEquals(500.0, $result[1]->getCurrentAmount()); // Not tag-linked
	}

	public function testFindAllSkipsBatchWhenNoTaggedGoals(): void {
		$this->mapper->method('findAll')->willReturn([$this->makeGoal()]);
		$this->transactionTagMapper->expects($this->never())
			->method('sumTransactionAmountsByTags');

		$this->service->findAll('user1');
	}

	// ── find ────────────────────────────────────────────────────────

	public function testFindReturnsGoal(): void {
		$goal = $this->makeGoal();
		$this->mapper->method('find')->with(1, 'user1')->willReturn($goal);

		$result = $this->service->find(1, 'user1');

		$this->assertSame('Emergency Fund', $result->getName());
	}

	public function testFindEnrichesTagLinkedGoal(): void {
		$goal = $this->makeGoal(['tagId' => 5]);
		$this->mapper->method('find')->willReturn($goal);
		$this->transactionTagMapper->method('sumTransactionAmountsByTag')
			->with(5, 'user1')
			->willReturn(750.0);

		$result = $this->service->find(1, 'user1');

		$this->assertEquals(750.0, $result->getCurrentAmount());
	}

	public function testFindThrowsNotFound(): void {
		$this->mapper->method('find')
			->willThrowException(new DoesNotExistException(''));

		$this->expectException(DoesNotExistException::class);
		$this->service->find(999, 'user1');
	}

	// ── findShared ──────────────────────────────────────────────────

	public function testFindSharedReturnsEmptyForNoIds(): void {
		$this->mapper->expects($this->never())->method('findByIds');

		$this->assertSame([], $this->service->findShared([]));
	}

	public function testFindSharedFlagsAndSerializes(): void {
		$goal = $this->makeGoal(['id' => 9, 'userId' => 'owner2', 'name' => 'Shared']);
		$this->mapper->method('findByIds')->with([9])->willReturn([$goal]);

		$result = $this->service->findShared([9]);

		$this->assertCount(1, $result);
		$this->assertTrue($result[0]['_shared']);
		$this->assertSame('Shared', $result[0]['name']);
		$this->assertSame('owner2', $result[0]['userId']);
	}

	public function testFindSharedEnrichesTagGoalAgainstOwner(): void {
		$goal = $this->makeGoal(['id' => 9, 'userId' => 'owner2', 'tagId' => 5, 'currentAmount' => 0]);
		$this->mapper->method('findByIds')->willReturn([$goal]);
		// Tag sum must be scoped to the goal's OWNER, not the viewer.
		$this->transactionTagMapper->expects($this->once())
			->method('sumTransactionAmountsByTag')
			->with(5, 'owner2')
			->willReturn(321.0);

		$result = $this->service->findShared([9]);

		$this->assertEquals(321.0, $result[0]['currentAmount']);
	}

	// ── create ──────────────────────────────────────────────────────

	public function testCreateBasicGoal(): void {
		$this->mapper->expects($this->once())
			->method('insert')
			->willReturnCallback(function (SavingsGoal $g) {
				$this->assertSame('user1', $g->getUserId());
				$this->assertSame('Vacation', $g->getName());
				$this->assertEquals(3000.0, $g->getTargetAmount());
				$this->assertEquals(0.0, $g->getCurrentAmount());
				$g->setId(1);
				return $g;
			});

		$result = $this->service->create('user1', 'Vacation', 3000.0);
		$this->assertSame('Vacation', $result->getName());
	}

	public function testCreateWithTagIdSetsCurrentAmountToZero(): void {
		$this->mapper->method('insert')
			->willReturnCallback(function (SavingsGoal $g) {
				$this->assertEquals(0.0, $g->getCurrentAmount()); // Tag-linked → forced to 0
				$this->assertSame(5, $g->getTagId());
				$g->setId(1);
				return $g;
			});
		$this->transactionTagMapper->method('sumTransactionAmountsByTag')->willReturn(0.0);

		$this->service->create('user1', 'Tagged', 5000.0, null, 1000.0, null, null, 5);
	}

	public function testCreateWithAllParams(): void {
		$this->mapper->method('insert')
			->willReturnCallback(function (SavingsGoal $g) {
				$this->assertSame(12, $g->getTargetMonths());
				$this->assertSame('Beach trip', $g->getDescription());
				$this->assertSame('2026-12-01', $g->getTargetDate());
				$this->assertNotNull($g->getCreatedAt());
				$g->setId(1);
				return $g;
			});

		$this->service->create('user1', 'Vacation', 3000.0, 12, 500.0, 'Beach trip', '2026-12-01');
	}

	// ── update ──────────────────────────────────────────────────────

	public function testUpdateName(): void {
		$goal = $this->makeGoal();
		$this->mapper->method('find')->with(1, 'user1')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$result = $this->service->update(1, 'user1', 'New Name');

		$this->assertSame('New Name', $result->getName());
	}

	public function testUpdateOnlyChangesProvidedFields(): void {
		$goal = $this->makeGoal(['targetAmount' => 5000.0, 'currentAmount' => 1000.0]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$result = $this->service->update(1, 'user1', null, 8000.0);

		$this->assertEquals(8000.0, $result->getTargetAmount());
		$this->assertSame('Emergency Fund', $result->getName()); // Unchanged
	}

	public function testUpdateTakesTheDateAndNotesOffWhenAsked(): void {
		$goal = $this->makeGoal();
		$goal->setDescription('For a rainy day');
		$goal->setTargetDate('2027-01-01');
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$this->service->update(1, 'user1', 'New name');
		$this->assertSame('For a rainy day', $goal->getDescription(), 'not sent, so left alone');
		$this->assertSame('2027-01-01', $goal->getTargetDate());

		$this->service->update(1, 'user1', clearDescription: true, clearTargetDate: true);
		$this->assertNull($goal->getDescription());
		$this->assertNull($goal->getTargetDate());
	}

	public function testUpdateTagIdWhenFlagSet(): void {
		$goal = $this->makeGoal();
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$result = $this->service->update(1, 'user1', null, null, null, null, null, null, 5, true);

		$this->assertSame(5, $result->getTagId());
	}

	public function testUpdateTagIdNotSetWhenFlagFalse(): void {
		$goal = $this->makeGoal(['tagId' => 3]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$result = $this->service->update(1, 'user1', null, null, null, null, null, null, 5, false);

		$this->assertSame(3, $result->getTagId()); // Unchanged
	}

	public function testUpdateIgnoresCurrentAmountForTagLinkedGoal(): void {
		$goal = $this->makeGoal(['tagId' => 5, 'currentAmount' => 100.0]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);
		$this->transactionTagMapper->method('sumTransactionAmountsByTag')->willReturn(100.0);

		$result = $this->service->update(1, 'user1', null, null, null, 9999.0);

		// currentAmount should NOT be updated for tag-linked goals
		$this->assertEquals(100.0, $result->getCurrentAmount());
	}

	public function testUpdateCurrentAmountForNonTagGoal(): void {
		$goal = $this->makeGoal(['tagId' => null, 'currentAmount' => 100.0]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$result = $this->service->update(1, 'user1', null, null, null, 2000.0);

		$this->assertEquals(2000.0, $result->getCurrentAmount());
	}

	// ── delete ──────────────────────────────────────────────────────

	public function testDeleteFindsAndDeletes(): void {
		$goal = $this->makeGoal();
		$this->mapper->method('find')->with(1, 'user1')->willReturn($goal);
		$this->mapper->expects($this->once())->method('delete')->with($goal);

		$this->service->delete(1, 'user1');
	}

	public function testDeleteThrowsNotFound(): void {
		$this->mapper->method('find')
			->willThrowException(new DoesNotExistException(''));

		$this->expectException(DoesNotExistException::class);
		$this->service->delete(999, 'user1');
	}

	// ── getProgress ─────────────────────────────────────────────────

	public function testGetProgressBasic(): void {
		$goal = $this->makeGoal(['targetAmount' => 5000.0, 'currentAmount' => 2500.0]);
		$this->mapper->method('find')->willReturn($goal);

		$progress = $this->service->getProgress(1, 'user1');

		$this->assertSame(1, $progress['goalId']);
		$this->assertEquals(50.0, $progress['percentage']);
		$this->assertEquals(2500.0, $progress['remaining']);
		$this->assertTrue($progress['onTrack']);
	}

	public function testGetProgressCompletedGoal(): void {
		$goal = $this->makeGoal(['targetAmount' => 5000.0, 'currentAmount' => 5000.0]);
		$this->mapper->method('find')->willReturn($goal);

		$progress = $this->service->getProgress(1, 'user1');

		$this->assertEquals(100.0, $progress['percentage']);
		$this->assertEquals(0.0, $progress['remaining']);
	}

	public function testGetProgressWithTargetMonths(): void {
		$goal = $this->makeGoal(['targetAmount' => 6000.0, 'currentAmount' => 0, 'targetMonths' => 12]);
		$this->mapper->method('find')->willReturn($goal);

		$progress = $this->service->getProgress(1, 'user1');

		$this->assertEquals(500.0, $progress['monthlyRequired']); // 6000 / 12
	}

	public function testGetProgressZeroTargetAmount(): void {
		$goal = $this->makeGoal(['targetAmount' => 0, 'currentAmount' => 0]);
		$this->mapper->method('find')->willReturn($goal);

		$progress = $this->service->getProgress(1, 'user1');

		$this->assertEquals(0.0, $progress['percentage']);
	}

	// ── getForecast ─────────────────────────────────────────────────

	private function serviceOn(string $today): GoalsService {
		$clock = $this->createMock(UserClock::class);
		$clock->method('today')->willReturn($today);
		return new GoalsService($this->mapper, $this->transactionTagMapper, null, $clock);
	}

	/**
	 * The pace is what went in over the last three months: here 300 since 30
	 * March (92 days), so 99.25 a month, whatever was saved before.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('forecasts')]
	public function testForecastGoesByThePaceOfTheLastThreeMonths(array $goal, array $expected): void {
		$goal = $this->makeGoal($goal + ['targetAmount' => 1000.0, 'currentAmount' => 400.0]);
		$goal->setSavedLog('[["2026-03-01",100],["2026-05-01",400]]');

		$forecast = $this->serviceOn('2026-06-30')->forecastFor($goal);

		$this->assertSame($expected, [$forecast['status'], $forecast['monthlyRate'], $forecast['projectedDate'], $forecast['monthlyNeeded']]);
	}

	public static function forecasts(): array {
		// 600 to go at 99.25 a month is 184 days
		return [
			'no target date' => [[], ['no_target', 99.25, '2026-12-31', null]],
			'just in time' => [['targetDate' => '2026-12-31'], ['on_track', 99.25, '2026-12-31', 100.0]],
			'a day late' => [['targetDate' => '2026-12-30'], ['behind', 99.25, '2026-12-31', 100.0]],
			'a month early' => [['targetDate' => '2027-01-31'], ['ahead', 99.25, '2026-12-31', 85.71]],
			'the date has passed' => [['targetDate' => '2026-06-01'], ['behind', 99.25, '2026-12-31', null]],
			'already there' => [['targetAmount' => 400.0], ['reached', 0.0, null, null]],
			'past any date there is' => [['targetAmount' => 1.0e30], ['no_target', 99.25, null, null]],
			'longer than anybody lives' => [['targetAmount' => 1000000.0], ['no_target', 99.25, null, null]],
		];
	}

	/** From a backup somebody edited: the rest of the list still has to load */
	public function testDatesThatAreNotDatesAreLeftOut(): void {
		$service = $this->serviceOn('2026-06-30');
		foreach (['[["nonsense",1],["2026-02-31",5],["2026-05-01","1e999"],[[],2],7]', '{"a":["x"]}', 'not json', '7'] as $log) {
			$goal = $this->makeGoal(['targetDate' => 'soon']);
			$goal->setSavedLog($log);
			$this->assertSame('no_pace', $service->forecastFor($goal)['status'], $log);
		}
		$goal = $this->makeGoal(['tagId' => 5]);
		$goal->setCreatedAt('whenever');
		$this->assertSame('no_pace', $service->forecastFor($goal)['status']);
	}

	public function testNothingSavedLatelyIsNoPaceToGoBy(): void {
		$goal = $this->makeGoal(['currentAmount' => 400.0, 'targetDate' => '2027-06-30']);
		$service = $this->serviceOn('2026-06-30');

		$this->assertSame('no_pace', $service->forecastFor($goal)['status'], 'a goal from before the log');

		$goal->setSavedLog('[["2026-01-01",400]]');
		$this->assertSame('no_pace', $service->forecastFor($goal)['status'], 'nothing in three months');

		$goal->setSavedLog('[["2026-05-01",900]]');
		$forecast = $service->forecastFor($goal);
		$this->assertSame(['no_pace', 0.0, null], [$forecast['status'], $forecast['monthlyRate'], $forecast['projectedDate']], 'more taken out than put in');
	}

	public function testATagGoalGoesByItsTransactionsSinceItWasMade(): void {
		$goal = $this->makeGoal(['tagId' => 5, 'accountId' => 7, 'targetAmount' => 1000.0, 'currentAmount' => 400.0]);
		$goal->setCreatedAt('2026-04-30 10:00:00');
		$this->transactionTagMapper->expects($this->once())->method('sumTransactionAmountsByTagSince')
			->with(5, 'user1', 7, '2026-04-30')->willReturn(200.0);

		// 200 in 61 days
		$this->assertSame(99.8, $this->serviceOn('2026-06-30')->forecastFor($goal)['monthlyRate']);
	}

	public function testOnePaymentInTheFirstWeekCountsAsAMonthsSaving(): void {
		$goal = $this->makeGoal(['currentAmount' => 100.0]);
		$goal->setSavedLog('[["2026-06-28",0],["2026-06-29",100]]');

		// 30 May to 30 June is 31 days
		$this->assertSame(98.19, $this->serviceOn('2026-06-30')->forecastFor($goal)['monthlyRate']);
	}

	public function testChangingTheAmountIsNotedOncePerDay(): void {
		$goal = $this->makeGoal(['currentAmount' => 100.0]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$this->serviceOn('2026-01-10')->update(1, 'user1', currentAmount: 150.0, updateTagId: true);
		$this->assertSame('[["2026-01-09",100],["2026-01-10",150]]', $goal->getSavedLog(), 'and what it held before');

		$this->serviceOn('2026-01-10')->update(1, 'user1', currentAmount: 175.0);
		$this->serviceOn('2026-02-01')->update(1, 'user1', name: 'Renamed', currentAmount: 175.0);
		$this->assertSame('[["2026-01-09",100],["2026-01-10",175]]', $goal->getSavedLog());

		// Only the newest of those from before the three months stays
		$this->serviceOn('2026-06-01')->update(1, 'user1', currentAmount: 200.0);
		$this->assertSame('[["2026-01-10",175],["2026-06-01",200]]', $goal->getSavedLog());
	}

	public function testANewGoalStartsFromWhatItHolds(): void {
		$this->mapper->method('insert')->willReturnArgument(0);
		$service = $this->serviceOn('2026-06-30');

		$goal = $service->create('user1', 'Car', 1000.0, currentAmount: 250.0);

		$this->assertSame('[["2026-06-29",250],["2026-06-30",250]]', $goal->getSavedLog());
		$this->assertSame('no_pace', $service->forecastFor($goal)['status'], 'money it started with is no pace');

		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);
		$service->update(1, 'user1', currentAmount: 350.0);
		$this->assertSame(98.19, $service->forecastFor($goal)['monthlyRate'], 'money put in the same day is');
		$this->assertArrayNotHasKey('savedLog', $goal->jsonSerialize());
	}

	public function testAGoalThatLosesItsTagStartsAgain(): void {
		$goal = $this->makeGoal(['tagId' => 5, 'currentAmount' => 0.0]);
		$this->mapper->method('find')->willReturn($goal);
		$this->mapper->method('update')->willReturnArgument(0);

		$this->serviceOn('2026-06-30')->update(1, 'user1', currentAmount: 900.0, tagId: null, updateTagId: true);

		$this->assertSame('[["2026-06-29",900],["2026-06-30",900]]', $goal->getSavedLog());
	}

	public function testGetForecastNamesTheGoal(): void {
		$this->mapper->method('find')->willReturn($this->makeGoal());

		$this->assertSame(1, $this->service->getForecast(1, 'user1')['goalId']);
	}
}
