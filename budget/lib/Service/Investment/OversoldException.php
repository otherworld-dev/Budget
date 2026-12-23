<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Investment;

/**
 * A history in which a sale sells more than was held on its date.
 */
class OversoldException extends \DomainException {
	/**
	 * @param string $date the sale's date
	 * @param string $held what was held just before it
	 * @param string $wanted what it sells
	 */
	public function __construct(
		public readonly string $date,
		public readonly string $held,
		public readonly string $wanted,
	) {
		parent::__construct("Sale on {$date} sells {$wanted} but only {$held} were held");
	}
}
