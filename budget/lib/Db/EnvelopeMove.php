<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\Entity;

/**
 * Money moved from one envelope budget to another (#495). A null side is a
 * category that has been deleted since.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method int|null getFromCategoryId()
 * @method void setFromCategoryId(?int $fromCategoryId)
 * @method int|null getToCategoryId()
 * @method void setToCategoryId(?int $toCategoryId)
 * @method string getAmount()
 * @method void setAmount(string $amount)
 * @method string getMonth()
 * @method void setMonth(string $month)
 * @method string|null getNote()
 * @method void setNote(?string $note)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 */
class EnvelopeMove extends Entity {
	protected $userId;
	protected $fromCategoryId;
	protected $toCategoryId;
	protected $amount;
	protected $month;
	protected $note;
	protected $createdAt;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('fromCategoryId', 'integer');
		$this->addType('toCategoryId', 'integer');
	}
}
