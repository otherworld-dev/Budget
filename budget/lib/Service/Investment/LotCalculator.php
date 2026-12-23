<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Investment;

/**
 * Works out one security's lots, sales and gains from its history (#500).
 *
 * Nothing here is stored: every read replays the whole history, so editing
 * or deleting an old entry corrects everything after it. Pure bcmath on
 * strings, no database, no clock.
 *
 * The rules:
 *  - Entries run in date order. Within a day a stock split comes first (a
 *    broker applies it before trading opens, so that day's trades are in new
 *    shares), then buys, then everything else in the order it was entered,
 *    so shares bought and sold on one day don't depend on which was typed
 *    in first.
 *  - A sale uses up the oldest lots first (FIFO).
 *  - A trade is worth quantity times price, rounded to the currency's
 *    smallest unit, as the broker books it.
 *  - Fees and tax on a buy are part of what the shares cost. Fees on a sale
 *    come off its proceeds. Tax withheld on a sale is not part of the gain
 *    (which is before tax); it is reported apart.
 *  - A partly sold lot gives up its share of the cost, rounded, and keeps
 *    the rest, so the parts always add up to what was paid. The same goes
 *    for a sale's proceeds over the lots it used.
 */
final class LotCalculator {
	/** Decimals of a quantity or a price */
	public const UNIT_SCALE = 8;

	/** Decimals carried while working something out */
	private const WORK_SCALE = 24;

	private const DAY_ORDER = ['split' => 0, 'buy' => 1];

	/**
	 * A stored or typed number as a decimal string at $scale places, rounded
	 * half away from zero. SQLite hands decimals back as floats, which this
	 * brings back to what was entered.
	 */
	public static function dec(string|float|int|null $value, int $scale = self::UNIT_SCALE): string {
		if ($value === null || $value === '') {
			$value = '0';
		}
		if (is_float($value) || (is_string($value) && stripos($value, 'e') !== false)) {
			$value = sprintf('%.' . self::UNIT_SCALE . 'F', (float)$value);
		}
		return self::round((string)$value, $scale);
	}

	/** Round half away from zero, which bcmath alone doesn't do (it cuts off) */
	private static function round(string $value, int $scale): string {
		$half = '0.' . str_repeat('0', $scale) . '5';
		$rounded = bccomp($value, '0', self::WORK_SCALE) < 0
			? bcsub($value, $half, $scale)
			: bcadd($value, $half, $scale);
		// bcmath can answer "-0.00"
		return bccomp($rounded, '0', $scale) === 0 ? bcadd('0', '0', $scale) : $rounded;
	}

	/**
	 * Quantity times price in the currency's smallest unit.
	 */
	public static function gross(string|float|null $quantity, string|float|null $price, int $decimals): string {
		return self::round(bcmul(self::dec($quantity), self::dec($price), self::WORK_SCALE), $decimals);
	}

	/**
	 * What an entry does to the cash account: negative for money out.
	 *
	 * @param array<string, mixed> $entry see calculate()
	 */
	public static function cashEffect(array $entry, int $decimals): string {
		$fees = self::dec($entry['fees'] ?? null, $decimals);
		$tax = self::dec($entry['tax'] ?? null, $decimals);
		$amount = self::dec($entry['amount'] ?? null, $decimals);
		return match ($entry['type']) {
			'buy' => bcsub('0', bcadd(bcadd(self::gross($entry['quantity'], $entry['price'], $decimals), $fees, $decimals), $tax, $decimals), $decimals),
			'sell' => bcsub(bcsub(self::gross($entry['quantity'], $entry['price'], $decimals), $fees, $decimals), $tax, $decimals),
			'dividend' => bcsub($amount, $tax, $decimals),
			'fee' => bcsub('0', $amount, $decimals),
			default => self::round('0', $decimals),
		};
	}

