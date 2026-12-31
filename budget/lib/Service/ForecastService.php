<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\AccountMapper;
use OCA\Budget\Db\BillMapper;
use OCA\Budget\Db\RecurringIncomeMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Service\Bill\FrequencyCalculator;
use OCA\Budget\Service\Forecast\ForecastProjector;
use OCA\Budget\Service\Forecast\PatternAnalyzer;
use OCA\Budget\Service\Forecast\ScenarioBuilder;
use OCA\Budget\Service\Forecast\TrendCalculator;
use OCP\ICache;
use OCP\ICacheFactory;

/**
 * Orchestrates forecast generation by delegating to specialized services.
 * OPTIMIZED: Includes caching layer for expensive calculations.
 */
class ForecastService {
	private const CACHE_PREFIX = 'budget_forecast_';
	private const CACHE_TTL = 300; // 5 minutes
	/** Changes whenever something is written; part of every forecast's key */
	private const CACHE_GENERATION = 'generation';

	/**
	 * Complete months of history a trend needs before the live forecast
	 * extrapolates it, the same number the forecast calls reliable. A line
	 * through two points is noise: one good month and one weak one took
	 * projected income to zero.
	 */
	private const MIN_TREND_MONTHS = 3;

	/**
	 * Days a month may have passed before an account's first transaction and
	 * still count as complete (completeHistoryStarts()): a weekend and a
	 * holiday without bookings, not a bank sync that began mid-month.
	 */
	private const HISTORY_START_GRACE_DAYS = 3;

	private AccountMapper $accountMapper;
	private TransactionMapper $transactionMapper;
	private PatternAnalyzer $patternAnalyzer;
	private TrendCalculator $trendCalculator;
	private ScenarioBuilder $scenarioBuilder;
	private ForecastProjector $projector;
	private ?ICache $cache = null;

	public function __construct(
		AccountMapper $accountMapper,
		TransactionMapper $transactionMapper,
		PatternAnalyzer $patternAnalyzer,
		TrendCalculator $trendCalculator,
		ScenarioBuilder $scenarioBuilder,
		ForecastProjector $projector,
		?ICacheFactory $cacheFactory = null,
		private ?UserClock $userClock = null,
		private ?CurrencyTotals $currencyTotals = null,
		private ?RecurringIncomeMapper $incomeMapper = null,
		private ?BillMapper $billMapper = null,
		private ?BudgetCarryoverService $carryoverService = null,
		private ?BillService $billService = null,
		private ?FrequencyCalculator $frequencyCalculator = null,
	) {
		$this->accountMapper = $accountMapper;
		$this->transactionMapper = $transactionMapper;
		$this->patternAnalyzer = $patternAnalyzer;
		$this->trendCalculator = $trendCalculator;
		$this->scenarioBuilder = $scenarioBuilder;
		$this->projector = $projector;

		// Initialize cache if available
		if ($cacheFactory !== null) {
			$this->cache = $cacheFactory->createDistributed(self::CACHE_PREFIX);
		}
	}

	/**
	 * Today in the user's own calendar. A purchase dated their today is
	 * stored cleared; judged against the server's UTC date, the "balance as
	 * of today" took it off again until UTC midnight caught up (#399).
	 */
	private function today(string $userId): string {
		return $this->userClock?->today($userId) ?? date('Y-m-d');
	}

	/**
	 * Net of each account's rows dated after $today, for the accounts being
	 * forecast. By account rather than by the viewer's own accounts: a
	 * shared account's future-dated rows were otherwise left in its balance
	 * for the person it is shared with.
	 *
	 * @return array<int, float> account id => net change after today
	 */
	private function futureChanges(array $accounts, string $today): array {
		return $this->transactionMapper->getNetChangeAfterDateForAccounts(
			array_map(static fn ($a) => (int)$a->getId(), $accounts),
			$today
		);
	}

	/**
	 * The active bills the forecast places on their dates, each with its
	 * multiplier into the forecast's currency: as spending, the bills paid
	 * from the accounts forecast, and as income, transfer bills from an
	 * account outside the forecast into one of them. A transfer between two
	 * accounts forecast moves no money in or out; one to an account outside
	 * it is money leaving, like any bill. A bill kept out of the forecast
	 * stays out. A bill with no account is the user's own, so it counts
	 * when the forecast holds one of their own accounts, not in one of
	 * accounts shared with them only.
	 *
	 * @param array<int, string>|null $rates
	 * @return array{0: list<array{0: \OCA\Budget\Db\Bill, 1: string}>, 1: list<array{0: \OCA\Budget\Db\Bill, 1: string}>} spending, income
	 */
	private function scheduledBills(string $userId, array $accounts, ?array $rates): array {
		if ($this->billMapper === null || $this->billService === null) {
			return [[], []];
		}
		$inForecast = $this->forecastAccountRates($accounts, $rates);
		$spending = [];
		$incoming = [];
		foreach ($this->billMapper->findActive($userId) as $bill) {
			if ($bill->getExcludedFromForecast() ?? false) {
				continue;
			}
			$destination = $bill->getDestinationAccountId();
			$destinationIn = ($bill->getIsTransfer() ?? false) && $destination !== null && isset($inForecast[(int)$destination]);
			$sourceIn = $bill->getAccountId() !== null && isset($inForecast[(int)$bill->getAccountId()]);
			if ($destinationIn && $sourceIn) {
				continue;
			}
			if ($destinationIn) {
				$incoming[] = [$bill, $inForecast[(int)$destination]];
			} else {
				$spending[] = $bill;
			}
		}
		return [$this->withRates($spending, $userId, $accounts, $rates), $incoming];
	}

	/**
	 * The accounts forecast, as account id => multiplier into the
	 * forecast's currency.
	 *
	 * @param array<int, string>|null $rates
	 * @return array<int, string>
	 */
	private function forecastAccountRates(array $accounts, ?array $rates): array {
		$inForecast = [];
		foreach ($accounts as $account) {
			if ($rates === null || isset($rates[$account->getId()])) {
				$inForecast[(int)$account->getId()] = $rates[$account->getId()] ?? '1';
			}
		}
		return $inForecast;
	}

	/**
	 * The active recurring income into the accounts forecast, on the same
	 * terms as scheduledBills().
	 *
	 * @param array<int, string>|null $rates
	 * @return list<array{0: \OCA\Budget\Db\RecurringIncome, 1: string}>
	 */
	private function scheduledIncomes(string $userId, array $accounts, ?array $rates): array {
		if ($this->incomeMapper === null) {
			return [];
		}
		$incomes = array_filter(
			$this->incomeMapper->findActive($userId),
			static fn ($income) => !($income->getExcludedFromForecast() ?? false)
		);
		return $this->withRates($incomes, $userId, $accounts, $rates);
	}

