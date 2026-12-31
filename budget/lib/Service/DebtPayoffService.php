<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Account;
use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\DebtScenario;
use OCA\Budget\Db\DebtScenarioMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Enum\Currency;
use OCP\AppFramework\Db\DoesNotExistException;

/**
 * Service for calculating debt payoff strategies.
 * Supports snowball (smallest balance first) and avalanche (highest interest first) methods.
 */
class DebtPayoffService {
	/**
	 * Liability account types considered as debts.
	 */
	private const LIABILITY_TYPES = ['credit_card', 'loan', 'mortgage', 'line_of_credit'];

	/**
	 * Maximum months to simulate (40 years).
	 */
	private const MAX_MONTHS = 480;

	private AccountMapper $accountMapper;
	private TransactionMapper $transactionMapper;
	private ?DebtScenarioMapper $scenarioMapper;

	public function __construct(
		AccountMapper $accountMapper,
		TransactionMapper $transactionMapper,
		?DebtScenarioMapper $scenarioMapper = null,
		private ?UserClock $userClock = null,
		private ?CurrencyConversionService $conversionService = null,
	) {
		$this->accountMapper = $accountMapper;
		$this->transactionMapper = $transactionMapper;
		$this->scenarioMapper = $scenarioMapper;
	}

	/**
	 * An amount of $debt's in the user's base currency, which the summary
	 * and the plan work in: the plan pools payments across debts, and the
	 * Debt Payoff page shows every figure in the base currency. Added as
	 * stored, a dollar card owing 276.96 read as a debt of 276.96 pounds.
	 * A currency with no rate is left as it is.
	 */
	private function toBase(float $amount, Account $debt, string $userId): float {
		if ($this->conversionService === null) {
			return $amount;
		}
		$currency = $debt->getCurrency() ?: $this->conversionService->getBaseCurrency($userId);
		return (float)$this->conversionService->convertToBase($amount, $currency, $userId);
	}

	private function baseCurrency(string $userId): ?string {
		return $this->conversionService?->getBaseCurrency($userId);
	}

	/**
	 * Get all debt accounts for a user.
	 *
	 * @return Account[]
	 */
	public function getDebts(string $userId): array {
		$accounts = $this->accountMapper->findAll($userId);
		return array_filter($accounts, function (Account $account) {
			return $this->isDebt($account);
		});
	}

	/**
	 * Get debt summary for a user.
	 *
	 * @param int[]|null $debtIds Only these debts (null = all)
	 */
	public function getSummary(string $userId, ?array $debtIds = null): array {
		$debts = $this->getDebts($userId);
		if ($debtIds !== null) {
			$debts = array_filter($debts, static fn (Account $debt): bool => in_array($debt->getId(), $debtIds));
		}

		// Get future transaction adjustments to calculate balance as of today
		// (the user's: a payment dated it is already in the stored balance)
		$today = $this->userClock?->today($userId) ?? date('Y-m-d');
		$futureChanges = $this->transactionMapper->getNetChangeAfterDateBatch($userId, $today);

		$totalBalance = '0.00';
		$totalMinimumPayment = '0.00';
		$highestRate = 0.0;
		$lowestBalance = PHP_FLOAT_MAX;
		$activeDebtCount = 0;

		foreach ($debts as $debt) {
			// Calculate balance as of today (stored balance minus future transactions)
			$storedBalance = (float)$debt->getBalance();
			$futureChange = $futureChanges[$debt->getId()] ?? 0;
			$signedBalance = $storedBalance - $futureChange;
			if ($signedBalance >= 0) {
				// Paid off, or in credit — not a debt to plan a payoff for (#353)
				continue;
			}
			$activeDebtCount++;
			$balance = $this->toBase(abs($signedBalance), $debt, $userId);

			// Use MoneyCalculator for precise accumulation
			$totalBalance = MoneyCalculator::add($totalBalance, $balance, 8);

			$minPayment = $this->toBase((float)($debt->getMinimumPayment() ?? 0), $debt, $userId);
			$totalMinimumPayment = MoneyCalculator::add($totalMinimumPayment, $minPayment, 8);

			// The rate it carries today: a 0% promo is not the highest rate
			$rate = PromoRate::rateOn($debt, $today);
			if ($rate > $highestRate) {
				$highestRate = $rate;
			}
			if ($balance < $lowestBalance) {
				$lowestBalance = $balance;
			}
		}

		return [
			'totalBalance' => round(MoneyCalculator::toFloat($totalBalance), 2),
			'totalMinimumPayment' => round(MoneyCalculator::toFloat($totalMinimumPayment), 2),
			'debtCount' => $activeDebtCount,
			'highestInterestRate' => round($highestRate, 2),
			'lowestBalance' => $lowestBalance === PHP_FLOAT_MAX ? 0 : round($lowestBalance, 2),
			// The currency the amounts are in
			'currency' => $this->baseCurrency($userId),
		];
	}

