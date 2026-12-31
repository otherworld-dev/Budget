<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * One entry in a portfolio's history (#500). Decimals stay strings, at the
 * column's eight places, so fractional shares add up exactly.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method int getPortfolioId()
 * @method void setPortfolioId(int $portfolioId)
 * @method int|null getSecurityId()
 * @method void setSecurityId(int|null $securityId)
 * @method string getType()
 * @method void setType(string $type)
 * @method string getDate()
 * @method void setDate(string $date)
 * @method string|null getQuantity()
 * @method void setQuantity(string|null $quantity)
 * @method string|null getPrice()
 * @method void setPrice(string|null $price)
 * @method string|null getFees()
 * @method void setFees(string|null $fees)
 * @method string|null getTax()
 * @method void setTax(string|null $tax)
 * @method string|null getAmount()
 * @method void setAmount(string|null $amount)
 * @method string|null getRatioNew()
 * @method void setRatioNew(string|null $ratioNew)
 * @method string|null getRatioOld()
 * @method void setRatioOld(string|null $ratioOld)
 * @method string|null getNotes()
 * @method void setNotes(string|null $notes)
 * @method int|null getTransactionId()
 * @method void setTransactionId(int|null $transactionId)
 * @method bool|null getCashCreated()
 * @method void setCashCreated(bool|null $cashCreated)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string|null getUpdatedAt()
 * @method void setUpdatedAt(string|null $updatedAt)
 */
class InvestmentTransaction extends Entity implements JsonSerializable {
	public const TYPE_BUY = 'buy';
	public const TYPE_SELL = 'sell';
	public const TYPE_DIVIDEND = 'dividend';
	public const TYPE_FEE = 'fee';
	/** A stock split, not a split transaction */
	public const TYPE_SPLIT = 'split';

	public const TYPES = [self::TYPE_BUY, self::TYPE_SELL, self::TYPE_DIVIDEND, self::TYPE_FEE, self::TYPE_SPLIT];

	protected $userId;
	protected $portfolioId;
	protected $securityId;
	protected $type;
	protected $date;
	protected $quantity;
	protected $price;
	protected $fees;
	protected $tax;
	protected $amount;
	protected $ratioNew;
	protected $ratioOld;
	protected $notes;
	protected $transactionId;
	protected $cashCreated;
	protected $createdAt;
	protected $updatedAt;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('portfolioId', 'integer');
		$this->addType('securityId', 'integer');
		$this->addType('transactionId', 'integer');
		$this->addType('cashCreated', 'boolean');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'portfolioId' => $this->getPortfolioId(),
			'securityId' => $this->getSecurityId(),
			'type' => $this->getType(),
			'date' => $this->getDate(),
			'quantity' => $this->getQuantity(),
			'price' => $this->getPrice(),
			'fees' => $this->getFees(),
			'tax' => $this->getTax(),
			'amount' => $this->getAmount(),
			'ratioNew' => $this->getRatioNew(),
			'ratioOld' => $this->getRatioOld(),
			'notes' => $this->getNotes(),
			'transactionId' => $this->getTransactionId(),
			'cashCreated' => (bool)$this->getCashCreated(),
		];
	}

	/** A buy or a sale: money that changed form, not spending or income */
	public function movesMoney(): bool {
		return in_array($this->getType(), [self::TYPE_BUY, self::TYPE_SELL], true);
	}
}
