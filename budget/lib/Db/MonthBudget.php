<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\Entity;

/**
 * A category's budget for one month only (#507): the amount for the month,
 * whatever period the category's normal budget has.
 *
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method int getCategoryId()
 * @method void setCategoryId(int $categoryId)
 * @method string getMonth()
 * @method void setMonth(string $month)
 * @method string getAmount()
 * @method void setAmount(string $amount)
 */
class MonthBudget extends Entity {
	protected $userId;
	protected $categoryId;
	protected $month;
	protected $amount;

	public function __construct() {
		$this->addType('id', 'integer');
		$this->addType('categoryId', 'integer');
		$this->addType('amount', 'string');
	}
}
