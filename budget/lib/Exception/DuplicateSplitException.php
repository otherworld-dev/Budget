<?php

declare(strict_types=1);

namespace OCA\Budget\Exception;

/**
 * A linked contact seems to have recorded the same expense on their side
 * already, so saving it would count the debt twice.
 */
class DuplicateSplitException extends \RuntimeException {
	/**
	 * @param string $contactName who recorded it
	 * @param string $description their expense
	 * @param string $date its date, empty when they can no longer see it
	 */
	public function __construct(
		public readonly string $contactName,
		public readonly string $description,
		public readonly string $date,
	) {
		parent::__construct('This expense is already recorded by a linked contact');
	}
}
