<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * @method int getId()
 * @method void setId(int $id)
 * @method int getAccountId()
 * @method void setAccountId(int $accountId)
 * @method int|null getCategoryId()
 * @method void setCategoryId(?int $categoryId)
 * @method string getDate()
 * @method void setDate(string $date)
 * @method string getDescription()
 * @method void setDescription(string $description)
 * @method string|null getVendor()
 * @method void setVendor(?string $vendor)
 * @method float getAmount()
 * @method void setAmount(float $amount)
 * @method string getType()
 * @method void setType(string $type)
 * @method string|null getReference()
 * @method void setReference(?string $reference)
 * @method string|null getNotes()
 * @method void setNotes(?string $notes)
 * @method string|null getImportId()
 * @method void setImportId(?string $importId)
 * @method bool getReconciled()
 * @method void setReconciled(bool $reconciled)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string getUpdatedAt()
 * @method void setUpdatedAt(string $updatedAt)
 * @method int|null getLinkedTransactionId()
 * @method void setLinkedTransactionId(?int $linkedTransactionId)
 * @method bool getIsSplit()
 * @method void setIsSplit(bool $isSplit)
 * @method int|null getBillId()
 * @method void setBillId(?int $billId)
 * @method string|null getStatus()
 * @method void setStatus(?string $status)
 * @method bool getExcludedFromForecast()
 * @method void setExcludedFromForecast(bool $excludedFromForecast)
 * @method int|null getReconSessionId()
 * @method void setReconSessionId(?int $reconSessionId)
 * @method int|null getPensionContribId()
 * @method void setPensionContribId(?int $pensionContribId)
 * @method int|null getInvestTxId()
 * @method void setInvestTxId(?int $investTxId)
 * @method bool|null getInvestMove()
 * @method void setInvestMove(?bool $investMove)
 * @method string|null getImportVendor()
 * @method void setImportVendor(?string $importVendor)
 */
class Transaction extends Entity implements JsonSerializable {
	protected $accountId;
	protected $categoryId;
	protected $date;
	protected $description;
	protected $vendor;
	protected $amount;
	protected $type;
	protected $reference;
	protected $notes;
	protected $importId;
	protected $reconciled;
	protected $createdAt;
	protected $updatedAt;
	protected $linkedTransactionId;
	protected $isSplit;
	protected $billId;
	protected $status;
	protected $excludedFromForecast;
	protected $reconSessionId;   // reconciliation session this row was ticked into
	protected $pensionContribId; // pension contribution this bank leg funds (#304); excluded from spending
	protected $investTxId;       // investment transaction this is the cash side of (#500)
	protected $investMove;       // cash of a buy or a sale: money that changed form, excluded from spending and income
	// The payee as the file import stored it, '' for none, NULL when not
	// known (typed in, bank sync; migration 126 filled in the rows imported
	// before #399 from their payee then). Never changed by
	// an edit: a re-import under another mapping compares the line with it.
	// Not serialized: it is the import's own record, not something to show.
	protected $importVendor;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('accountId', 'integer');
		$this->addType('categoryId', 'integer');
		$this->addType('amount', 'float');
		$this->addType('reconciled', 'boolean');
		$this->addType('linkedTransactionId', 'integer');
		$this->addType('isSplit', 'boolean');
		$this->addType('billId', 'integer');
		$this->addType('excludedFromForecast', 'boolean');
		$this->addType('reconSessionId', 'integer');
		$this->addType('pensionContribId', 'integer');
		$this->addType('investTxId', 'integer');
		$this->addType('investMove', 'boolean');
	}

	/**
	 * Whether a pension or an investment accounts for this money. Such a row
	 * is spoken for: it is never offered or taken as a bill's payment, a
	 * transfer's other side, an income's arrival or another entry's cash.
	 */
	public function isBookedLeg(): bool {
		return $this->getPensionContribId() !== null || $this->getInvestTxId() !== null || $this->getInvestMove() === true;
	}

	/**
	 * Serialize the transaction to JSON format
	 * Returns all fields in camelCase format for frontend consumption
	 */
	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'accountId' => $this->getAccountId(),
			'categoryId' => $this->getCategoryId(),
			'date' => $this->getDate(),
			'description' => $this->getDescription(),
			'vendor' => $this->getVendor(),
			'amount' => $this->getAmount(),
			'type' => $this->getType(),
			'reference' => $this->getReference(),
			'notes' => $this->getNotes(),
			'importId' => $this->getImportId(),
			'reconciled' => $this->getReconciled(),
			'createdAt' => $this->getCreatedAt(),
			'updatedAt' => $this->getUpdatedAt(),
			'linkedTransactionId' => $this->getLinkedTransactionId(),
			'isSplit' => $this->getIsSplit() ?? false,
			'billId' => $this->getBillId(),
			'status' => $this->getStatus() ?? 'cleared',
			'excludedFromForecast' => $this->getExcludedFromForecast() ?? false,
			'reconSessionId' => $this->getReconSessionId(),
			'pensionContribId' => $this->getPensionContribId(),
			'investTxId' => $this->getInvestTxId(),
			'investMove' => $this->getInvestMove() ?? false,
		];
	}
}
