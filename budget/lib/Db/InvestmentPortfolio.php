<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * A securities portfolio (#500). Its holdings and value come from its
 * investment transactions, see InvestmentService.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method string getName()
 * @method void setName(string $name)
 * @method int|null getAccountId()
 * @method void setAccountId(int|null $accountId)
 * @method string getCurrency()
 * @method void setCurrency(string $currency)
 * @method string|null getNotes()
 * @method void setNotes(string|null $notes)
 * @method bool|null getInNetWorth()
 * @method void setInNetWorth(bool|null $inNetWorth)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string|null getUpdatedAt()
 * @method void setUpdatedAt(string|null $updatedAt)
 */
class InvestmentPortfolio extends Entity implements JsonSerializable {
	protected $userId;
	protected $name;
	protected $accountId;
	protected $currency;
	protected $notes;
	protected $inNetWorth;
	protected $createdAt;
	protected $updatedAt;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('accountId', 'integer');
		$this->addType('inNetWorth', 'boolean');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'name' => $this->getName(),
			'accountId' => $this->getAccountId(),
			'currency' => $this->getCurrency(),
			'notes' => $this->getNotes(),
			'inNetWorth' => $this->getInNetWorth() !== false,
		];
	}
}
