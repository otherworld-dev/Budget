<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Investment;

/**
 * International Securities Identification Numbers (ISO 6166).
 */
final class Isin {
	/** Upper case, without the spaces some sites print between the parts */
	public static function normalise(string $isin): string {
		return strtoupper(preg_replace('/[\s-]+/', '', $isin) ?? '');
	}

	/**
	 * Two letters, nine letters or digits, and a check digit that fits: each
	 * letter counts as two digits (A is 10), and the whole runs through the
	 * Luhn check card numbers use.
	 */
	public static function isValid(string $isin): bool {
		if (preg_match('/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/', $isin) !== 1) {
			return false;
		}
		$digits = '';
		foreach (str_split($isin) as $char) {
			$digits .= ctype_digit($char) ? $char : (string)(ord($char) - 55);
		}
		$sum = 0;
		foreach (array_reverse(str_split($digits)) as $i => $digit) {
			$value = (int)$digit * ($i % 2 === 1 ? 2 : 1);
			$sum += $value > 9 ? $value - 9 : $value;
		}
		return $sum % 10 === 0;
	}
}