	/**
	 * Calculate payoff plan using the specified strategy.
	 *
	 * @param string $userId User ID
	 * @param string $strategy 'avalanche' or 'snowball'
	 * @param float|null $extraPayment Extra monthly payment beyond minimums
	 * @param int[]|null $selectedDebtIds Limit simulation to these debt account IDs (null = all)
	 * @param float $lumpSum One-time extra payment applied in $lumpSumMonth
	 * @param int $lumpSumMonth Month number (1-based) in which to apply the lump sum
	 * @param array<string,float>|null $rateOverrides Map of debt ID (string) to override APR percentage
	 * @param string|null $startDate Plan from this day (Y-m-d), with what was owed at the end of it (null = today)
	 */
	public function calculatePayoffPlan(
		string $userId,
		string $strategy = 'avalanche',
		?float $extraPayment = null,
		?array $selectedDebtIds = null,
		float $lumpSum = 0,
		int $lumpSumMonth = 1,
		?array $rateOverrides = null,
		?string $startDate = null,
	): array {
		$debts = $this->getDebts($userId);
		$extraPayment = $extraPayment ?? 0;

		// Get future transaction adjustments to calculate balance as of today
		// (the user's: a payment dated it is already in the stored balance)
		$today = $startDate ?? $this->userClock?->today($userId) ?? date('Y-m-d');
		$futureChanges = $this->transactionMapper->getNetChangeAfterDateBatch($userId, $today);

		// Filter to debts with balance > 0 (after adjustment)
		$activeDebts = array_filter($debts, function ($d) use ($futureChanges) {
			$storedBalance = (float)$d->getBalance();
			$futureChange = $futureChanges[$d->getId()] ?? 0;
			return abs($storedBalance - $futureChange) > 0;
		});

		if (empty($activeDebts)) {
			return [
				'strategy' => $strategy,
				'extraPayment' => $extraPayment,
				'debts' => [],
				'timeline' => [],
				'totalMonths' => 0,
				'totalInterest' => 0,
				'totalPaid' => 0,
				'payoffDate' => null,
			];
		}

		// Build debt data structure
		$debtData = [];
		foreach ($activeDebts as $debt) {
			// Calculate balance as of today
			$storedBalance = (float)$debt->getBalance();
			$futureChange = $futureChanges[$debt->getId()] ?? 0;
			$signedBalance = $storedBalance - $futureChange;
			if ($signedBalance >= 0) {
				// Paid off, or in credit — not a debt to plan a payoff for (#353)
				continue;
			}
			// The plan runs in the base currency (see toBase()); each debt
			// keeps its own balance in its own currency for showing beside it
			$nativeBalance = abs($signedBalance);
			$balance = $this->toBase($nativeBalance, $debt, $userId);
			$minimumPayment = $debt->getMinimumPayment() !== null
				? $this->toBase((float)$debt->getMinimumPayment(), $debt, $userId)
				: 25.0; // Default minimum, in the base currency
			$normalRate = (float)($debt->getInterestRate() ?? 0) / 100; // Convert percentage to decimal
			$promoRate = $debt->getPromoRate() !== null ? (float)$debt->getPromoRate() / 100 : null;
			$promoStart = $debt->getPromoStart();
			$promoEnd = $debt->getPromoEnd();
			// Month 1's rate: the promotional one when the promo covers today
			$interestRate = PromoRate::applies($promoRate, $promoStart, $promoEnd, $today)
				? $promoRate
				: $normalRate;

			// Minimum payment should be at least enough to cover monthly interest + some principal.
			// Checked again when a promo ends (see the monthly loop)
			$monthlyInterest = $balance * ($interestRate / 12);
			if ($minimumPayment <= $monthlyInterest && $interestRate > 0) {
				$minimumPayment = $monthlyInterest + 10; // Ensure progress
			}

			$debtData[] = [
				'id' => $debt->getId(),
				'name' => $debt->getName(),
				'type' => $debt->getType(),
				'balance' => $balance,
				'originalBalance' => $balance,
				'currency' => $debt->getCurrency() ?: $this->baseCurrency($userId),
				'nativeBalance' => $nativeBalance,
				'minimumPayment' => $minimumPayment,
				// Month 1's minimum, before any raise when a promo ends
				'startMinimum' => $minimumPayment,
				// The rate in force this month (set at the top of each month),
				// and the normal and promotional rates it is picked from
				'interestRate' => $interestRate,
				'monthlyRate' => $interestRate / 12,
				'normalRate' => $normalRate,
				'promoRate' => $promoRate,
				'promoStart' => $promoStart,
				'promoEnd' => $promoEnd,
				// Whether last month's rate was the promo's
				'onPromo' => false,
				'interestPaid' => 0,
				'paidOff' => false,
				'payoffMonth' => null,
				// Its place among the debts paid off: 1 is the first
				'payoffOrder' => null,
			];
		}

		// Filter to selected debts if specified
		if ($selectedDebtIds !== null) {
			$debtData = array_values(array_filter($debtData, function ($debt) use ($selectedDebtIds) {
				return in_array($debt['id'], $selectedDebtIds);
			}));
		}

		// Apply rate overrides. They replace the normal rate only: a promo
		// still runs its course first
		if ($rateOverrides !== null) {
			foreach ($debtData as &$debt) {
				$idStr = (string)$debt['id'];
				if (isset($rateOverrides[$idStr])) {
					$debt['normalRate'] = (float)$rateOverrides[$idStr] / 100;
					if (!PromoRate::applies($debt['promoRate'], $debt['promoStart'], $debt['promoEnd'], $today)) {
						$debt['interestRate'] = $debt['normalRate'];
						$debt['monthlyRate'] = $debt['interestRate'] / 12;
					}
				}
			}
			unset($debt);
		}

		if (empty($debtData)) {
			return [
				'strategy' => $strategy,
				'extraPayment' => $extraPayment,
				'debts' => [],
				'timeline' => [],
				'totalMonths' => 0,
				'totalInterest' => 0,
				'totalPaid' => 0,
				'payoffDate' => null,
			];
		}

		// Sort based on strategy
		$debtData = $this->sortByStrategy($debtData, $strategy);

		// Simulate payoff
		$timeline = [];
		$month = 0;
		$paidOffCount = 0;
		$totalInterest = 0;
		$totalPaid = 0;

		// What the plan pays every month until everything is paid: every
		// debt's minimum plus the extra. A paid-off debt's minimum is not
		// saved but rolls on to the next debt in the strategy's order, which
		// is what a snowball or avalanche is. The freed minimum used to count
		// only in the month the debt was cleared, so the monthly payment
		// shrank with every debt paid off (75, then 50, then 25) and the
		// last debt took years longer than the plan's own headline payment.
		$monthlyBudget = array_sum(array_column($debtData, 'minimumPayment')) + $extraPayment;

		while ($this->hasActiveDebts($debtData) && $month < self::MAX_MONTHS) {
			$month++;
			$monthData = ['month' => $month, 'payments' => [], 'debtsPaidOff' => []];

			// This month's rates: a debt carries its promotional rate in the
			// months the promo covers and its normal rate in the rest
			$monthDate = self::monthDate($today, $month);
			foreach ($debtData as &$debt) {
				if ($debt['paidOff']) {
					continue;
				}
				$onPromo = PromoRate::applies($debt['promoRate'], $debt['promoStart'], $debt['promoEnd'], $monthDate);
				$debt['interestRate'] = $onPromo ? $debt['promoRate'] : $debt['normalRate'];
				$debt['monthlyRate'] = $debt['interestRate'] / 12;

				// When a promo ends, a minimum set for 0% may no longer cover
				// the interest, and the debt would never be paid: raise it as
				// the setup does, and the budget with it from now on
				if ($debt['onPromo'] && !$onPromo) {
					$monthlyInterest = $debt['balance'] * $debt['monthlyRate'];
					if ($debt['minimumPayment'] <= $monthlyInterest && $debt['monthlyRate'] > 0) {
						$raised = $monthlyInterest + 10;
						$monthlyBudget += $raised - $debt['minimumPayment'];
						$debt['minimumPayment'] = $raised;
					}
				}
				$debt['onPromo'] = $onPromo;
			}
			unset($debt);

			// Rates can change from month to month, so the avalanche ranks
			// by this month's
			if ($strategy === 'avalanche') {
				$debtData = $this->sortByStrategy($debtData, $strategy);
			}

			$available = $monthlyBudget;
			if ($lumpSum > 0 && $month === $lumpSumMonth) {
				$available += $lumpSum;
			}

			// Apply interest and minimum payments first. The minimums of the
			// debts still open never add up to more than the budget, which
			// holds every debt's minimum
			foreach ($debtData as &$debt) {
				if ($debt['paidOff']) {
					continue;
				}

				// Apply monthly interest
				$interest = $debt['balance'] * $debt['monthlyRate'];
				$debt['balance'] += $interest;
				$debt['interestPaid'] += $interest;
				$totalInterest += $interest;

				// Apply minimum payment
				$payment = min($debt['minimumPayment'], $debt['balance']);
				$debt['balance'] -= $payment;
				$totalPaid += $payment;
				$available -= $payment;

				$monthData['payments'][] = [
					'debtId' => $debt['id'],
					'name' => $debt['name'],
					'payment' => round($payment, 2),
					'interest' => round($interest, 2),
					'remainingBalance' => round($debt['balance'], 2),
					'type' => 'minimum',
				];

				// Check if paid off
				if ($debt['balance'] <= 0.01) {
					$debt['paidOff'] = true;
					$debt['payoffMonth'] = $month;
					$debt['payoffOrder'] = ++$paidOffCount;
					$debt['balance'] = 0;
					$monthData['debtsPaidOff'][] = $debt['name'];
				}
			}
			unset($debt);

			// The rest of the budget (the extra, freed minimums and whatever a
			// debt cleared with less than its minimum left over) goes to the
			// priority debt, and on to the next when that one is cleared: the
			// month pays its whole budget and never more
			foreach ($debtData as &$debt) {
				if ($available <= 0.005) {
					break;
				}
				if ($debt['paidOff']) {
					continue;
				}

				$extraToApply = min($available, $debt['balance']);
				$debt['balance'] -= $extraToApply;
				$totalPaid += $extraToApply;
				$available -= $extraToApply;

				$monthData['payments'][] = [
					'debtId' => $debt['id'],
					'name' => $debt['name'],
					'payment' => round($extraToApply, 2),
					'remainingBalance' => round($debt['balance'], 2),
					'type' => 'extra',
				];

				if ($debt['balance'] <= 0.01) {
					$debt['paidOff'] = true;
					$debt['payoffMonth'] = $month;
					$debt['payoffOrder'] = ++$paidOffCount;
					$debt['balance'] = 0;
					if (!in_array($debt['name'], $monthData['debtsPaidOff'])) {
						$monthData['debtsPaidOff'][] = $debt['name'];
					}
				}
			}
			unset($debt);

			// Each entry's remaining balance is the debt's at the end of the
			// month, whichever of its payments the charts read
			$monthEnd = [];
			foreach ($debtData as $debt) {
				$monthEnd[$debt['id']] = round($debt['balance'], 2);
			}
			foreach ($monthData['payments'] as &$entry) {
				$entry['remainingBalance'] = $monthEnd[$entry['debtId']];
			}
			unset($entry);

			// Re-sort after each payoff for proper prioritization
			if (!empty($monthData['debtsPaidOff'])) {
				$debtData = $this->sortByStrategy($debtData, $strategy);
			}

			$timeline[] = $monthData;
		}

		// Calculate payoff date
		$payoffDate = null;
		if ($month < self::MAX_MONTHS) {
			$payoffDate = self::monthDate($today, $month + 1);
		}

		// The page lists them as Payoff Order; any never paid off come last
		usort($debtData, static fn (array $a, array $b): int => ($a['payoffOrder'] ?? PHP_INT_MAX) <=> ($b['payoffOrder'] ?? PHP_INT_MAX));

		// Build debt results
		$debtResults = [];
		foreach ($debtData as $debt) {
			// A promo still to run (or running), for the page to show; one
			// that has ended is of no interest
			$promoActive = $debt['promoRate'] !== null
				&& $debt['promoStart'] !== null
				&& $debt['promoEnd'] !== null
				&& $debt['promoEnd'] > $today;
			$debtResults[] = [
				'id' => $debt['id'],
				'name' => $debt['name'],
				'type' => $debt['type'],
				'originalBalance' => round($debt['originalBalance'], 2),
				// What it owes in its own currency, which the plan's figures
				// (all in the base currency) are converted from
				'currency' => $debt['currency'],
				'nativeBalance' => round($debt['nativeBalance'], Currency::decimalsFor($debt['currency'])),
				// What the plan pays on it each month before any extra: the
				// account's minimum, 25 when none is set, or more when that
				// would not cover the interest. The Debt Payoff page adds these
				// up for its Monthly Payment, which read 0 without them. It is
				// month 1's: a promo ending can raise it later (below), and
				// the raised one is not what is paid now.
				'minimumPayment' => round($debt['startMinimum'], 2),
				// The minimum once a promo has ended and the old one no longer
				// covered the interest; null when the promo end changed nothing
				'minimumAfterPromo' => $debt['minimumPayment'] > $debt['startMinimum']
					? round($debt['minimumPayment'], 2)
					: null,
				// The normal rate (after any override), not a promo's
				'interestRate' => round($debt['normalRate'] * 100, 2),
				'promoRate' => $promoActive ? round($debt['promoRate'] * 100, 2) : null,
				'promoStart' => $promoActive ? $debt['promoStart'] : null,
				'promoEnd' => $promoActive ? $debt['promoEnd'] : null,
				'interestPaid' => round($debt['interestPaid'], 2),
				'payoffMonth' => $debt['payoffMonth'],
			];
		}

		return [
			'strategy' => $strategy,
			// The currency every amount of the plan is in
			'currency' => $this->baseCurrency($userId),
			'strategyName' => $strategy === 'avalanche' ? 'Debt Avalanche' : 'Debt Snowball',
			'strategyDescription' => $strategy === 'avalanche'
				? 'Pay highest interest rate debts first (saves most money)'
				: 'Pay smallest balance debts first (quick wins for motivation)',
			'extraPayment' => $extraPayment,
			'debts' => $debtResults,
			'totalMonths' => $month,
			'totalInterest' => round($totalInterest, 2),
			'totalPaid' => round($totalPaid, 2),
			'payoffDate' => $payoffDate,
			'timeline' => $timeline,
		];
	}

