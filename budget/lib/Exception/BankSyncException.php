<?php

declare(strict_types=1);

namespace OCA\Budget\Exception;

/**
 * A bank connection that was refused or failed, with a message written for
 * the person connecting it: it says what to do and holds no address with
 * credentials in it. The controller shows it as it is, where any other
 * exception's message only goes to the log.
 */
class BankSyncException extends \InvalidArgumentException {
}