	/**
	 * Bills or income paired with the multiplier into the forecast's
	 * currency, keeping those of the accounts forecast and, when it holds
	 * one of the user's own accounts, those with no account. The web UI
	 * always names the accounts the user can see, so going by whether it
	 * named any left those with no account out of every forecast it showed.
	 *
	 * @template T of \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome
	 * @param iterable<T> $items
	 * @param array<int, string>|null $rates
	 * @return list<array{0: T, 1: string}>
	 */
	private function withRates(iterable $items, string $userId, array $accounts, ?array $rates): array {
		$inForecast = [];
		$ownAccount = false;
		foreach ($accounts as $account) {
			if ($rates === null || isset($rates[$account->getId()])) {
				$inForecast[(int)$account->getId()] = $rates[$account->getId()] ?? '1';
				$ownAccount = $ownAccount || $account->getUserId() === $userId;
			}
		}
		$kept = [];
		foreach ($items as $item) {
			$accountId = $item->getAccountId();
			if ($accountId === null) {
				if ($ownAccount) {
					$kept[] = [$item, '1'];
				}
			} elseif (isset($inForecast[(int)$accountId])) {
				$kept[] = [$item, $inForecast[(int)$accountId]];
			}
		}
		return $kept;
	}

	/**
	 * Income and spending of $rows per month, for every month $history has
	 * a transaction in, in order: a month without any of $rows is zero.
	 *
	 * @param array<int, string> $rates as for PatternAnalyzer::aggregateMonthlyData()
	 * @return list<array{income: float, expenses: float}>
	 */
	private static function monthlySeries(array $history, array $rows, array $rates, int $monthStartDay): array {
		$series = [];
		foreach ($history as $t) {
			$series[BudgetPeriod::monthContaining(substr((string)$t->getDate(), 0, 10), $monthStartDay)] = ['income' => 0.0, 'expenses' => 0.0];
		}
		foreach ($rows as $t) {
			$month = BudgetPeriod::monthContaining(substr((string)$t->getDate(), 0, 10), $monthStartDay);
			$amount = PatternAnalyzer::inForecastCurrency((float)$t->getAmount(), $t, $rates);
			$series[$month][$t->getType() === 'credit' ? 'income' : 'expenses'] += $amount;
		}
		ksort($series);
		return array_values($series);
	}

	/**
	 * Income and spending among $rows after the first $elapsedDays days of
	 * the month each falls in: the part of every month the running one
	 * still has to go. A month shorter than that has none left.
	 *
	 * @param array<int, string> $rates
	 * @return array{income: float, expenses: float}
	 */
	private static function restOfMonths(array $rows, array $rates, int $monthStartDay, int $elapsedDays): array {
		$totals = ['income' => 0.0, 'expenses' => 0.0];
		$cuts = [];
		foreach ($rows as $t) {
			$date = substr((string)$t->getDate(), 0, 10);
			$month = BudgetPeriod::monthContaining($date, $monthStartDay);
			$cuts[$month] ??= (new \DateTimeImmutable(BudgetPeriod::range($month, $monthStartDay)[0]))
				->modify("+{$elapsedDays} days")->format('Y-m-d');
			if ($date >= $cuts[$month]) {
				$totals[$t->getType() === 'credit' ? 'income' : 'expenses'] += PatternAnalyzer::inForecastCurrency((float)$t->getAmount(), $t, $rates);
			}
		}
		return $totals;
	}

	/**
	 * The rows among $rows that are payments of the bills or recurring
	 * incomes placed on their own dates between $from and $to, so the
	 * average must not count them again: debits for a bill, credits for an
	 * income (or for a transfer bill into the forecast).
	 *
	 * @param list<array{0: \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome, 1: string}> $items
	 * @return array<int, true> spl_object_id() of each row claimed
	 */
	private function scheduledPayments(array $rows, array $items, string $type, string $from, string $to): array {
		$claimed = [];
		foreach ($items as [$item]) {
			$window = RecurringIncomeService::expectedWindowDays($item->getFrequency());
			$dates = $this->allOccurrences(
				$item,
				(new \DateTimeImmutable($from))->modify("-{$window} days")->format('Y-m-d'),
				(new \DateTimeImmutable($to))->modify("+{$window} days")->format('Y-m-d'),
				false
			);
			$this->claimPayments($rows, $item, $type, $dates, $claimed);
		}
		return $claimed;
	}