	/**
	 * Replay the history of one security.
	 *
	 * @param list<array{id: int, type: string, date: string, quantity?: mixed, price?: mixed, fees?: mixed, tax?: mixed, amount?: mixed, ratioNew?: mixed, ratioOld?: mixed}> $entries in any order
	 * @param int $decimals the currency's decimals
	 * @param bool $strict refuse a history that oversells. Otherwise the shares
	 *                     that were never held are sold at no cost and the sale carries 'oversold'
	 * @return array{quantity: string, cost: string, averagePrice: ?string, lots: list<array<string, mixed>>, sales: list<array<string, mixed>>, realisedGain: string, dividends: string, fees: string, tax: string, invested: string, timeline: list<array{date: string, quantity: string, cost: string}>, splits: list<array{date: string, new: string, old: string}>}
	 * @throws OversoldException
	 */
	public static function calculate(array $entries, int $decimals, bool $strict = true): array {
		$zero = self::round('0', $decimals);
		$lots = [];
		$sales = [];
		$splits = [];
		$timeline = [];
		$realised = $dividends = $fees = $tax = $invested = $zero;

		foreach (self::inOrder($entries) as $entry) {
			switch ($entry['type']) {
				case 'buy':
					$cost = bcsub('0', self::cashEffect($entry, $decimals), $decimals);
					$quantity = self::dec($entry['quantity']);
					$lots[] = [
						'id' => $entry['id'],
						'date' => $entry['date'],
						'boughtQuantity' => $quantity,
						'price' => self::dec($entry['price']),
						'fees' => self::dec($entry['fees'] ?? null, $decimals),
						'tax' => self::dec($entry['tax'] ?? null, $decimals),
						'boughtCost' => $cost,
						'quantity' => $quantity,
						'cost' => $cost,
					];
					$invested = bcadd($invested, $cost, $decimals);
					break;
				case 'sell':
					$sale = self::sell($entry, $lots, $decimals, $strict);
					$sales[] = $sale;
					$realised = bcadd($realised, $sale['gain'], $decimals);
					$tax = bcadd($tax, $sale['tax'], $decimals);
					break;
				case 'dividend':
					$dividends = bcadd($dividends, self::dec($entry['amount'], $decimals), $decimals);
					$tax = bcadd($tax, self::dec($entry['tax'] ?? null, $decimals), $decimals);
					break;
				case 'fee':
					$fees = bcadd($fees, self::dec($entry['amount'], $decimals), $decimals);
					break;
				case 'split':
					$new = self::dec($entry['ratioNew']);
					$old = self::dec($entry['ratioOld']);
					if (bccomp($new, '0', self::UNIT_SCALE) <= 0 || bccomp($old, '0', self::UNIT_SCALE) <= 0) {
						break;
					}
					$splits[] = ['date' => $entry['date'], 'new' => $new, 'old' => $old];
					$lots = self::splitLots($lots, $new, $old);
					break;
			}

			$state = ['date' => $entry['date']] + self::held($lots, $decimals);
			if ($timeline !== [] && $timeline[count($timeline) - 1]['date'] === $entry['date']) {
				array_pop($timeline);
			}
			$timeline[] = $state;
		}

		$held = self::held($lots, $decimals);
		return [
			'quantity' => $held['quantity'],
			'cost' => $held['cost'],
			'averagePrice' => self::average($held['cost'], $held['quantity']),
			'lots' => array_map(static fn (array $lot) => $lot + ['averagePrice' => self::average($lot['cost'], $lot['quantity'])], array_values($lots)),
			'sales' => $sales,
			'realisedGain' => $realised,
			'dividends' => $dividends,
			'fees' => $fees,
			'tax' => $tax,
			'invested' => $invested,
			'timeline' => $timeline,
			'splits' => $splits,
		];
	}

