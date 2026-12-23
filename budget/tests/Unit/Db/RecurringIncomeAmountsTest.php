<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Db;

use OCA\Budget\Db\RecurringIncome;
use PHPUnit\Framework\TestCase;

/** Income that pays a different amount in some months (#508) */
class RecurringIncomeAmountsTest extends TestCase {
	private function income(string $frequency, ?string $monthAmounts, array $more = []): RecurringIncome {
		$income = new RecurringIncome();
		$income->setAmount(100.0);
		$income->setFrequency($frequency);
		$income->setMonthAmounts($monthAmounts);
		$income->setNextExpectedDate($more['next'] ?? '2027-03-15');
		$income->setExpectedMonth($more['month'] ?? null);
		return $income;
	}

	public function testAMonthWithoutAnAmountPaysTheUsualOne(): void {
		$income = $this->income('monthly', '{"3":120.5,"12":800}');

		$this->assertSame(120.5, $income->amountOn('2027-03-31'));
		$this->assertSame(800.0, $income->amountOn('2026-12-01'));
		$this->assertSame(100.0, $income->amountOn('2027-04-01'));
		$this->assertSame(100.0, $income->amountOn(null));
	}

	public function testBadStoredValuesAreIgnored(): void {
		foreach ([null, '', 'nonsense', '{"0":5,"13":5,"3":-1,"4":"x"}'] as $raw) {
			$income = $this->income('monthly', $raw);
			$this->assertSame([], $income->amountsByMonth());
			$this->assertSame(100.0, $income->averageAmount());
		}
	}

	public function testOneTimeIncomeHasOneAmount(): void {
		$this->assertSame(100.0, $this->income('one-time', '{"3":120}')->amountOn('2027-03-15'));
	}

	public function testAverageCountsOnlyTheMonthsItPaysIn(): void {
		$this->assertEqualsWithDelta(110.0, $this->income('monthly', '{"12":220}')->averageAmount(), 0.0001);
		// March, June, September, December
		$this->assertEqualsWithDelta(130.0, $this->income('quarterly', '{"6":220,"7":9999}')->averageAmount(), 0.0001);
		$this->assertEqualsWithDelta(150.0, $this->income('semi-annually', '{"8":200}', ['month' => 2])->averageAmount(), 0.0001);
		$this->assertEqualsWithDelta(500.0, $this->income('yearly', '{"3":500}')->averageAmount(), 0.0001);
	}

	public function testJsonCarriesTheNextPaymentsAmount(): void {
		$json = $this->income('monthly', '{"3":120.5}')->jsonSerialize();

		$this->assertSame(120.5, $json['nextAmount']);
		$this->assertSame('{"3":120.5}', json_encode($json['monthAmounts']));
		// An object even when empty, so the form never gets a list
		$this->assertSame('{}', json_encode($this->income('monthly', null)->jsonSerialize()['monthAmounts']));
	}
}