	/**
	 * Compare both strategies to help user decide.
	 *
	 * @param int|null $scenarioId Compare on this scenario's debts, rates and payments, not $extraPayment
	 * @throws DoesNotExistException
	 */
	public function compareStrategies(string $userId, ?float $extraPayment = null, ?int $scenarioId = null): array {
		if ($scenarioId !== null && $this->scenarioMapper !== null) {
			$scenario = $this->scenarioMapper->find($scenarioId, $userId);
			$avalanche = $this->planScenario($scenario, $userId, 'avalanche');
			$snowball = $this->planScenario($scenario, $userId, 'snowball');
		} else {
			$avalanche = $this->calculatePayoffPlan($userId, 'avalanche', $extraPayment);
			$snowball = $this->calculatePayoffPlan($userId, 'snowball', $extraPayment);
		}

		// Remove timeline from comparison (too verbose)
		unset($avalanche['timeline'], $snowball['timeline']);

		$interestSaved = $snowball['totalInterest'] - $avalanche['totalInterest'];
		$timeDifference = $snowball['totalMonths'] - $avalanche['totalMonths'];

		return [
			'avalanche' => $avalanche,
			'snowball' => $snowball,
			'comparison' => [
				'interestSavedByAvalanche' => round($interestSaved, 2),
				'monthsFasterByAvalanche' => $timeDifference,
				'recommendation' => $interestSaved > 50
					? 'avalanche'
					: ($interestSaved < -50 ? 'snowball' : 'either'),
				'explanation' => $this->getRecommendationExplanation($interestSaved, $timeDifference),
			],
		];
	}

