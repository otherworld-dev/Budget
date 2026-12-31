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
 * @method int|null getTransactionId() null for a split of an expense without a transaction (getExpenseId())
 * @method void setTransactionId(?int $transactionId)
 * @method int|null getExpenseId() the SharedExpense split, when there is no transaction
 * @method void setExpenseId(?int $expenseId)
 * @method int getContactId()
 * @method void setContactId(int $contactId)
 * @method float getAmount()
 * @method void setAmount(float $amount)
 * @method bool getIsSettled()
 * @method void setIsSettled(bool $isSettled)
 * @method string|null getNotes()
 * @method void setNotes(?string $notes)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string|null getCurrency()
 * @method void setCurrency(?string $currency)
 * @method float|null getPayerShare() the payer's own part when this contact paid, null for everyone else
 * @method void setPayerShare(?float $payerShare)
 * @method int|null getSettlementId() the settlement that settled it, null while open or settled before 3.6.0
 * @method void setSettlementId(?int $settlementId)
 */
class ExpenseShare extends Entity implements JsonSerializable {
	protected $userId;
	protected $transactionId;
	protected $contactId;
	protected $amount;
	protected $isSettled;
	protected $notes;
	protected $createdAt;
	protected $currency;
	protected $expenseId;
	protected $payerShare;
	protected $settlementId;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('transactionId', 'integer');
		$this->addType('expenseId', 'integer');
		$this->addType('contactId', 'integer');
		$this->addType('amount', 'float');
		$this->addType('isSettled', 'boolean');
		$this->addType('payerShare', 'float');
		$this->addType('settlementId', 'integer');
	}

	/** Whether this contact paid the expense, so the split is what the user owes them */
	public function isPayer(): bool {
		return $this->getPayerShare() !== null;
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'userId' => $this->getUserId(),
			'transactionId' => $this->getTransactionId(),
			'contactId' => $this->getContactId(),
			'amount' => $this->getAmount(),
			'isSettled' => $this->getIsSettled(),
			'notes' => $this->getNotes(),
			'createdAt' => $this->getCreatedAt(),
			'currency' => $this->getCurrency(),
			'expenseId' => $this->getExpenseId(),
			'payerShare' => $this->getPayerShare(),
			'settlementId' => $this->getSettlementId(),
		];
	}
}