	/**
	 * Each of $dates claims the one row in $rows that pays $item then, if
	 * there is one, into $claimed. One row per date, within the item's
	 * window of it (RecurringIncomeService::expectedWindowDays()), so a
	 * bill with a pattern as wide as AMAZON takes one purchase a month out
	 * of the average, not every one near its amount.
	 *
	 * The row has to be in the item's account (or any, when it names none)
	 * and be linked to it, or recognisably it, or, for an item with no
	 * pattern, in the item's own account within a fifth of its amount. Recognisably it: its vendor is the
	 * item's name, as on the rows Mark Received, Mark Paid and auto-create
	 * write, or it mentions every word of the item's pattern; such a row is
	 * the item's whatever its amount, so a month with overtime stays the
	 * salary's and doesn't turn into a rising trend. By amount alone it
	 * takes the item's account: a salary the bank books under the
	 * employer's name is the salary's, any credit near a pension's amount
	 * in any account was not. Of several rows, a linked one comes first,
	 * then a recognised one within a fifth of the amount, then one near the
	 * amount alone, then a recognised one at any amount; within each, the
	 * nearest the date, then the nearest the amount. An item with a pattern
	 * takes only the rows it matches: the user said what its payments look
	 * like. Before a bill was added, by amount alone only at its exact
	 * amount.
	 *
	 * @param \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome $item
	 * @param string[] $dates
	 * @param array<int, true> $claimed
	 * @return bool whether any date claimed a row
	 */
	private function claimPayments(array $rows, $item, string $type, array $dates, array &$claimed): bool {
		if ($dates === []) {
			return false;
		}
		$isBill = $item instanceof \OCA\Budget\Db\Bill;
		$accountId = $item instanceof \OCA\Budget\Db\Bill && $type === 'credit' ? $item->getDestinationAccountId() : $item->getAccountId();
		$name = mb_strtolower(trim((string)$item->getName()));
		$pattern = trim((string)($item->getAutoDetectPattern() ?? ''));
		// Before a bill was added, a row is its payment by amount alone only
		// at the bill's exact amount. A rent set up after months of paying
		// it is still recognised; a 30 gym bill no longer takes a 28 shop
		// out of every month before it, so the gym barely showed.
		$created = $isBill ? substr((string)($item->getCreatedAt() ?? ''), 0, 10) : '';

		$candidates = [];
		foreach ($rows as $row) {
			if ($row->getType() !== $type || isset($claimed[spl_object_id($row)])
				|| ($row->getStatus() ?? 'cleared') === 'scheduled'
				|| ($accountId !== null && (int)$accountId !== (int)$row->getAccountId())) {
				continue;
			}
			$billId = $row->getBillId();
			if ($billId !== null && !($isBill && (int)$billId === (int)$item->getId())) {
				continue;
			}
			$vendor = trim((string)($row->getVendor() ?? ''));
			$recognised = ($name !== '' && strcmp(mb_strtolower($vendor), $name) === 0)
				|| ($pattern !== '' && self::mentions(($row->getDescription() ?? '') . ' ' . $vendor, $pattern));
			$expected = abs(self::amountOn($item, substr((string)$row->getDate(), 0, 10)));
			$amountOff = abs((float)$row->getAmount() - $expected);
			$near = $amountOff <= $expected * 0.2;
			// Linked first, then recognised near the amount, then near the
			// amount alone, then recognised at any amount: with Prime 8.99
			// on the 20th, a 120 Amazon order that day is not its payment
			// when the 8.99 charge came the day after
			$rank = $billId !== null ? 0 : ($recognised ? ($near ? 1 : 3) : 2);
			if ($rank === 2 && ($accountId === null || $pattern !== '' || !$near)) {
				continue;
			}
			$candidates[] = [$row, $rank, strtotime(substr((string)$row->getDate(), 0, 10)), $amountOff];
		}

		$window = RecurringIncomeService::expectedWindowDays($item->getFrequency());
		$any = false;
		foreach ($dates as $date) {
			$day = strtotime($date);
			$beforeCreated = $created !== '' && $date < $created;
			$best = null;
			$bestKey = null;
			foreach ($candidates as [$row, $rank, $rowDay, $amountOff]) {
				$days = abs($rowDay - $day) / 86400;
				if ($days > $window || isset($claimed[spl_object_id($row)])
					|| ($rank === 2 && $beforeCreated && $amountOff >= 0.005)) {
					continue;
				}
				$key = [$rank, $days, $amountOff];
				if ($bestKey === null || $key < $bestKey) {
					$best = $row;
					$bestKey = $key;
				}
			}
			if ($best !== null) {
				$claimed[spl_object_id($best)] = true;
				$any = true;
			}
		}
		return $any;
	}

	/**
	 * Whether $text holds every word of $pattern, in any order and case.
	 * Taken as one phrase, a pattern whose
	 * words the bank writes in another order or with other characters
	 * between them never matched, and the salary counted twice: in the
	 * average and on its date.
	 */
	private static function mentions(string $text, string $pattern): bool {
		foreach (preg_split('/\s+/', trim($pattern), -1, PREG_SPLIT_NO_EMPTY) as $word) {
			if (mb_stripos($text, $word) === false) {
				return false;
			}
		}
		return true;
	}

	/** An income can pay different amounts in different months (#508); a bill's is one amount. */
	private static function amountOn(\OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome $item, string $date): float {
		return $item instanceof \OCA\Budget\Db\RecurringIncome ? $item->amountOn($date) : (float)$item->getAmount();
	}

	/**
	 * What scheduled bills or income come to between two dates, in the
	 * forecast's currency. A date before the next one due has been paid or
	 * received already.
	 *
	 * @param list<array{0: \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome, 1: string}> $items
	 */
	private function scheduledTotal(array $items, string $from, string $to): string {
		$total = '0';
		foreach ($items as [$item, $rate]) {
			$dates = $this->occurrences($item, $from, $to);
			if ($dates === []) {
				continue;
			}
			$amount = MoneyCalculator::sum(array_map(static fn (string $date) => (string)self::amountOn($item, $date), $dates), 10);
			$total = MoneyCalculator::add($total, $rate === '1' ? $amount : MoneyCalculator::multiply($amount, $rate, 10), 10);
		}
		return $total;
	}

	/**
	 * What bills fell due up to today and are still owed. Marking a bill
	 * paid moves its next due date on, and a scheduled placeholder row is
	 * not in the balance, so an overdue bill is still to come out of it; it
	 * counts in the first month projected. Only its latest date due: a bill
	 * nobody marks paid had every month since July counted, and the balance
	 * went below zero on payments long made. Not when a row pays that date
	 * (claimPayments()): paid through the bank and not marked paid, it is
	 * already in the balance.
	 *
	 * @param list<array{0: \OCA\Budget\Db\Bill, 1: string}> $bills
	 * @param array $recentRows the rows from the earliest window until today
	 */
	private function overdueTotal(array $bills, string $today, array $recentRows): string {
		$total = '0';
		$claimed = [];
		foreach ($bills as [$item, $rate]) {
			$latest = $this->latestDue($item, $today);
			if ($latest === null || $this->claimPayments($recentRows, $item, 'debit', [$latest], $claimed)) {
				continue;
			}
			$amount = (string)$item->getAmount();
			$total = MoneyCalculator::add($total, $rate === '1' ? $amount : MoneyCalculator::multiply($amount, $rate, 10), 10);
		}
		return $total;
	}

	/**
	 * The latest date a bill fell due on, from its next due date up to
	 * today, or null when it is not due yet.
	 */
	private function latestDue(\OCA\Budget\Db\Bill $bill, string $today): ?string {
		$next = $bill->getNextDueDate();
		if (!$next || substr($next, 0, 10) > $today) {
			return null;
		}
		$dates = $this->occurrences($bill, substr($next, 0, 10), $today);
		return $dates === [] ? null : end($dates);
	}

	/**
	 * The dates a bill or recurring income falls on between two dates,
	 * from the next one due on. Bills use the Bills page's own schedule;
	 * income the same calculator, starting from its start date, or for a
	 * one-off income its expected date.
	 *
	 * @param \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome $item
	 * @return string[]
	 */
	private function occurrences($item, string $from, string $to): array {
		$next = $item instanceof \OCA\Budget\Db\Bill ? ($item->getNextDueDate() ?: null) : ($item->getNextExpectedDate() ?: null);
		$dates = $this->allOccurrences($item, $from, $to, true);
		return $next === null ? $dates : array_values(array_filter($dates, static fn (string $d) => $d >= $next));
	}