	/**
	 * What the holding was worth at the end of each of $dates.
	 *
	 * The price is the latest one typed in on or before the day. A stock
	 * split after it adjusts it (100 before a 4 for 1 split is 25 after), so
	 * the value doesn't jump until somebody types in a new price; a price
	 * dated on the day of a split is already in new shares. With no price
	 * yet, the holding counts at cost and 'priced' is false.
	 *
	 * @param array{timeline: list<array{date: string, quantity: string, cost: string}>, splits: list<array{date: string, new: string, old: string}>} $result from calculate()
	 * @param list<array{date: string, price: mixed}> $prices in any order
	 * @param string[] $dates ascending
	 * @return array<string, array{quantity: string, cost: string, price: ?string, priceDate: ?string, priced: bool, value: string}> by date
	 */
	public static function valueOn(array $result, array $prices, array $dates, int $decimals): array {
		usort($prices, static fn (array $a, array $b) => strcmp($a['date'], $b['date']));
		$timeline = $result['timeline'];
		$splits = $result['splits'];
		$zero = self::round('0', $decimals);

		// Prices and splits as one stream, the split first on a shared day
		$steps = [];
		foreach ($splits as $split) {
			$steps[] = [$split['date'], 0, $split];
		}
		foreach ($prices as $price) {
			$steps[] = [$price['date'], 1, $price];
		}
		usort($steps, static fn (array $a, array $b) => [$a[0], $a[1]] <=> [$b[0], $b[1]]);

		$values = [];
		$state = ['quantity' => self::round('0', self::UNIT_SCALE), 'cost' => $zero];
		$price = $priceDate = null;
		$t = $s = 0;
		foreach ($dates as $date) {
			for (; $t < count($timeline) && $timeline[$t]['date'] <= $date; $t++) {
				$state = $timeline[$t];
			}
			for (; $s < count($steps) && $steps[$s][0] <= $date; $s++) {
				[$day, $kind, $step] = $steps[$s];
				if ($kind === 1) {
					$price = self::dec($step['price']);
					$priceDate = $day;
				} elseif ($price !== null) {
					$price = bcdiv(bcmul($price, $step['old'], self::WORK_SCALE), $step['new'], self::WORK_SCALE);
				}
			}
			$values[$date] = [
				'quantity' => $state['quantity'],
				'cost' => $state['cost'],
				'price' => $price === null ? null : self::round($price, self::UNIT_SCALE),
				'priceDate' => $priceDate,
				'priced' => $price !== null,
				'value' => $price === null
					? $state['cost']
					: self::round(bcmul($state['quantity'], $price, self::WORK_SCALE), $decimals),
			];
		}
		return $values;
	}

	/**
	 * @param list<array<string, mixed>> $entries
	 * @return list<array<string, mixed>>
	 */
	private static function inOrder(array $entries): array {
		usort($entries, static fn (array $a, array $b) => [$a['date'], self::DAY_ORDER[$a['type']] ?? 2, $a['id']]
			<=> [$b['date'], self::DAY_ORDER[$b['type']] ?? 2, $b['id']]);
		return $entries;
	}

