<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * A shared expense a contact paid out of their own pocket, with no
 * transaction of the user's own behind it (#477). It only ever counts in the
 * shared expense balances, through its splits (ExpenseShare::getExpenseId()):
 * no account, report or budget reads it.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method string getDescription()
 * @method void setDescription(string $description)
 * @method string getDate()
 * @method void setDate(string $date)
 * @method string getAmount()
 * @method void setAmount(string $amount)
 * @method string getCurrency()
 * @method void setCurrency(string $currency)
 * @method string|null getNotes()
 * @method void setNotes(?string $notes)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string|null getUpdatedAt()
 * @method void setUpdatedAt(?string $updatedAt)
 */
class SharedExpense extends Entity implements JsonSerializable {
	protected $userId;
	protected $description;
	protected $date;
	protected $amount;
	protected $currency;
	protected $notes;
	protected $createdAt;
	protected $updatedAt;

	public function __construct() {
		$this->addType('id', 'integer');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'description' => $this->getDescription(),
			'date' => $this->getDate(),
			'amount' => (float)$this->getAmount(),
			'currency' => $this->getCurrency(),
			'notes' => $this->getNotes(),
			'createdAt' => $this->getCreatedAt(),
			'updatedAt' => $this->getUpdatedAt(),
		];
	}
}