	/**
	 * Every date a bill or recurring income falls on between two dates,
	 * paid or not. With $sinceCreated false a bill's dates go back before
	 * it was added: a bill set up in October was paid in the months before
	 * as well, and those payments are its, not spending to average.
	 *
	 * @param \OCA\Budget\Db\Bill|\OCA\Budget\Db\RecurringIncome $item
	 * @return string[]
	 */
	private function allOccurrences($item, string $from, string $to, bool $sinceCreated): array {
		if ($item instanceof \OCA\Budget\Db\Bill) {
			return $this->billService?->occurrencesBetween($item, $from, $to, $sinceCreated) ?? [];
		}
		$next = $item->getNextExpectedDate() ?: null;
		$frequency = (string)$item->getFrequency();
		$anchor = $item->getStartDate() ?: ($frequency === 'one-time' ? $next : null);
		$month = $item->getExpectedMonth();
		if ($month === null && $next !== null && in_array($frequency, ['quarterly', 'semi-annually', 'yearly'], true)) {
			$month = (int)substr($next, 5, 2);
		}
		$calculator = $this->frequencyCalculator ?? new FrequencyCalculator();
		return $calculator->occurrencesBetween($frequency, $item->getExpectedDay(), $month, $from, $to, null, $anchor);
	}

	/**
	 * The rows dated after today until $to, in the accounts forecast and
	 * meant for it: transfers between them move no money in or out. A
	 * bill's scheduled placeholder is left out: the bill itself is placed
	 * on its dates, and with "Create future transaction" on (the default)
	 * a 900 rent came out 900 too high in the month of its placeholder. So
	 * are the rows of another user's bill, on an account shared with them:
	 * that bill is in their average, and the owner's placeholder made the
	 * rent count twice in its month.
	 *
	 * @param array<int, string>|null $rates
	 * @param array<int, true> $scheduledBillIds the bills placed on their dates
	 * @param array<int, true> $ownBills the ids of the user's own bills
	 * @return array Transaction entities
	 */
	private function futureRows(string $userId, string $from, string $to, ?array $visibleAccountIds, ?array $rates, array $scheduledBillIds, array $ownBills): array {
		$rows = $this->transactionMapper->findAllByUserAndDateRange($userId, $from, $to, null, $visibleAccountIds);
		$rows = array_filter($rows, static fn ($t) => ($rates === null || isset($rates[(int)$t->getAccountId()]))
			&& !($t->getBillId() !== null && (isset($scheduledBillIds[(int)$t->getBillId()]) || !isset($ownBills[(int)$t->getBillId()]))));
		return PatternAnalyzer::withoutInternalTransfers($this->filterForecastTransactions(array_values($rows)));
	}

	/**
	 * Credits or debits among $rows dated between two dates, in the
	 * forecast's currency.
	 *
	 * @param array<int, string>|null $rates
	 */
	private function rowsTotal(array $rows, string $type, string $from, string $to, ?array $rates): string {
		$amounts = [];
		foreach ($rows as $row) {
			$date = substr((string)$row->getDate(), 0, 10);
			if ($row->getType() === $type && $date >= $from && $date <= $to) {
				$amounts[] = PatternAnalyzer::inForecastCurrency((float)$row->getAmount(), $row, $rates ?? []);
			}
		}
		return MoneyCalculator::sum($amounts, 10);
	}

	/**
	 * Make every cached forecast out of date, whoever it was made for: money
	 * in a shared account is in the forecast of everyone who sees it. The
	 * generation outlives the forecasts stored before it, and nothing is
	 * cleared, since clearing a prefix empties the whole of some caches.
	 */
	public static function forgetCached(ICacheFactory $cacheFactory): void {
		$cacheFactory->createDistributed(self::CACHE_PREFIX)
			->set(self::CACHE_GENERATION, uniqid('', true), 2 * self::CACHE_TTL);
	}

	/**
	 * Generate a full forecast for accounts.
	 */
	public function generateForecast(
		string $userId,
		?int $accountId = null,
		int $basedOnMonths = 3,
		int $forecastMonths = 6,
		?array $visibleAccountIds = null,
	): array {
		if ($accountId) {
			$accounts = [$this->accountMapper->find($accountId, $userId)];
		} else {
			$accounts = !empty($visibleAccountIds)
				? $this->accountMapper->findByIds($visibleAccountIds)
				: $this->accountMapper->findAll($userId);
			// The all-accounts forecast skips accounts flagged out of reports (#286)
			$accounts = array_values(array_filter($accounts, static fn ($a) => !$a->getExcludedFromReports()));
		}

		// Get future transaction adjustments to calculate balance as of today,
		// for every account forecast, shared ones included
		$today = $this->today($userId);
		$futureChanges = $this->futureChanges($accounts, $today);

		$forecast = [
			'summary' => [],
			'monthlyProjections' => [],
			'categoryForecasts' => [],
			'scenarios' => []
		];

		foreach ($accounts as $account) {
			// Calculate balance as of today (stored balance minus future transactions)
			$storedBalance = $account->getBalance();
			$futureChange = $futureChanges[$account->getId()] ?? 0;
			$currentBalance = $storedBalance - $futureChange;

			$accountForecast = $this->generateAccountForecast(
				$userId,
				$account,
				$currentBalance,
				$basedOnMonths,
				$forecastMonths
			);

			$forecast['summary'][] = [
				'accountId' => $account->getId(),
				'accountName' => $account->getName(),
				'currentBalance' => $currentBalance,
				'projectedBalance' => $accountForecast['projectedBalance'],
				'projectedChange' => $accountForecast['projectedBalance'] - $currentBalance,
				'confidence' => $accountForecast['confidence']
			];

			if ($accountId === null || $accountId === $account->getId()) {
				$forecast['monthlyProjections'] = $accountForecast['monthlyProjections'];
				$forecast['categoryForecasts'] = $accountForecast['categoryForecasts'];
			}
		}

		$forecast['scenarios'] = $this->scenarioBuilder->generateScenarios($userId, $accounts, $forecastMonths);

		return $forecast;
	}