	/**
	 * The payoff plan of a scenario.
	 *
	 * @param string|null $strategy Another strategy than its own
	 * @param string|null $startDate See calculatePayoffPlan()
	 */
	private function planScenario(DebtScenario $scenario, string $userId, ?string $strategy = null, ?string $startDate = null): array {
		// No chosen debts means all of them, and no overrides means none
		$debtIds = $scenario->getParsedSelectedDebtIds();
		$rateOverrides = $scenario->getParsedRateOverrides();

		return $this->calculatePayoffPlan(
			$userId,
			$strategy ?? $scenario->getStrategy(),
			$scenario->getExtraPayment(),
			$debtIds !== [] ? $debtIds : null,
			$scenario->getLumpSum(),
			$scenario->getLumpSumMonth(),
			$rateOverrides !== [] ? $rateOverrides : null,
			$startDate
		);
	}

	/**
	 * Compare actual current debt balance against the projected balance from the active scenario.
	 */
	public function getProgressVsActive(string $userId): array {
		if ($this->scenarioMapper === null) {
			return ['hasActiveScenario' => false];
		}

		$scenario = $this->scenarioMapper->findActive($userId);
		if ($scenario === null) {
			return ['hasActiveScenario' => false];
		}

		// The plan runs from the day it was made active. A scenario activated
		// before that day was kept counts from the day it was created
		$today = $this->userClock?->today($userId) ?? date('Y-m-d');
		$startDate = min($today, substr($scenario->getActivatedAt() ?? $scenario->getCreatedAt(), 0, 10));
		$monthsElapsed = (int)round((new \DateTimeImmutable($startDate))->diff(new \DateTimeImmutable($today))->days / 30.44);

		// What should be owed by now comes from the plan as it stood on that
		// day: replayed from today's balances, a debt nothing was paid on
		// looked paid down and one paid as planned looked behind
		$startPlan = $this->planScenario($scenario, $userId, null, $startDate);
		// How long is left is from what is owed now
		$plan = $this->planScenario($scenario, $userId);

		// Find projected balance at current month from timeline
		$projectedBalance = 0;
		if ($monthsElapsed > 0 && $monthsElapsed <= count($startPlan['timeline'])) {
			$entry = $startPlan['timeline'][$monthsElapsed - 1] ?? null;
			if ($entry) {
				$balancesByDebt = [];
				foreach ($entry['payments'] as $payment) {
					$balancesByDebt[$payment['debtId']] = $payment['remainingBalance'];
				}
				$projectedBalance = array_sum($balancesByDebt);
			}
		} elseif ($monthsElapsed === 0) {
			// Just started — projected is original total
			$projectedBalance = $scenario->getOriginalTotalDebt();
		}
		// If past the end of the timeline, projected is 0 (fully paid off)

		// What the plan's own debts owe now
		$summary = $this->getSummary($userId, $scenario->getParsedSelectedDebtIds() ?: null);
		$actualBalance = abs($summary['totalBalance']);

		$difference = $projectedBalance - $actualBalance;
		$tolerance = $scenario->getOriginalTotalDebt() * 0.05;

		if ($difference > $tolerance) {
			$status = 'ahead';
		} elseif ($difference < -$tolerance) {
			$status = 'behind';
		} else {
			$status = 'on_track';
		}

		return [
			'hasActiveScenario' => true,
			'scenarioName' => $scenario->getName(),
			'monthsElapsed' => $monthsElapsed,
			'projectedBalance' => round($projectedBalance, 2),
			'actualBalance' => round($actualBalance, 2),
			'difference' => round($difference, 2),
			'status' => $status,
			'projectedPayoffDate' => $plan['payoffDate'],
			'originalTotalDebt' => $scenario->getOriginalTotalDebt(),
			'totalMonths' => $plan['totalMonths'],
		];
	}

