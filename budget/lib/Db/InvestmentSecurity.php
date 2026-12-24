<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * A security held in a portfolio (#500). It is quoted in the portfolio's
 * currency, so it carries none of its own.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method int getPortfolioId()
 * @method void setPortfolioId(int $portfolioId)
 * @method string getName()
 * @method void setName(string $name)
 * @method string|null getIsin()
 * @method void setIsin(string|null $isin)
 * @method string|null getTicker()
 * @method void setTicker(string|null $ticker)
 * @method string|null getExchange()
 * @method void setExchange(string|null $exchange)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string|null getUpdatedAt()
 * @method void setUpdatedAt(string|null $updatedAt)
 */
class InvestmentSecurity extends Entity implements JsonSerializable {
	protected $userId;
	protected $portfolioId;
	protected $name;
	protected $isin;
	protected $ticker;
	protected $exchange;
	protected $createdAt;
	protected $updatedAt;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('portfolioId', 'integer');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'portfolioId' => $this->getPortfolioId(),
			'name' => $this->getName(),
			'isin' => $this->getIsin(),
			'ticker' => $this->getTicker(),
			'exchange' => $this->getExchange(),
		];
	}
}