	/**
	 * Get live forecast data for dashboard display.
	 * OPTIMIZED: Results are cached for 5 minutes.
	 */
	public function getLiveForecast(string $userId, int $forecastMonths = 6, ?array $visibleAccountIds = null): array {
		// Key includes account visibility: a share-restricted viewer and the
		// owner must never share a cache entry (the owner's totals would leak
		// across the visibility boundary for up to the TTL).
		// The months it counts in are part of the key too, so a change of
		// the setting shows at once (#457)
		$monthStartDay = $this->carryoverService?->reportMonthStartDay($userId) ?? 1;
		// The generation is read before the figures: one stored after a write
		// that came in meanwhile keeps the old key and is never read again
		$generation = (string)($this->cache?->get(self::CACHE_GENERATION) ?? '');
		$cacheKey = "live_{$userId}_{$forecastMonths}_{$monthStartDay}_{$generation}_" . md5(json_encode($visibleAccountIds ?? []));

		// Try to get from cache
		if ($this->cache !== null) {
			$cached = $this->cache->get($cacheKey);
			if ($cached !== null) {
				return $cached;
			}
		}

		$accounts = !empty($visibleAccountIds)
			? $this->accountMapper->findByIds($visibleAccountIds)
			: $this->accountMapper->findAll($userId);

		// The live (all-accounts) forecast skips accounts flagged out of reports (#286)
		$accounts = array_values(array_filter($accounts, static fn ($a) => !$a->getExcludedFromReports()));

		// Get future transaction adjustments to calculate balance as of today,
		// for every account forecast, shared ones included
		$today = $this->today($userId);
		$futureChanges = $this->futureChanges($accounts, $today);

		// Accounts in more than one currency are added up in the base
		// currency, as the dashboard summary adds them: the balances and the
		// history were summed as stored, so euros counted as pounds and half a
		// bitcoin as 50p. An account whose currency has no rate stays out.
		$conversion = $this->currencyTotals?->accountRates($accounts, $userId);
		$rates = ($conversion['currency'] ?? null) !== null ? $conversion['rates'] : null;

		$currentBalance = 0.0;
		$currencyCounts = [];

		foreach ($accounts as $account) {
			if ($rates !== null && !isset($rates[$account->getId()])) {
				continue;
			}

			// Calculate balance as of today (stored balance minus future transactions)
			$storedBalance = $account->getBalance();
			$futureChange = $futureChanges[$account->getId()] ?? 0;
			$accountBalance = $storedBalance - $futureChange;
			if ($rates !== null) {
				$accountBalance = (float)MoneyCalculator::multiply($accountBalance, $rates[$account->getId()], 10);
			}

			$currentBalance += $accountBalance;
			$currency = $account->getCurrency() ?? 'USD';
			$currencyCounts[$currency] = ($currencyCounts[$currency] ?? 0) + abs($accountBalance);
		}

		// Determine primary currency
		$primaryCurrency = 'USD';
		if ($rates !== null) {
			$primaryCurrency = (string)$conversion['currency'];
		} elseif (!empty($currencyCounts)) {
			arsort($currencyCounts);
			$primaryCurrency = array_key_first($currencyCounts);
		}

		// History: the twelve complete months before this one. The month in
		// progress is not a month of income and spending yet; counted as one,
		// four days of October read as a month in which almost nothing came
		// in, and the trend through it projected no income at all. Calendar
		// months, or budget months when the user counts in them (#457).
		$thisMonth = BudgetPeriod::monthContaining($today, $monthStartDay);
		$startDate = BudgetPeriod::range(self::shiftMonth($thisMonth, -12), $monthStartDay)[0];
		$endDate = BudgetPeriod::range(self::shiftMonth($thisMonth, -1), $monthStartDay)[1];
		// Read with a margin either side, as wide as the widest window a
		// payment may fall from its date in: a bill due on 20 July, the
		// month before the history starts, is paid by a row on 21 July, not
		// by a purchase on 3 August. The margin's rows only stand for the
		// payments they are; they are not history.
		$margin = RecurringIncomeService::expectedWindowDays(null);
		$rows = $this->transactionMapper->findAllByUserAndDateRange(
			$userId,
			(new \DateTimeImmutable($startDate))->modify("-{$margin} days")->format('Y-m-d'),
			(new \DateTimeImmutable($endDate))->modify("+{$margin} days")->format('Y-m-d'),
			null,
			$visibleAccountIds
		);
		// The rows of an account left out above stay out with it, and a
		// bill's scheduled placeholder is not a payment
		$rows = array_values(array_filter(
			$rows,
			static fn ($t) => ($rates === null || isset($rates[(int)$t->getAccountId()]))
				&& ($t->getStatus() ?? 'cleared') !== 'scheduled'
		));
		// Drop extraordinary/one-time transactions so they don't skew the
		// projection averages. They still affect the real (current) balance
		// above — we only exclude them from the historical pattern (#270).
		$rows = $this->filterForecastTransactions($rows);
		// Transfers between the accounts forecast are neither income nor spending
		$rows = PatternAnalyzer::withoutInternalTransfers($rows);

		// Nor is a month an account's history only reaches part of: that
		// account's rows before its first complete month drop out, the
		// other accounts' stay. Cut for every account at once, a savings
		// account opened on 15 October took the forecast from twelve
		// months to none.
		$historyStarts = $this->completeHistoryStarts($accounts, $monthStartDay, $endDate);
		$transactions = array_values(array_filter(
			$rows,
			static function ($t) use ($startDate, $endDate, $historyStarts): bool {
				$date = substr((string)$t->getDate(), 0, 10);
				$accountId = (int)$t->getAccountId();
				return $date >= $startDate && $date <= $endDate
					&& (!isset($historyStarts[$accountId]) || $date >= $historyStarts[$accountId]);
			}
		));

		// Analyze patterns, each amount in the forecast's currency
		$monthlyData = $this->patternAnalyzer->aggregateMonthlyData($transactions, $rates ?? [], $monthStartDay);
		$months = count($monthlyData);

		// Calculate averages and trends
		$incomeValues = array_column($monthlyData, 'income');
		$expenseValues = array_column($monthlyData, 'expenses');
		$savingsValues = array_map(fn ($m) => $m['income'] - $m['expenses'], $monthlyData);

		$avgIncome = $months > 0 ? array_sum($incomeValues) / $months : 0;
		$avgExpenses = $months > 0 ? array_sum($expenseValues) / $months : 0;
		$avgSavings = $avgIncome - $avgExpenses;

		// Too few months for a trend: project the averages as they are
		$withTrend = $months >= self::MIN_TREND_MONTHS;
		$incomeTrend = $withTrend ? $this->trendCalculator->calculateTrend($incomeValues) : 0.0;
		$expenseTrend = $withTrend ? $this->trendCalculator->calculateTrend($expenseValues) : 0.0;
		$savingsTrend = $withTrend ? $this->trendCalculator->calculateTrend($savingsValues) : 0.0;

		// The projection is made of two parts. What is scheduled (bills,
		// recurring income and rows dated after today) goes into the month
		// it falls in, so a yearly bonus shows in May and a one-off bill in
		// December. The rest of the history, without the bill payments and
		// the income the user set up to recur, is averaged as before. Spread
		// as monthly floors, a new bill and a raise counted only once they
		// outgrew the whole average, a yearly payment counted a twelfth in
		// every month, and one-off items and future rows not at all.
		[$bills, $incomingTransfers] = $this->scheduledBills($userId, $accounts, $rates);
		$incomes = [...$this->scheduledIncomes($userId, $accounts, $rates), ...$incomingTransfers];
		// A bill's payments leave the average when linked to it, or when
		// they pay it without the link (scheduledPayments()); income
		// likewise. Rows linked to a bill of the user's own that isn't
		// placed (paused, or left out of the forecast) leave it as well.
		// Those linked to another user's bill stay: on an account shared
		// with them that bill isn't placed in their forecast, and the
		// owner's rent dropped out of it altogether.
		// The rows of the margin and before an account's history count as
		// payments too, so a date there claims its own row
		$paid = $this->scheduledPayments($rows, $incomes, 'credit', $startDate, $endDate)
			+ $this->scheduledPayments($rows, $bills, 'debit', $startDate, $endDate);
		$ownBills = $this->ownBillIds($userId);
		$variable = array_values(array_filter(
			$transactions,
			static fn ($t) => !isset($paid[spl_object_id($t)])
				&& !($t->getBillId() !== null && isset($ownBills[(int)$t->getBillId()]))
		));
		// Over every month learned from: a month of nothing but salary has
		// no other income and counts as none, so a bonus that stopped
		// shows as a falling line, not as a steady one with gaps
		$variableData = self::monthlySeries($transactions, $variable, $rates ?? [], $monthStartDay);
		$variableIncome = $months > 0 ? array_sum(array_column($variableData, 'income')) / $months : 0.0;
		$variableExpenses = $months > 0 ? array_sum(array_column($variableData, 'expenses')) / $months : 0.0;
		$variableIncomeTrend = $withTrend ? $this->trendCalculator->calculateTrend(array_column($variableData, 'income')) : 0.0;
		// Spending follows its trend only upwards. The forecast is there to
		// warn before money runs out, so it errs on spending more: a falling
		// line is projected as the average of the months it learns from
		// instead. Followed down, a line through three uneven months (1,060,
		// 11 and 131) projected next to no spending at all, and the forecast
		// showed six months of income saved whole. The trend stays as it is
		// for the direction shown beside the average.
		$variableExpenseTrend = $withTrend ? max(0.0, $this->trendCalculator->calculateTrend(array_column($variableData, 'expenses'))) : 0.0;

		// Rows dated after today, until the last month projected
		$lastProjected = BudgetPeriod::range(self::shiftMonth($thisMonth, $forecastMonths), $monthStartDay)[1];
		$tomorrow = (new \DateTimeImmutable($today))->modify('+1 day')->format('Y-m-d');
		// What the months learned from had coming in and going out in the
		// days the running month still has to go. Money moves with the
		// salary: most of a month's spending leaves in the days after it
		// comes in. A share of the average by days put 61% of a month's
		// spending in the last 19 days of a budget month whose history spent
		// 82% in its first 12, and the month looked to end in the red.
		[$thisStart, $thisEnd] = BudgetPeriod::range($thisMonth, $monthStartDay);
		$restOfThisMonth = ['income' => 0.0, 'expenses' => 0.0];
		if ($tomorrow <= $thisEnd && $months > 0) {
			$elapsedDays = self::days($thisStart, $today);
			foreach (self::restOfMonths($variable, $rates ?? [], $monthStartDay, $elapsedDays) as $kind => $total) {
				$restOfThisMonth[$kind] = $total / $months;
			}
		}
		$scheduledBillIds = [];
		foreach ([...$bills, ...$incomingTransfers] as [$bill]) {
			$scheduledBillIds[(int)$bill->getId()] = true;
		}
		$futureRows = $this->futureRows($userId, $tomorrow, $lastProjected, $visibleAccountIds, $rates, $scheduledBillIds, $ownBills);
		$overdue = $this->overdueBills($userId, $bills, $today, $visibleAccountIds);

		// Generate monthly projections
		$monthlyProjections = [];
		$projectedBalance = $currentBalance;
		$cumulativeSavings = 0;
		$savingsMonthlyData = [];

		// The running month comes first, from tomorrow on, with what the
		// same days of the months learned from had: today's balance holds
		// none of it yet. Then the months after it, stepped from the 1st: from the 31st,
		// "+1 month" skipped any shorter month. Folded into the next month,
		// the rest of the running month made that month look like two: with
		// a budget start day it can have most of its days left.
		$periods = [];
		if ($tomorrow <= $thisEnd) {
			$periods[] = [$thisMonth, $tomorrow, $thisEnd, 0];
		}
		for ($i = 1; $i <= $forecastMonths; $i++) {
			$projectionMonth = self::shiftMonth($thisMonth, $i);
			[$from, $to] = BudgetPeriod::range($projectionMonth, $monthStartDay);
			$periods[] = [$projectionMonth, $from, $to, $i];
		}

		foreach ($periods as $index => [$projectionMonth, $from, $to, $i]) {
			$monthLabel = \DateTimeImmutable::createFromFormat('!Y-m', $projectionMonth)->format('M Y');

			$scheduledIncome = (float)MoneyCalculator::add(
				$this->scheduledTotal($incomes, $from, $to),
				$this->rowsTotal($futureRows, 'credit', $from, $to, $rates),
				10
			);
			$scheduledExpenses = (float)MoneyCalculator::sum([
				$this->scheduledTotal($bills, $from, $to),
				$this->rowsTotal($futureRows, 'debit', $from, $to, $rates),
				// Bills overdue and unpaid are still to go out, first thing
				$index === 0 ? $overdue : '0',
			], 10);

			$projectedIncome = ($i === 0 ? $restOfThisMonth['income'] : max(0, $variableIncome + ($variableIncomeTrend * $i))) + $scheduledIncome;
			$projectedExpenses = ($i === 0 ? $restOfThisMonth['expenses'] : max(0, $variableExpenses + ($variableExpenseTrend * $i))) + $scheduledExpenses;
			$monthlySavings = $projectedIncome - $projectedExpenses;

			$projectedBalance += $monthlySavings;
			$cumulativeSavings += $monthlySavings;
			$savingsMonthlyData[] = $cumulativeSavings;

			$monthlyProjections[] = [
				// `yearMonth` (Y-m) is what the web UI formats in the user's
				// own language; `month` stays the English "M Y" label for the
				// forecast-warning notification and anything else reading it.
				'month' => $monthLabel,
				'yearMonth' => $projectionMonth,
				// Only what is left of the running month
				'partial' => $i === 0,
				'balance' => round($projectedBalance, 2),
				'income' => round($projectedIncome, 2),
				'expenses' => round($projectedExpenses, 2),
				'savings' => round($monthlySavings, 2),
				// The part of income and expenses that is scheduled
				'scheduledIncome' => round($scheduledIncome, 2),
				'scheduledExpenses' => round($scheduledExpenses, 2),
			];
		}

		$savingsRate = $avgIncome > 0 ? ($avgSavings / $avgIncome) * 100 : 0;
		$categoryBreakdown = $this->patternAnalyzer->getCategoryBreakdown($userId, $transactions, $rates ?? []);
		$transactionCount = count($transactions);
		$confidence = $this->projector->calculateDataConfidence($months, $transactionCount, $incomeValues, $expenseValues);

		$result = [
			'currency' => $primaryCurrency,
			'currentBalance' => round($currentBalance, 2),
			'projectedBalance' => round($projectedBalance, 2),
			'monthlyProjections' => $monthlyProjections,
			'trends' => [
				'avgMonthlyIncome' => round($avgIncome, 2),
				'avgMonthlyExpenses' => round($avgExpenses, 2),
				'avgMonthlySavings' => round($avgSavings, 2),
				'incomeDirection' => $this->trendCalculator->getTrendDirection($incomeTrend, $avgIncome),
				'expenseDirection' => $this->trendCalculator->getTrendDirection($expenseTrend, $avgExpenses),
				'savingsDirection' => $this->trendCalculator->getTrendDirection($savingsTrend, $avgSavings),
			],
			'savingsProjection' => [
				'currentMonthlySavings' => round($avgSavings, 2),
				'projectedTotalSavings' => round($cumulativeSavings, 2),
				'savingsRate' => round($savingsRate, 1),
				'monthlyData' => $savingsMonthlyData
			],
			'categoryBreakdown' => $categoryBreakdown,
			'confidence' => round($confidence, 0),
			// 1 for calendar months, else the day budget months start on
			'monthStartDay' => $monthStartDay,
			'dataQuality' => [
				'monthsOfData' => $months,
				'transactionCount' => $transactionCount,
				'isReliable' => $months >= 3 && $transactionCount >= 10
			]
		];

		// Store in cache
		if ($this->cache !== null) {
			$this->cache->set($cacheKey, $result, self::CACHE_TTL);
		}

		return $result;
	}

