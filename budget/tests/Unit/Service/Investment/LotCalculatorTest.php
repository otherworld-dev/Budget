<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service\Investment;

use OCA\Budget\Service\Investment\LotCalculator;
use OCA\Budget\Service\Investment\OversoldException;
use PHPUnit\Framework\TestCase;

class LotCalculatorTest extends TestCase {
	private int $nextId = 0;

	protected function setUp(): void {
		$this->nextId = 0;
	}

	private function entry(string $type, string $date, array $more = []): array {
		return ['id' => ++$this->nextId, 'type' => $type, 'date' => $date] + $more;
	}

	private function buy(string $date, mixed $quantity, mixed $price, mixed $fees = '0', mixed $tax = '0'): array {
		return $this->entry('buy', $date, compact('quantity', 'price', 'fees', 'tax'));
	}

	private function sell(string $date, mixed $quantity, mixed $price, mixed $fees = '0', mixed $tax = '0'): array {
		return $this->entry('sell', $date, compact('quantity', 'price', 'fees', 'tax'));
	}

	private function split(string $date, string $ratioNew, string $ratioOld): array {
		return $this->entry('split', $date, compact('ratioNew', 'ratioOld'));
	}

	/** The example in #500: 300 on the first lot, 20 on the second */
	public function testSaleUsesTheOldestLotsFirst(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100'),
			$this->buy('2026-02-10', '10', '120'),
			$this->sell('2026-03-10', '12', '130'),
		], 2);

		$this->assertSame('320.00', $result['realisedGain']);
		$sale = $result['sales'][0];
		$this->assertSame('1560.00', $sale['proceeds']);
		$this->assertSame('1240.00', $sale['cost']);
		$this->assertSame([[1, '10.00000000', '300.00'], [2, '2.00000000', '20.00']],
			array_map(static fn (array $lot) => [$lot['buyId'], $lot['quantity'], $lot['gain']], $sale['lots']));

		$this->assertSame('8.00000000', $result['quantity']);
		$this->assertSame('960.00', $result['cost']);
		$this->assertSame('120.00000000', $result['averagePrice']);
		$this->assertCount(1, $result['lots']);
		$this->assertSame(2, $result['lots'][0]['id']);
	}

	public function testFeesAndTaxOnABuyAreCostAndFeesOnASaleReduceTheProceeds(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100', '9.90', '5'),
			$this->sell('2026-03-10', '5', '130', '4.95', '20'),
		], 2);

		$sale = $result['sales'][0];
		$this->assertSame('645.05', $sale['proceeds']);
		$this->assertSame('507.45', $sale['cost']);
		$this->assertSame('137.60', $sale['gain']);
		$this->assertSame('507.45', $result['cost']);
		// Withheld tax is reported apart, not taken off the gain
		$this->assertSame('20.00', $result['tax']);
	}

	public function testPartialLotsAddUpToWhatWasPaid(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '3', '10', '1'),
			$this->sell('2026-02-01', '1', '12'),
			$this->sell('2026-02-02', '1', '12'),
			$this->sell('2026-02-03', '1', '12'),
		], 2);

		$costs = array_column($result['sales'], 'cost');
		$this->assertSame(['10.33', '10.34', '10.33'], $costs);
		$this->assertSame('0.00', $result['cost']);
		$this->assertSame('0.00000000', $result['quantity']);
		$this->assertNull($result['averagePrice']);
		$this->assertSame([], $result['lots']);
		$this->assertSame('5.00', $result['realisedGain']);
	}

	/** Many small sales with awkward numbers: nothing appears or is lost */
	public function testNoRoundingDriftOverManySales(): void {
		$entries = [];
		$paid = '0';
		for ($i = 1; $i <= 12; $i++) {
			$entries[] = $buy = $this->buy(sprintf('2025-%02d-01', $i), '7.33333333', '13.37', '0.99');
			$paid = bcsub($paid, LotCalculator::cashEffect($buy, 2), 2);
		}
		$received = '0';
		for ($i = 1; $i <= 87; $i++) {
			$entries[] = $sell = $this->sell('2026-01-02', '1.00000001', '14.11', '0.07');
			$received = bcadd($received, LotCalculator::cashEffect($sell, 2), 2);
		}
		$result = LotCalculator::calculate($entries, 2);

		$this->assertSame(bcsub(bcsub($received, $paid, 2), '0', 2), bcsub($result['realisedGain'], $result['cost'], 2));
		foreach ($result['sales'] as $sale) {
			$this->assertSame($sale['proceeds'], array_reduce($sale['lots'], static fn (string $sum, array $lot) => bcadd($sum, $lot['proceeds'], 2), '0.00'));
			$this->assertSame($sale['cost'], array_reduce($sale['lots'], static fn (string $sum, array $lot) => bcadd($sum, $lot['cost'], 2), '0.00'));
			$this->assertSame($sale['gain'], array_reduce($sale['lots'], static fn (string $sum, array $lot) => bcadd($sum, $lot['gain'], 2), '0.00'));
		}
	}

	public function testStockSplitChangesTheSharesNotTheCost(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100'),
			$this->split('2026-02-01', '4', '1'),
			$this->sell('2026-03-01', '20', '30'),
		], 2);

		$this->assertSame('100.00', $result['realisedGain']);
		$this->assertSame('20.00000000', $result['quantity']);
		$this->assertSame('500.00', $result['cost']);
		$this->assertSame('25.00000000', $result['averagePrice']);
	}

	public function testReverseSplitWithAnUnevenRatioLeavesNoDust(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '1'),
			$this->buy('2026-01-11', '10', '1'),
			$this->split('2026-02-01', '1', '3'),
		], 2);

		$this->assertSame('6.66666667', $result['quantity']);
		$this->assertSame(['3.33333333', '3.33333334'], array_column($result['lots'], 'quantity'));
		$this->assertSame('20.00', $result['cost']);
	}

	public function testOnOneDayTheSplitComesFirstThenBuysThenSales(): void {
		// Entered back to front
		$sell = $this->sell('2026-02-01', '45', '30');
		$buy = $this->buy('2026-02-01', '5', '26');
		$split = $this->split('2026-02-01', '4', '1');
		$old = $this->buy('2026-01-10', '10', '100');
		$result = LotCalculator::calculate([$sell, $buy, $split, $old], 2);

		$this->assertSame('0.00000000', $result['quantity']);
		// 45 at 30, less 1000 for the old lot and 130 for the new one, which the split left alone
		$this->assertSame('220.00', $result['realisedGain']);
	}

	public function testSalesOnOneDayRunInTheOrderEntered(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '1', '10'),
			$this->buy('2026-01-11', '1', '20'),
			$this->sell('2026-02-01', '1', '30'),
			$this->sell('2026-02-01', '1', '40'),
		], 2);
		$this->assertSame(['20.00', '20.00'], array_column($result['sales'], 'gain'));
		$this->assertSame([3, 4], array_column($result['sales'], 'id'));
	}

	public function testSellingMoreThanWasHeldThatDayIsRefused(): void {
		$entries = [
			$this->buy('2026-01-10', '10', '100'),
			$this->sell('2026-02-10', '10.00000001', '130'),
			// Bought later: no help on the day
			$this->buy('2026-03-10', '10', '100'),
		];
		try {
			LotCalculator::calculate($entries, 2);
			$this->fail('expected a refusal');
		} catch (OversoldException $e) {
			$this->assertSame('2026-02-10', $e->date);
			$this->assertSame('10.00000000', $e->held);
			$this->assertSame('10.00000001', $e->wanted);
		}
	}

	/** Restored or damaged data must still open */
	public function testLenientModeSellsTheMissingSharesAtNoCost(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '1', '100'),
			$this->sell('2026-02-10', '2', '130'),
		], 2, false);

		$sale = $result['sales'][0];
		$this->assertTrue($sale['oversold']);
		$this->assertSame('160.00', $sale['gain']);
		$this->assertNull($sale['lots'][1]['buyId']);
		$this->assertSame('0.00000000', $result['quantity']);
	}

	public function testDividendsAndFeesAreAddedUpApart(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100'),
			$this->entry('dividend', '2026-02-10', ['amount' => '12.50', 'tax' => '2.50']),
			$this->entry('fee', '2026-02-11', ['amount' => '3']),
		], 2);
		$this->assertSame(['12.50', '3.00', '2.50', '0.00'], [$result['dividends'], $result['fees'], $result['tax'], $result['realisedGain']]);
	}

	public function testFractionsAndEightDecimalMoney(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '0.12345678', '0.00012345'),
			$this->sell('2026-02-10', '0.12345678', '0.00022345'),
		], 8);
		$this->assertSame('0.00001235', $result['sales'][0]['gain']);
	}

	/** SQLite answers decimals as floats */
	public function testFloatsFromTheDatabaseAreReadBackExactly(): void {
		$this->assertSame('0.10000000', LotCalculator::dec(0.1));
		$this->assertSame('0.00000001', LotCalculator::dec(1.0E-8));
		$this->assertSame('0.00000001', LotCalculator::dec('1.0E-8'));
		$this->assertSame('1234567.12345678', LotCalculator::dec(1234567.12345678));
		$this->assertSame('0.00', LotCalculator::dec(null, 2));
	}

	public function testRoundsHalfAwayFromZero(): void {
		$this->assertSame('1.01', LotCalculator::dec('1.005', 2));
		$this->assertSame('-1.01', LotCalculator::dec('-1.005', 2));
		$this->assertSame('0.00', LotCalculator::dec('-0.004', 2));
		$this->assertSame('3', LotCalculator::dec('2.5', 0));
	}

	public function testCashEffect(): void {
		$this->assertSame('-1014.90', LotCalculator::cashEffect($this->buy('2026-01-01', '10', '100', '9.90', '5'), 2));
		$this->assertSame('985.10', LotCalculator::cashEffect($this->sell('2026-01-01', '10', '100', '9.90', '5'), 2));
		$this->assertSame('10.00', LotCalculator::cashEffect($this->entry('dividend', '2026-01-01', ['amount' => '12.5', 'tax' => '2.5']), 2));
		$this->assertSame('-3.00', LotCalculator::cashEffect($this->entry('fee', '2026-01-01', ['amount' => '3']), 2));
		$this->assertSame('0.00', LotCalculator::cashEffect($this->split('2026-01-01', '2', '1'), 2));
	}

	// ==================== valueOn ====================

	public function testValueFollowsTheLatestPriceOnOrBeforeEachDay(): void {
		$result = LotCalculator::calculate([$this->buy('2026-01-10', '10', '100')], 2);
		$values = LotCalculator::valueOn($result, [
			['date' => '2026-03-01', 'price' => '120'],
			['date' => '2026-02-01', 'price' => '90'],
		], ['2026-01-01', '2026-01-10', '2026-02-15', '2026-03-01', '2026-04-01'], 2);

		$this->assertSame(['0.00', '1000.00', '900.00', '1200.00', '1200.00'], array_column($values, 'value'));
		$this->assertFalse($values['2026-01-10']['priced']);
		$this->assertTrue($values['2026-04-01']['priced']);
		$this->assertSame('2026-03-01', $values['2026-04-01']['priceDate']);
	}

	public function testAStockSplitAdjustsEarlierPricesButNotOneOfItsOwnDay(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100'),
			$this->split('2026-02-01', '4', '1'),
		], 2);
		$old = LotCalculator::valueOn($result, [['date' => '2026-01-20', 'price' => '110']], ['2026-01-20', '2026-02-01'], 2);
		$this->assertSame(['1100.00', '1100.00'], array_column($old, 'value'));
		$this->assertSame('27.50000000', $old['2026-02-01']['price']);

		$same = LotCalculator::valueOn($result, [['date' => '2026-02-01', 'price' => '30']], ['2026-02-01'], 2);
		$this->assertSame('1200.00', $same['2026-02-01']['value']);
	}

	public function testValueAfterEverythingWasSoldIsZero(): void {
		$result = LotCalculator::calculate([
			$this->buy('2026-01-10', '10', '100'),
			$this->sell('2026-01-12', '10', '110'),
		], 2);
		$values = LotCalculator::valueOn($result, [['date' => '2026-01-11', 'price' => '105']], ['2026-01-11', '2026-01-12'], 2);
		$this->assertSame(['1050.00', '0.00'], array_column($values, 'value'));
	}
}
