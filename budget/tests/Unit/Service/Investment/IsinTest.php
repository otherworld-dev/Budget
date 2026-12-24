<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Service\Investment;

use OCA\Budget\Service\Investment\Isin;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class IsinTest extends TestCase {
	#[DataProvider('isins')]
	public function testIsValid(string $isin, bool $valid): void {
		$this->assertSame($valid, Isin::isValid(Isin::normalise($isin)));
	}

	public static function isins(): array {
		return [
			'Apple' => ['US0378331005', true],
			'BAE Systems' => ['GB0002634946', true],
			'iShares MSCI World' => ['IE00B4L5Y983', true],
			'SAP' => ['DE0007164600', true],
			'spaces and lower case' => [' ie00 b4l5 y983 ', true],
			'wrong check digit' => ['US0378331006', false],
			'two digits swapped' => ['US0378313005', false],
			'too short' => ['US037833100', false],
			'no country' => ['120378331005', false],
			'letter for a check digit' => ['US037833100A', false],
			'empty' => ['', false],
		];
	}
}