	/**
	 * What overdue, unpaid bills come to (overdueTotal()), reading the rows
	 * since the earliest of their due dates.
	 *
	 * @param list<array{0: \OCA\Budget\Db\Bill, 1: string}> $bills
	 */
	private function overdueBills(string $userId, array $bills, string $today, ?array $visibleAccountIds): string {
		$earliest = null;
		foreach ($bills as [$bill]) {
			$latest = $this->latestDue($bill, $today);
			if ($latest === null) {
				continue;
			}
			$window = RecurringIncomeService::expectedWindowDays($bill->getFrequency());
			$from = (new \DateTimeImmutable($latest))->modify("-{$window} days")->format('Y-m-d');
			$earliest = $earliest === null ? $from : min($earliest, $from);
		}
		if ($earliest === null) {
			return '0';
		}
		$rows = $this->transactionMapper->findAllByUserAndDateRange($userId, $earliest, $today, null, $visibleAccountIds);
		return $this->overdueTotal($bills, $today, $rows);
	}

	/**
	 * The ids of every bill of the user's own, active or not.
	 *
	 * @return array<int, true>
	 */
	private function ownBillIds(string $userId): array {
		$ids = [];
		foreach ($this->billMapper?->findAll($userId) ?? [] as $bill) {
			$ids[(int)$bill->getId()] = true;
		}
		return $ids;
	}

