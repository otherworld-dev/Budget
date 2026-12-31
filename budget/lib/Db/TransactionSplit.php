<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * Represents a split portion of a transaction assigned to a category.
 *
 * @method int getTransactionId()
 * @method void setTransactionId(int $transactionId)
 * @method int|null getCategoryId()
 * @method void setCategoryId(?int $categoryId)
 * @method string getAmount()
 * @method void setAmount(string $amount)
 * @method string|null getDescription()
 * @method void setDescription(?string $description)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 */
class TransactionSplit extends Entity implements JsonSerializable {
	protected int $transactionId = 0;
	protected ?int $categoryId = null;
	// Null, not '0': Entity skips a setter whose value equals the current
	// one, so with '0' here setAmount('0') left the amount out of the INSERT
	// and the NOT NULL column refused the row
	protected ?string $amount = null;
	protected ?string $description = null;
	protected string $createdAt = '';

	// Non-persisted fields for convenience
	protected ?string $categoryName = null;

	/** @var Tag[]|null the part's own tags, once something has looked them up */
	private ?array $tags = null;

	public function __construct() {
		$this->addType('transactionId', 'integer');
		$this->addType('categoryId', 'integer');
		$this->addType('amount', 'string');
		$this->addType('description', 'string');
		$this->addType('createdAt', 'string');
	}

	public function getCategoryName(): ?string {
		return $this->categoryName;
	}

	public function setCategoryName(?string $categoryName): void {
		$this->categoryName = $categoryName;
	}

	/** @param Tag[] $tags */
	public function setTags(array $tags): void {
		$this->tags = $tags;
	}

	public function jsonSerialize(): array {
		$data = [
			'id' => $this->getId(),
			'transactionId' => $this->getTransactionId(),
			'categoryId' => $this->getCategoryId(),
			'categoryName' => $this->getCategoryName(),
			'amount' => (float)$this->getAmount(),
			'description' => $this->getDescription(),
			'createdAt' => $this->getCreatedAt(),
		];
		if ($this->tags !== null) {
			$data['tags'] = $this->tags;
		}
		return $data;
	}
}
