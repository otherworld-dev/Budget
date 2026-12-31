<?php

declare(strict_types=1);

namespace OCA\Budget\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * A tag on one part of a split transaction (#496, #515).
 *
 * @method int getSplitId()
 * @method void setSplitId(int $splitId)
 * @method int getTagId()
 * @method void setTagId(int $tagId)
 * @method string getCreatedAt()
 * @method void setCreatedAt(string $createdAt)
 */
class SplitTag extends Entity implements JsonSerializable {
	protected $splitId;
	protected $tagId;
	protected $createdAt;

	public function __construct() {
		$this->addType('splitId', 'integer');
		$this->addType('tagId', 'integer');
		$this->addType('createdAt', 'string');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'splitId' => $this->getSplitId(),
			'tagId' => $this->getTagId(),
			'createdAt' => $this->getCreatedAt(),
		];
	}
}