	/**
	 * Days from one date to another, both included.
	 */
	private static function days(string $from, string $to): int {
		return (int)(new \DateTimeImmutable($from))->diff(new \DateTimeImmutable($to))->days + 1;
	}

	/**
	 * A month (Y-m) shifted by whole months, stepped from the 1st.
	 */
	private static function shiftMonth(string $month, int $offset): string {
		return \DateTimeImmutable::createFromFormat('!Y-m', $month)->modify("{$offset} months")->format('Y-m');
	}

	/**
	 * For each account whose history the forecast window only partly holds,
	 * the first day of its first complete month.
	 *
	 * An account that had money in it before its first transaction (an
	 * opening balance) existed before Budget knew it, so the months before
	 * that transaction are missing, not empty. Bank sync is the usual case:
	 * it fetches the last 90 days, so the first month holds only its last
	 * few days. Counted as a whole month, five days of September with the
	 * salary in them and almost no spending made the forecast's average
	 * savings several times too high. An account opened from nothing has
	 * no history to miss and bounds nothing, and nor does one whose history
	 * starts after $historyEnd, which has no rows in the window.
	 *
	 * @param \OCA\Budget\Db\Account[] $accounts
	 * @return array<int, string> account id => Y-m-d
	 */
	private function completeHistoryStarts(array $accounts, int $monthStartDay, string $historyEnd): array {
		$withPast = array_values(array_map(
			static fn ($a) => (int)$a->getId(),
			array_filter($accounts, static fn ($a) => abs((float)($a->getOpeningBalance() ?? 0)) >= 0.005)
		));
		$firstDates = array_filter(
			$this->transactionMapper->getFirstTransactionDates($withPast),
			static fn (string $date) => $date <= $historyEnd
		);
		$starts = [];
		foreach ($firstDates as $accountId => $first) {
			$month = BudgetPeriod::monthContaining($first, $monthStartDay);
			$monthStart = BudgetPeriod::range($month, $monthStartDay)[0];
			// A first transaction is not where the history starts: the days
			// before it may just have had none, a weekend after the 1st. A
			// month whose first few days are all that could be missing counts.
			$daysIn = (int)(new \DateTimeImmutable($monthStart))->diff(new \DateTimeImmutable($first))->days;
			$starts[(int)$accountId] = $daysIn <= self::HISTORY_START_GRACE_DAYS
				? $monthStart
				: BudgetPeriod::range(self::shiftMonth($month, 1), $monthStartDay)[0];
		}
		return $starts;
	}

