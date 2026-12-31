<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use OCP\AppFramework\Db\Entity;

/**
 * One limit over several categories, and optionally only some accounts
 * (#503). It sits alongside the category budgets and changes none of them.
 *
 * @method int getId()
 * @method void setId(int $id)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method string getName()
 * @method void setName(string $name)
 * @method string getAmount()
 * @method void setAmount(string $amount)
 * @method string getPeriod()
 * @method void setPeriod(string $period)
 * @method string getScope()
 * @method void setScope(string $scope)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 * @method string getUpdatedAt()
 * @method void setUpdatedAt(string $updatedAt)
 */
class CombinedBudget extends Entity {
	protected $userId;
	protected $name;
	protected $amount;
	protected $period;
	protected $scope;
	protected $createdAt;
	protected $updatedAt;

	public function __construct() {
		$this->addType('id', 'integer');
	}

	/** @return int[] the chosen categories; each covers its subcategories too */
	public function categoryIds(): array {
		return $this->ids('categoryIds') ?? [];
	}

	/** @return int[]|null the chosen accounts, or null for every budgeted account */
	public function accountIds(): ?array {
		return $this->ids('accountIds');
	}

	/**
	 * @param int[] $categoryIds
	 * @param int[]|null $accountIds
	 */
	public function setIds(array $categoryIds, ?array $accountIds): void {
		$scope = ['categoryIds' => array_values($categoryIds)];
		if ($accountIds !== null) {
			$scope['accountIds'] = array_values($accountIds);
		}
		$this->setScope((string)json_encode($scope));
	}

	/** @return int[]|null */
	private function ids(string $key): ?array {
		$scope = json_decode((string)$this->getScope(), true);
		if (!is_array($scope) || !isset($scope[$key]) || !is_array($scope[$key])) {
			return null;
		}
		return array_values(array_map('intval', array_filter($scope[$key], 'is_numeric')));
	}
}
