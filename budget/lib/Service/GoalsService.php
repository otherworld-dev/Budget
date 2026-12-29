<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\SavingsGoal;
use OCA\Budget\Db\SavingsGoalMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Db\TransactionTagMapper;
use OCP\AppFramework\Db\DoesNotExistException;

class GoalsService {
	/** Reached, or how the pace of saving compares with the target date */
	public const REACHED = 'reached';
	public const AHEAD = 'ahead';
	public const ON_TRACK = 'on_track';
	public const BEHIND = 'behind';
	public const NO_TARGET = 'no_target';
	/** Nothing was saved lately, so there is no pace to go by */
	public const NO_PACE = 'no_pace';

	private const DAYS_PER_MONTH = 30.4375;

	private SavingsGoalMapper $mapper;
	private TransactionTagMapper $transactionTagMapper;
	private ?AutoShareService $autoShareService;

	public function __construct(
		SavingsGoalMapper $mapper,
		TransactionTagMapper $transactionTagMapper,
		?AutoShareService $autoShareService = null,
		private ?UserClock $userClock = null,
	) {
		$this->mapper = $mapper;
		$this->transactionTagMapper = $transactionTagMapper;
		$this->autoShareService = $autoShareService;
	}

	/**
	 * @return SavingsGoal[]
	 */
	public function findAll(string $userId): array {
		$goals = $this->mapper->findAll($userId);
		return $this->enrichWithTagAmounts($goals, $userId);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function find(int $id, string $userId): SavingsGoal {
		$goal = $this->mapper->find($id, $userId);
		return $this->enrichGoalWithTagAmount($goal);
	}

	/**
	 * Fetch goals shared with a user by their pre-authorized IDs.
	 *
	 * IDs must already be authorized (e.g. via GranularShareService). Each goal
	 * is tag-enriched against its own owner and flagged with `_shared`.
	 *
	 * @param int[] $ids
	 * @return array[]
	 */
	public function findShared(array $ids): array {
		if (empty($ids)) {
			return [];
		}

		$goals = $this->mapper->findByIds($ids);
		return array_map(function (SavingsGoal $goal) {
			$this->enrichGoalWithTagAmount($goal);
			return array_merge($goal->jsonSerialize(), ['_shared' => true, 'forecast' => $this->forecastFor($goal)]);
		}, $goals);
	}

	public function create(
		string $userId,
		string $name,
		float $targetAmount,
		?int $targetMonths = null,
		float $currentAmount = 0.0,
		?string $description = null,
		?string $targetDate = null,
		?int $tagId = null,
		?int $accountId = null,
		?string $color = null,
	): SavingsGoal {
		$goal = new SavingsGoal();
		$goal->setUserId($userId);
		$goal->setName($name);
		$goal->setTargetAmount($targetAmount);
		$goal->setCurrentAmount($tagId !== null ? 0.0 : $currentAmount);
		$goal->setTargetMonths($targetMonths);
		$goal->setDescription($description);
		$goal->setTargetDate($targetDate);
		$goal->setTagId($tagId);
		$goal->setAccountId($accountId);
		$goal->setColor($color);
		$goal->setCreatedAt(date('Y-m-d H:i:s'));

		if ($tagId === null) {
			$this->logSaved($goal, null);
		}

		$inserted = $this->mapper->insert($goal);
		if ($this->autoShareService !== null) {
			$this->autoShareService->autoShareNewEntity($userId, ShareItem::TYPE_SAVINGS_GOAL, $inserted->getId());
		}
		return $this->enrichGoalWithTagAmount($inserted);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function update(
		int $id,
		string $userId,
		?string $name = null,
		?float $targetAmount = null,
		?int $targetMonths = null,
		?float $currentAmount = null,
		?string $description = null,
		?string $targetDate = null,
		?int $tagId = null,
		bool $updateTagId = false,
		?int $accountId = null,
		bool $updateAccountId = false,
		?string $color = null,
		bool $clearDescription = false,
		bool $clearTargetDate = false,
	): SavingsGoal {
		$goal = $this->mapper->find($id, $userId);

		if ($name !== null) {
			$goal->setName($name);
		}
		if ($targetAmount !== null) {
			$goal->setTargetAmount($targetAmount);
		}
		if ($targetMonths !== null) {
			$goal->setTargetMonths($targetMonths);
		}
		if ($description !== null) {
			$goal->setDescription($description);
		} elseif ($clearDescription) {
			$goal->setDescription(null);
		}
		if ($targetDate !== null) {
			$goal->setTargetDate($targetDate);
		} elseif ($clearTargetDate) {
			$goal->setTargetDate(null);
		}

		$tagChanged = false;
		if ($updateTagId) {
			$tagChanged = $goal->getTagId() !== $tagId;
			if ($tagChanged) {
				// Its amount comes from elsewhere from now on
				$goal->setSavedLog(null);
			}
			$goal->setTagId($tagId);
		}

		if ($updateAccountId) {
			$goal->setAccountId($accountId);
		}

		if ($color !== null) {
			$goal->setColor($color);
		}

		// Only update currentAmount if goal is not tag-linked
		if ($goal->getTagId() === null && $currentAmount !== null) {
			$was = $goal->getCurrentAmount();
			$goal->setCurrentAmount($currentAmount);
			if ($tagChanged || $was !== $currentAmount) {
				$this->logSaved($goal, $tagChanged ? null : $was);
			}
		}

		$updated = $this->mapper->update($goal);
		return $this->enrichGoalWithTagAmount($updated);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function delete(int $id, string $userId): void {
		$goal = $this->mapper->find($id, $userId);
		$this->mapper->delete($goal);
	}

	/**
	 * How far along a goal is, and what it takes to make its target date.
	 *
	 * @return array{goalId: int, percentage: float, remaining: float, monthlyRequired: float, onTrack: bool, projectedCompletion: ?string}
	 * @throws DoesNotExistException
	 */
	public function getProgress(int $id, string $userId): array {
		$goal = $this->find($id, $userId);
		$forecast = $this->forecastFor($goal);

		$targetAmount = $goal->getTargetAmount();
		$currentAmount = $goal->getCurrentAmount();
		$remaining = $targetAmount - $currentAmount;

		$monthlyRequired = $forecast['monthlyNeeded'] ?? 0.0;
		if ($goal->getTargetDate() === null && $goal->getTargetMonths() && $remaining > 0) {
			$monthlyRequired = round($remaining / $goal->getTargetMonths(), 2);
		}

		return [
			'goalId' => $id,
			'percentage' => round($targetAmount > 0 ? ($currentAmount / $targetAmount) * 100 : 0, 2),
			'remaining' => $remaining,
			'monthlyRequired' => $monthlyRequired,
			'onTrack' => $forecast['status'] !== self::BEHIND,
			'projectedCompletion' => $forecast['projectedDate'],
		];
	}

	/**
	 * @return array{goalId: int, status: string, monthlyRate: float, projectedDate: ?string, monthlyNeeded: ?float}
	 * @throws DoesNotExistException
	 */
	public function getForecast(int $id, string $userId): array {
		return ['goalId' => $id] + $this->forecastFor($this->find($id, $userId));
	}

	/**
	 * When a goal will be reached if saving carries on at the pace of the last
	 * three months (or since the goal was made, if that is shorter; a month at
	 * least, so one payment in the first week isn't taken for a weekly one).
	 *
	 * @param SavingsGoal $goal with its current amount filled in (find())
	 * @return array{status: string, monthlyRate: float, projectedDate: ?string, monthlyNeeded: ?float}
	 */
	public function forecastFor(SavingsGoal $goal): array {
		$today = new \DateTimeImmutable($this->today($goal->getUserId()));
		$remaining = $goal->getTargetAmount() - $goal->getCurrentAmount();
		$target = self::day($goal->getTargetDate());
		$result = ['status' => self::REACHED, 'monthlyRate' => 0.0, 'projectedDate' => null, 'monthlyNeeded' => null];
		if ($remaining <= 0) {
			return $result;
		}

		if ($target !== null && $target > $today) {
			$left = $today->diff($target);
			$result['monthlyNeeded'] = round($remaining / max(1, $left->y * 12 + $left->m), 2);
		}

		$start = $this->paceStart($goal, $today);
		$months = (int)$start->diff($today)->days / self::DAYS_PER_MONTH;
		$rate = $this->savedSince($goal, $start->format('Y-m-d')) / $months;
		$result['monthlyRate'] = round(max(0.0, $rate), 2);

		if ($rate > 0) {
			$days = ceil($remaining / $rate * self::DAYS_PER_MONTH);
			// Further off than anybody plans for is no date at all
			if ($days <= 36525) {
				$result['projectedDate'] = $today->modify('+' . (int)$days . ' days')->format('Y-m-d');
			}
		}

		$result['status'] = match (true) {
			$target !== null && $target < $today => self::BEHIND,
			$rate <= 0 => self::NO_PACE,
			$target === null => self::NO_TARGET,
			$result['projectedDate'] === null, $result['projectedDate'] > $target->format('Y-m-d') => self::BEHIND,
			$result['projectedDate'] <= $target->modify('-1 month')->format('Y-m-d') => self::AHEAD,
			default => self::ON_TRACK,
		};
		return $result;
	}

	private function today(string $userId): string {
		return $this->userClock?->today($userId) ?? date('Y-m-d');
	}

	/** The first day the pace of saving is measured from. */
	private function paceStart(SavingsGoal $goal, \DateTimeImmutable $today): \DateTimeImmutable {
		$known = $goal->getTagId() === null ? ($this->savedLog($goal)[0][0] ?? null) : $goal->getCreatedAt();
		return max($today->modify('-3 months'), min(self::day($known) ?? $today, $today->modify('-1 month')));
	}

	/**
	 * The day a stored date starts with, null for one that isn't a date: a
	 * restored backup can hold anything, and one bad goal would take down the
	 * list of everybody it is shared with.
	 */
	private static function day(?string $date): ?\DateTimeImmutable {
		$day = substr($date ?? '', 0, 10);
		if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $day, $part) || !checkdate((int)$part[2], (int)$part[3], (int)$part[1])) {
			return null;
		}
		return new \DateTimeImmutable($day);
	}

	/** What went into a goal after the given day, less what came out. */
	private function savedSince(SavingsGoal $goal, string $day): float {
		if ($goal->getTagId() !== null) {
			return $this->transactionTagMapper->sumTransactionAmountsByTagSince($goal->getTagId(), $goal->getUserId(), $goal->getAccountId(), $day);
		}
		$log = $this->savedLog($goal);
		if ($log === []) {
			return 0.0;
		}
		$before = $log[0][1];
		foreach ($log as [$date, $amount]) {
			if ($date <= $day) {
				$before = $amount;
			}
		}
		return $goal->getCurrentAmount() - $before;
	}

	/**
	 * Note what a goal without a tag holds from today on. The app keeps no
	 * payments for such a goal, only its amount, so this is what its pace is
	 * read from. One entry a day; those before the last three months go,
	 * except the newest of them, which says where the period started.
	 *
	 * @param float|null $was what it held until now, null for one starting now
	 */
	private function logSaved(SavingsGoal $goal, ?float $was): void {
		$today = new \DateTimeImmutable($this->today($goal->getUserId()));
		$day = $today->format('Y-m-d');
		$log = $this->savedLog($goal);
		if ($log === []) {
			// What it starts from goes down as the day before's, so that money
			// put in later the same day still counts as saved
			$log[] = [$today->modify('-1 day')->format('Y-m-d'), $was ?? $goal->getCurrentAmount()];
		}
		$log = array_values(array_filter($log, static fn (array $entry): bool => $entry[0] < $day));
		$log[] = [$day, $goal->getCurrentAmount()];

		$from = $today->modify('-3 months')->format('Y-m-d');
		while (count($log) > 1 && $log[1][0] <= $from) {
			array_shift($log);
		}
		$goal->setSavedLog(json_encode($log, JSON_THROW_ON_ERROR));
	}

	/**
	 * @return list<array{0: string, 1: float}> oldest first
	 */
	private function savedLog(SavingsGoal $goal): array {
		$log = [];
		foreach ((array)json_decode($goal->getSavedLog() ?? '', true) as $entry) {
			if (is_array($entry) && is_string($entry[0] ?? null) && self::day($entry[0]) !== null
				&& is_numeric($entry[1] ?? null) && is_finite((float)$entry[1])) {
				$log[] = [$entry[0], (float)$entry[1]];
			}
		}
		return $log;
	}

	/**
	 * For tag-linked goals, replace stored currentAmount with
	 * the calculated sum from tagged transactions.
	 *
	 * @param SavingsGoal[] $goals
	 * @param string $userId
	 * @return SavingsGoal[]
	 */
	private function enrichWithTagAmounts(array $goals, string $userId): array {
		// A goal with a linked account is held to that account, one query
		// each; the rest share one batch
		$tagIds = [];
		foreach ($goals as $goal) {
			if ($goal->getTagId() !== null && $goal->getAccountId() === null) {
				$tagIds[] = $goal->getTagId();
			}
		}

		$sums = empty($tagIds) ? [] : $this->transactionTagMapper->sumTransactionAmountsByTags($tagIds, $userId);

		foreach ($goals as $goal) {
			$tagId = $goal->getTagId();
			if ($tagId === null) {
				continue;
			}
			$goal->setCurrentAmount($goal->getAccountId() !== null
				? $this->transactionTagMapper->sumTransactionAmountsByTag($tagId, $userId, $goal->getAccountId())
				: ($sums[$tagId] ?? 0.0));
		}

		return $goals;
	}

	private function enrichGoalWithTagAmount(SavingsGoal $goal): SavingsGoal {
		if ($goal->getTagId() !== null) {
			// Tag sums are always scoped to the goal's owner so that shared
			// goals reflect the owner's tagged transactions, not the viewer's.
			$sum = $this->transactionTagMapper->sumTransactionAmountsByTag($goal->getTagId(), $goal->getUserId(), $goal->getAccountId());
			$goal->setCurrentAmount($sum);
		}
		return $goal;
	}
}