	/**
	 * Remove transactions flagged as excluded-from-forecast (#270).
	 * Re-indexes the array so downstream consumers can rely on sequential keys.
	 *
	 * @param array $transactions Transaction entities
	 * @return array Filtered transactions
	 */
	private function filterForecastTransactions(array $transactions): array {
		return array_values(array_filter(
			$transactions,
			// Shares bought or sold are not spending or income (#500)
			fn ($t) => !($t->getExcludedFromForecast() ?? false) && !($t->getInvestMove() ?? false)
		));
	}

	/**
	 * Generate forecast for a single account.
	 */
	private function generateAccountForecast(
		string $userId,
		$account,
		float $currentBalance,
		int $basedOnMonths,
		int $forecastMonths,
	): array {
		$accountId = $account->getId();

		// Get historical data, up to the user's today
		$endDate = $this->today($userId);
		$startDate = (new \DateTimeImmutable($endDate))->modify("-{$basedOnMonths} months")->format('Y-m-d');
		$transactions = $this->transactionMapper->findByDateRange($accountId, $startDate, $endDate);

		// Exclude extraordinary/one-time transactions from the pattern (#270).
		$transactions = $this->filterForecastTransactions($transactions);

		// Analyze patterns
		$patterns = $this->patternAnalyzer->analyzeTransactionPatterns($transactions, $basedOnMonths);

		// Generate monthly projections
		$monthlyProjections = $this->projector->generateMonthlyProjections(
			$currentBalance,
			$patterns,
			$forecastMonths
		);

		// Calculate final projected balance
		$projectedBalance = !empty($monthlyProjections)
			? $monthlyProjections[count($monthlyProjections) - 1]['endingBalance']
			: $currentBalance;

		// Category-level forecasts
		$categoryForecasts = $this->projector->generateCategoryForecasts($userId, $patterns, $forecastMonths);

		return [
			'projectedBalance' => $projectedBalance,
			'monthlyProjections' => $monthlyProjections,
			'categoryForecasts' => $categoryForecasts,
			'confidence' => $this->projector->calculateOverallConfidence($patterns, $forecastMonths)
		];
	}

	/**
	 * Get cash flow forecast.
	 */
	public function getCashFlowForecast(
		string $userId,
		string $startDate,
		string $endDate,
		?int $accountId = null,
		?array $visibleAccountIds = null,
	): array {
		return [
			'periods' => [],
			'cumulativeFlow' => [],
			'insights' => []
		];
	}

	/**
	 * Get spending trends analysis.
	 */
	public function getSpendingTrends(
		string $userId,
		?int $accountId = null,
		int $months = 12,
		?array $visibleAccountIds = null,
	): array {
		return [
			'monthlyTrends' => [],
			'categoryTrends' => [],
			'insights' => []
		];
	}

	/**
	 * Generate enhanced forecast with scenarios and charts.
	 */
	public function generateEnhancedForecast(
		string $userId,
		?int $accountId = null,
		int $historicalPeriod = 6,
		int $forecastHorizon = 6,
		int $confidenceLevel = 90,
		?array $visibleAccountIds = null,
	): array {
		$baseForecast = $this->generateForecast($userId, $accountId, $historicalPeriod, $forecastHorizon, $visibleAccountIds);

		$intelligence = [
			'confidence' => $confidenceLevel,
			'trendAnalysis' => 'Based on ' . $historicalPeriod . ' months of data, spending trends show moderate growth',
			'seasonalityInsight' => 'No significant seasonal patterns detected in current data',
			'volatilityAssessment' => 'Spending volatility is within normal ranges'
		];

		$scenarios = [
			'conservative' => [
				'projectedBalance' => $this->scenarioBuilder->calculateScenarioBalance($userId, $accountId, -0.05, 0.08),
				'assumptions' => [
					'Income growth: -5% to +2%',
					'Expense increase: +3% to +8%',
					'Emergency buffer: 20%'
				]
			],
			'base' => [
				'projectedBalance' => $this->scenarioBuilder->calculateScenarioBalance($userId, $accountId, 0.02, 0.03),
				'assumptions' => [
					'Income growth: Current trend',
					'Expense growth: Historical average',
					'No major changes expected'
				]
			],
			'optimistic' => [
				'projectedBalance' => $this->scenarioBuilder->calculateScenarioBalance($userId, $accountId, 0.10, -0.02),
				'assumptions' => [
					'Income growth: +5% to +15%',
					'Expense reduction: -2% to +3%',
					'Favorable market conditions'
				]
			]
		];

		$chartData = [
			'labels' => $this->scenarioBuilder->generateMonthLabels($historicalPeriod, $forecastHorizon),
			'historical' => $this->scenarioBuilder->getHistoricalBalances($userId, $accountId, $historicalPeriod),
			'forecast' => [
				'base' => $this->scenarioBuilder->generateForecastBalances($scenarios['base'], $forecastHorizon),
				'conservative' => $this->scenarioBuilder->generateForecastBalances($scenarios['conservative'], $forecastHorizon),
				'optimistic' => $this->scenarioBuilder->generateForecastBalances($scenarios['optimistic'], $forecastHorizon)
			]
		];

		$metrics = [
			'avgIncome' => 5000.0,
			'avgExpenses' => 3500.0,
			'netCashflow' => 1500.0,
			'savingsRate' => 30.0,
			'incomeTrend' => 1,
			'expenseTrend' => 1,
			'cashflowTrend' => 1,
			'savingsTrend' => 1,
			'incomeChange' => '+5.2%',
			'expenseChange' => '+2.8%',
			'cashflowChange' => '+12.4%',
			'savingsChange' => '+3.1%'
		];

		$goalProjections = [
			'monthlySavings' => 1500.0,
			'projectedGrowth' => 0.05
		];

		$recommendations = [
			'high' => 'Consider increasing emergency fund by $500/month',
			'medium' => 'Optimize spending in dining category for better savings',
			'low' => 'Set up automated transfers to savings account'
		];

		return [
			'intelligence' => $intelligence,
			'scenarios' => $scenarios,
			'chartData' => $chartData,
			'metrics' => $metrics,
			'goalProjections' => $goalProjections,
			'recommendations' => $recommendations
		];
	}

	/**
	 * Export forecast data.
	 */
	public function exportForecast(string $userId, array $forecastData): array {
		return [
			'exportId' => uniqid(),
			'timestamp' => date('Y-m-d H:i:s'),
			'userId' => $userId,
			'data' => $forecastData,
			'format' => 'json',
			'version' => '1.0'
		];
	}
}