	/**
	 * Check if account is a debt.
	 */
	private function isDebt(Account $account): bool {
		return in_array($account->getType(), self::LIABILITY_TYPES, true);
	}

	/**
	 * The date month $month of the plan falls on: today's day of the month,
	 * $month - 1 months on, clamped to the end of a shorter month. strtotime's
	 * "+1 months" overflows instead (31 January + 1 month is 3 March), which
	 * skipped February and read a promo ending 1 March as already over.
	 */
	private static function monthDate(string $today, int $month): string {
		$start = new \DateTimeImmutable($today);
		$first = $start->modify('first day of +' . ($month - 1) . ' months');
		$day = min((int)$start->format('j'), (int)$first->format('t'));
		return $first->setDate((int)$first->format('Y'), (int)$first->format('n'), $day)->format('Y-m-d');
	}

	/**
	 * Sort debts by strategy.
	 */
	private function sortByStrategy(array $debtData, string $strategy): array {
		usort($debtData, function ($a, $b) use ($strategy) {
			// Paid-off debts go to end
			if ($a['paidOff'] && !$b['paidOff']) {
				return 1;
			}
			if (!$a['paidOff'] && $b['paidOff']) {
				return -1;
			}

			if ($strategy === 'avalanche') {
				// Highest interest rate first
				return $b['interestRate'] <=> $a['interestRate'];
			} else {
				// Snowball: Lowest balance first
				return $a['balance'] <=> $b['balance'];
			}
		});

		return $debtData;
	}

	/**
	 * Check if there are still debts to pay.
	 */
	private function hasActiveDebts(array $debtData): bool {
		foreach ($debtData as $debt) {
			if (!$debt['paidOff']) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Get explanation for recommendation.
	 */
	private function getRecommendationExplanation(float $interestSaved, int $timeDifference): string {
		if ($interestSaved > 500) {
			return 'Strongly recommended unless you need quick wins.';
		} elseif ($interestSaved > 50) {
			return 'Both methods work, but avalanche is more cost-effective.';
		} elseif ($interestSaved < -50) {
			return 'Snowball saves more due to your debt structure. Go with snowball!';
		} else {
			return 'Both methods are nearly identical for your debts. Choose based on preference.';
		}
	}
}