	/**
	 * Take a sale out of the oldest lots.
	 *
	 * @param array<string, mixed> $entry
	 * @param list<array<string, mixed>> $lots changed in place
	 * @return array<string, mixed>
	 */
	private static function sell(array $entry, array &$lots, int $decimals, bool $strict): array {
		$quantity = self::dec($entry['quantity']);
		$held = self::held($lots, $decimals)['quantity'];
		$oversold = bccomp($quantity, $held, self::UNIT_SCALE) > 0;
		if ($oversold && $strict) {
			throw new OversoldException($entry['date'], $held, $quantity);
		}

		$gross = self::gross($quantity, $entry['price'], $decimals);
		$proceeds = bcsub($gross, self::dec($entry['fees'] ?? null, $decimals), $decimals);
		$left = $quantity;
		$soldSoFar = '0';
		$paidSoFar = self::round('0', $decimals);
		$used = [];
		$cost = $paidSoFar;

		$take = function (?array $lot, string $units, string $lotCost) use (&$used, &$cost, &$left, &$soldSoFar, &$paidSoFar, $quantity, $proceeds, $decimals): void {
			$left = bcsub($left, $units, self::UNIT_SCALE);
			$soldSoFar = bcadd($soldSoFar, $units, self::UNIT_SCALE);
			// The lots' shares of the proceeds are differences of a running
			// total, so they add up to it whatever the rounding
			$upToHere = self::round(bcdiv(bcmul($proceeds, $soldSoFar, self::WORK_SCALE), $quantity, self::WORK_SCALE), $decimals);
			$share = bcsub($upToHere, $paidSoFar, $decimals);
			$paidSoFar = $upToHere;
			$cost = bcadd($cost, $lotCost, $decimals);
			$used[] = [
				'buyId' => $lot['id'] ?? null,
				'buyDate' => $lot['date'] ?? null,
				'quantity' => $units,
				'cost' => $lotCost,
				'proceeds' => $share,
				'gain' => bcsub($share, $lotCost, $decimals),
			];
		};

		while ($lots !== [] && bccomp($left, '0', self::UNIT_SCALE) > 0) {
			$lot = $lots[0];
			if (bccomp($lot['quantity'], $left, self::UNIT_SCALE) <= 0) {
				array_shift($lots);
				$take($lot, $lot['quantity'], $lot['cost']);
				continue;
			}
			$lotCost = self::round(bcdiv(bcmul($lot['cost'], $left, self::WORK_SCALE), $lot['quantity'], self::WORK_SCALE), $decimals);
			$lots[0]['quantity'] = bcsub($lot['quantity'], $left, self::UNIT_SCALE);
			$lots[0]['cost'] = bcsub($lot['cost'], $lotCost, $decimals);
			$take($lot, $left, $lotCost);
		}
		if (bccomp($left, '0', self::UNIT_SCALE) > 0) {
			// Only a history the app would have refused gets here
			$take(null, $left, self::round('0', $decimals));
		}

		return [
			'id' => $entry['id'],
			'date' => $entry['date'],
			'quantity' => $quantity,
			'price' => self::dec($entry['price']),
			'gross' => $gross,
			'fees' => self::dec($entry['fees'] ?? null, $decimals),
			'tax' => self::dec($entry['tax'] ?? null, $decimals),
			'proceeds' => $proceeds,
			'cost' => $cost,
			'gain' => bcsub($proceeds, $cost, $decimals),
			'lots' => $used,
			'oversold' => $oversold,
		];
	}

	/**
	 * Turn every lot into new shares. Each lot gets the difference of a
	 * rounded running total, so the lots add up to the whole holding split
	 * at once and a 1 for 3 split doesn't leave dust behind.
	 *
	 * @param list<array<string, mixed>> $lots
	 * @return list<array<string, mixed>>
	 */
	private static function splitLots(array $lots, string $new, string $old): array {
		$before = '0';
		$after = self::round('0', self::UNIT_SCALE);
		foreach ($lots as $i => $lot) {
			$before = bcadd($before, $lot['quantity'], self::UNIT_SCALE);
			$upToHere = self::round(bcdiv(bcmul($before, $new, self::WORK_SCALE), $old, self::WORK_SCALE), self::UNIT_SCALE);
			$lots[$i]['quantity'] = bcsub($upToHere, $after, self::UNIT_SCALE);
			$after = $upToHere;
		}
		return $lots;
	}

	/**
	 * @param list<array<string, mixed>> $lots
	 * @return array{quantity: string, cost: string}
	 */
	private static function held(array $lots, int $decimals): array {
		$quantity = self::round('0', self::UNIT_SCALE);
		$cost = self::round('0', $decimals);
		foreach ($lots as $lot) {
			$quantity = bcadd($quantity, $lot['quantity'], self::UNIT_SCALE);
			$cost = bcadd($cost, $lot['cost'], $decimals);
		}
		return ['quantity' => $quantity, 'cost' => $cost];
	}

	private static function average(string $cost, string $quantity): ?string {
		return bccomp($quantity, '0', self::UNIT_SCALE) > 0
			? self::round(bcdiv($cost, $quantity, self::WORK_SCALE), self::UNIT_SCALE)
			: null;
	}
}
