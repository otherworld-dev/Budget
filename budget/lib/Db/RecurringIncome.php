<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method string getName()
 * @method void setName(string $name)
 * @method string|null getDescription()
 * @method void setDescription(?string $description)
 * @method float getAmount()
 * @method void setAmount(float $amount)
 * @method string getFrequency()
 * @method void setFrequency(string $frequency)
 * @method int|null getExpectedDay()
 * @method void setExpectedDay(?int $expectedDay)
 * @method int|null getExpectedMonth()
 * @method void setExpectedMonth(?int $expectedMonth)
 * @method int|null getCategoryId()
 * @method void setCategoryId(?int $categoryId)
 * @method int|null getAccountId()
 * @method void setAccountId(?int $accountId)
 * @method string|null getSource()
 * @method void setSource(?string $source)
 * @method string|null getAutoDetectPattern()
 * @method void setAutoDetectPattern(?string $autoDetectPattern)
 * @method bool getIsActive()
 * @method void setIsActive(bool $isActive)
 * @method string|null getLastReceivedDate()
 * @method void setLastReceivedDate(?string $lastReceivedDate)
 * @method string|null getNextExpectedDate()
 * @method void setNextExpectedDate(?string $nextExpectedDate)
 * @method string|null getStartDate()
 * @method void setStartDate(?string $startDate)
 * @method string|null getNotes()
 * @method void setNotes(?string $notes)
 * @method bool getAutoCreateEnabled()
 * @method void setAutoCreateEnabled(bool $autoCreateEnabled)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method bool getExcludedFromForecast()
 * @method void setExcludedFromForecast(bool $excludedFromForecast)
 * @method string|null getMonthAmounts()
 * @method void setMonthAmounts(?string $monthAmounts)
 * @method string|null getReceivedUndoState()
 * @method void setReceivedUndoState(?string $receivedUndoState)
 */
class RecurringIncome extends Entity implements JsonSerializable {
	protected $userId;
	protected $name;
	protected $description;
	protected $amount;
	protected $frequency;        // monthly, weekly, yearly, quarterly, biweekly
	protected $expectedDay;      // Day of month (1-31) or day of week (1-7) for weekly
	protected $expectedMonth;    // Month (1-12) for yearly income
	protected $categoryId;
	protected $accountId;
	protected $source;           // Income source (employer name, dividend source, etc.)
	protected $autoDetectPattern;
	protected $isActive;
	protected $autoCreateEnabled;
	protected $lastReceivedDate;
	protected $nextExpectedDate;
	protected $startDate;        // Recurrence anchor: weekly/biweekly occurrences fall on startDate + n*interval (#363)
	protected $notes;
	protected $createdAt;
	protected $excludedFromForecast;   // Extraordinary recurring item: keep its transactions out of the forecast
	protected $receivedUndoState;      // JSON snapshot of the last markReceived, so undo really reverts it; internal, never serialized raw

	protected $monthAmounts;           // JSON {"3": 120.5}: what it pays in months that differ from amount (#508)

	/** How many months apart the payments of the less than monthly schedules fall */
	private const MONTHS_APART = ['quarterly' => 3, 'semi-annually' => 6, 'yearly' => 12];

	// Non-persisted: the account's currency, set by RecurringIncomeService for API responses
	protected ?string $currency = null;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('amount', 'float');
		$this->addType('expectedDay', 'integer');
		$this->addType('expectedMonth', 'integer');
		$this->addType('categoryId', 'integer');
		$this->addType('accountId', 'integer');
		$this->addType('isActive', 'boolean');
		$this->addType('autoCreateEnabled', 'boolean');
		$this->addType('excludedFromForecast', 'boolean');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'userId' => $this->getUserId(),
			'name' => $this->getName(),
			'description' => $this->getDescription(),
			'amount' => $this->getAmount(),
			'monthAmounts' => (object)$this->amountsByMonth(),
			// What the next payment is expected to be
			'nextAmount' => $this->amountOn($this->getNextExpectedDate()),
			'frequency' => $this->getFrequency(),
			'expectedDay' => $this->getExpectedDay(),
			'expectedMonth' => $this->getExpectedMonth(),
			'categoryId' => $this->getCategoryId(),
			'accountId' => $this->getAccountId(),
			'source' => $this->getSource(),
			'autoDetectPattern' => $this->getAutoDetectPattern(),
			'isActive' => $this->getIsActive(),
			'autoCreateEnabled' => $this->getAutoCreateEnabled(),
			'lastReceivedDate' => $this->getLastReceivedDate(),
			'nextExpectedDate' => $this->getNextExpectedDate(),
			'startDate' => $this->getStartDate(),
			'notes' => $this->getNotes(),
			'createdAt' => $this->getCreatedAt(),
			'excludedFromForecast' => $this->getExcludedFromForecast() ?? false,
			'canUndoReceived' => $this->canUndoReceived(),
			// The date before the next one was skipped, not received (#399)
			'lastOccurrenceSkipped' => UndoSnapshotSkips::setAside($this->getReceivedUndoState()),
			'currency' => $this->getCurrency(),
		];
	}

	/**
	 * The amounts of the months that differ from the usual one (#508).
	 *
	 * @return array<int, float> month (1-12) => amount
	 */
	public function amountsByMonth(): array {
		$raw = $this->getMonthAmounts();
		if ($raw === null || $raw === '' || $this->getFrequency() === 'one-time') {
			return [];
		}
		$amounts = [];
		foreach ((array)json_decode($raw, true) as $month => $amount) {
			if ((int)$month >= 1 && (int)$month <= 12 && is_numeric($amount) && (float)$amount > 0) {
				$amounts[(int)$month] = (float)$amount;
			}
		}
		return $amounts;
	}

	/** What a payment expected on $date comes to: every place that needs the amount of one payment asks here. */
	public function amountOn(?string $date): float {
		$usual = (float)$this->getAmount();
		if ($date === null || $date === '') {
			return $usual;
		}
		return $this->amountsByMonth()[(int)substr($date, 5, 2)] ?? $usual;
	}

	/** What a payment comes to on average over a year, for monthly equivalents. */
	public function averageAmount(): float {
		$byMonth = $this->amountsByMonth();
		$usual = (float)$this->getAmount();
		if ($byMonth === []) {
			return $usual;
		}
		$first = (int)($this->getExpectedMonth() ?: (int)substr((string)$this->getNextExpectedDate(), 5, 2) ?: 1);
		$apart = self::MONTHS_APART[$this->getFrequency()] ?? 1;
		$total = 0.0;
		$payments = intdiv(12, $apart);
		for ($i = 0; $i < $payments; $i++) {
			$total += $byMonth[($first - 1 + $i * $apart) % 12 + 1] ?? $usual;
		}
		return $total / $payments;
	}

	/** Whether it pays at least monthly, so any one month has an amount of its own. */
	public function paysEveryMonth(): bool {
		return !isset(self::MONTHS_APART[$this->getFrequency()]) && $this->getFrequency() !== 'one-time';
	}

	public function getCurrency(): ?string {
		return $this->currency;
	}

	public function setCurrency(?string $currency): void {
		$this->currency = $currency;
	}

	/**
	 * Whether the last receipt can be reverted: it left a snapshot behind,
	 * and no skip since has set it aside (#399)
	 */
	public function canUndoReceived(): bool {
		return $this->getReceivedUndoState() !== null && $this->getReceivedUndoState() !== ''
			&& !UndoSnapshotSkips::setAside($this->getReceivedUndoState());
	}
}
