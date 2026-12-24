<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * A price typed in for a security on a day (#500), in the portfolio's
 * currency; one per security and day.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method int getSecurityId()
 * @method void setSecurityId(int $securityId)
 * @method string getDate()
 * @method void setDate(string $date)
 * @method string getPrice()
 * @method void setPrice(string $price)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 */
class InvestmentPrice extends Entity implements JsonSerializable {
	protected $userId;
	protected $securityId;
	protected $date;
	protected $price;
	protected $createdAt;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('securityId', 'integer');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'securityId' => $this->getSecurityId(),
			'date' => $this->getDate(),
			'price' => $this->getPrice(),
		];
	}
}
