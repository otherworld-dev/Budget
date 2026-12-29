<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\BillMapper;
use OCA\Budget\Db\BudgetSnapshot;
use OCA\Budget\Db\BudgetSnapshotMapper;
use OCA\Budget\Db\Category;
use OCA\Budget\Db\CategoryMapper;
use OCA\Budget\Db\CategoryMuteMapper;
use OCA\Budget\Db\ProjectAllocationMapper;
use OCA\Budget\Db\ProjectMapper;
use OCA\Budget\Db\RecurringIncomeMapper;
use OCA\Budget\Db\ShareItem;
use OCA\Budget\Db\TagMapper;
use OCA\Budget\Db\TagSetMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Db\TransactionSplitMapper;
use OCA\Budget\Db\TransactionTagMapper;
use OCA\Budget\Exception\CategoryInUseException;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Db\Entity;
use OCP\DB\Exception as DbException;
use OCP\IL10N;

/**
 * @extends AbstractCrudService<Category>
 */
class CategoryService extends AbstractCrudService {
	private TransactionMapper $transactionMapper;
	private BudgetSnapshotMapper $budgetSnapshotMapper;
	private TagSetMapper $tagSetMapper;
	private TagMapper $tagMapper;
	private TransactionTagMapper $transactionTagMapper;
	private IL10N $l;

	public function __construct(
		CategoryMapper $mapper,
		TransactionMapper $transactionMapper,
		BudgetSnapshotMapper $budgetSnapshotMapper,
		TagSetMapper $tagSetMapper,
		TagMapper $tagMapper,
		TransactionTagMapper $transactionTagMapper,
		IL10N $l,
		private BudgetCarryoverService $carryoverService,
		private RecurringBudgetService $recurringBudgetService,
		private ?AutoShareService $autoShareService = null,
		private ?CategoryMuteMapper $categoryMuteMapper = null,
		private ?TransactionSplitMapper $splitMapper = null,
		private ?ProjectMapper $projectMapper = null,
		private ?ProjectAllocationMapper $projectAllocationMapper = null,
		private ?BillMapper $billMapper = null,
		private ?RecurringIncomeMapper $incomeMapper = null,
		private ?CurrencyTotals $currencyTotals = null,
		private ?EnvelopeMoveService $envelopeMoves = null,
	) {
		$this->mapper = $mapper;
		$this->transactionMapper = $transactionMapper;
		$this->budgetSnapshotMapper = $budgetSnapshotMapper;
		$this->tagSetMapper = $tagSetMapper;
		$this->tagMapper = $tagMapper;
		$this->transactionTagMapper = $transactionTagMapper;
		$this->l = $l;
	}

	/**
	 * Category updates with envelope-anchor handling: enabling rollover
	 * stamps the anchor month the carryover chain starts from; re-enabling
	 * resets it (history from a previous enablement never resurrects).
	 */
	public function update(int $id, string $userId, array $updates): Entity {
		if (array_key_exists('budgetRollover', $updates)) {
			$entity = $this->find($id, $userId);
			$wasEnabled = $entity->getBudgetRollover() ?? false;
			if ($updates['budgetRollover'] && !$wasEnabled) {
				// The envelope starts with the budget period running now,
				// which a custom start day can name after another month
				$updates['rolloverStart'] = $this->carryoverService->currentBudgetMonth($userId);
			}
		}
		return parent::update($id, $userId, $updates);
	}

	/**
	 * @return CategoryMapper
	 */
	protected function getCategoryMapper(): CategoryMapper {
		/** @var CategoryMapper */
		return $this->mapper;
	}

	public function findByType(string $userId, string $type): array {
		return $this->getCategoryMapper()->findByType($userId, $type);
	}

	/**
	 * The category an importer naming $name means, if the user has one.
	 *
	 * A top-level category of that name comes first, then the only one of
	 * that name at any level: an importer naming "Groceries" means the
	 * user's Food > Groceries, and a second, top-level "Groceries" beside it
	 * split the spending in two (T3-7). Several subcategories sharing the
	 * name (Insurance under Housing and under Healthcare) are not guessed
	 * between.
	 */
	public function findExisting(string $userId, string $name, string $type): ?Category {
		$existing = $this->getCategoryMapper()->findByName($userId, $name, $type, null);
		if ($existing !== null) {
			return $existing;
		}

		$sameName = array_values(array_filter(
			$this->getCategoryMapper()->findAll($userId),
			static fn (Category $category) => $category->getName() === $name && $category->getType() === $type
		));
		return count($sameName) === 1 ? $sameName[0] : null;
	}

	/**
	 * Find an existing category by name/type (see findExisting()) or create
	 * it at the top level.
	 */
	public function findOrCreate(string $userId, string $name, string $type): Category {
		$existing = $this->findExisting($userId, $name, $type);
		if ($existing !== null) {
			return $existing;
		}

		$category = new Category();
		$category->setUserId($userId);
		$category->setName($name);
		$category->setType($type);
		$category->setColor($this->generateRandomColor());
		$category->setSortOrder(0);
		$this->setTimestamps($category, true);

		return $this->mapper->insert($category);
	}

	/**
	 * Find an existing subcategory by name/type/parent or create it.
	 */
	public function findOrCreateSubcategory(string $userId, string $name, string $type, int $parentId): Category {
		$existing = $this->getCategoryMapper()->findByName($userId, $name, $type, $parentId);
		if ($existing !== null) {
			return $existing;
		}

		$category = new Category();
		$category->setUserId($userId);
		$category->setName($name);
		$category->setType($type);
		$category->setParentId($parentId);
		$category->setSortOrder(0);
		$this->setTimestamps($category, true);

		return $this->mapper->insert($category);
	}

	public function create(
		string $userId,
		string $name,
		string $type,
		?int $parentId = null,
		?string $icon = null,
		?string $color = null,
		?float $budgetAmount = null,
		int $sortOrder = 0,
		bool $excludedFromReports = false,
		bool $excludedFromBudget = false,
		?string $createdBy = null,
	): Category {
		if ($parentId !== null) {
			$this->requireOwnParent($parentId, $userId);
		}

		// Prevent duplicate categories (same name, type, and parent)
		if ($this->getCategoryMapper()->existsDuplicate($userId, $name, $type, $parentId)) {
			throw new \Exception($this->l->t('A category with this name already exists at this level'));
		}

		$category = new Category();
		$category->setUserId($userId);
		$category->setName($name);
		$category->setType($type);
		$category->setParentId($parentId);
		$category->setIcon($icon);
		$category->setColor($color ?: $this->generateRandomColor());
		$category->setBudgetAmount($budgetAmount);
		$category->setSortOrder($sortOrder);
		$category->setExcludedFromReports($excludedFromReports);
		$category->setExcludedFromBudget($excludedFromBudget);
		// Only a recipient creating in the owner's tree is recorded (see Category)
		$category->setCreatedBy($createdBy !== null && $createdBy !== $userId ? $createdBy : null);
		$this->setTimestamps($category, true);

		$category = $this->mapper->insert($category);
		if ($this->autoShareService !== null) {
			$this->autoShareService->autoShareNewEntity($userId, ShareItem::TYPE_CATEGORY, $category->getId());
		}
		return $category;
	}

	/**
	 * @inheritDoc
	 */
	protected function beforeUpdate(Entity $entity, array $updates, string $userId): void {
		// Validate parent if being updated
		if (isset($updates['parentId']) && $updates['parentId'] !== null) {
			if ($updates['parentId'] === $entity->getId()) {
				throw new \Exception($this->l->t('Category cannot be its own parent'));
			}
			$this->requireOwnParent($updates['parentId'], $userId);
			// Under one of its own subcategories would detach the whole branch
			// into a loop that no tree walk reaches again
			if (in_array($updates['parentId'], $this->collectSelfAndDescendantIds($entity->getId(), $userId), true)) {
				throw new \InvalidArgumentException($this->l->t('A category cannot be nested inside itself'));
			}
		}

		// Prevent duplicate categories after update
		$name = $updates['name'] ?? $entity->getName();
		$type = $updates['type'] ?? $entity->getType();
		$parentId = array_key_exists('parentId', $updates) ? $updates['parentId'] : $entity->getParentId();
		if ($this->getCategoryMapper()->existsDuplicate($userId, $name, $type, $parentId, $entity->getId())) {
			throw new \Exception($this->l->t('A category with this name already exists at this level'));
		}
	}

	/**
	 * A parent must be one of $userId's own categories. A category shared with
	 * them is someone else's tree, so a subcategory under it is refused here
	 * rather than surfacing the mapper's raw "expected one result" query (#402).
	 *
	 * @throws \InvalidArgumentException
	 */
	private function requireOwnParent(int $parentId, string $userId): void {
		try {
			$this->find($parentId, $userId);
		} catch (DoesNotExistException $e) {
			throw new \InvalidArgumentException($this->l->t('Parent category not found'));
		}
	}

	/**
	 * @inheritDoc
	 */
	protected function beforeDelete(Entity $entity, string $userId): void {
		// A project, or one of its subcategory amounts, points at this
		// category or at one the cascade below would delete. Refused before
		// any child goes, and deliberately not CategoryInUseException: the
		// controller answers that by offering to move transactions, which
		// would not free a project (#391).
		$this->assertNotUsedByProject($entity->getId(), $userId);

		// Check for transactions on this category and on every one the cascade
		// below deletes, before any of them goes. Checked after the children
		// were deleted, a refusal on the parent (or on a later sibling) came
		// with the earlier subcategories already gone, along with their
		// budgets, tags and the bill and split links they released. Typed so
		// the controller can offer to reassign them to No Category and retry
		// (#332).
		foreach ($this->collectSelfAndDescendantIds($entity->getId(), $userId) as $categoryId) {
			if ($this->transactionMapper->findByCategory($categoryId, $userId, 1) !== []) {
				throw new CategoryInUseException($this->l->t('Cannot delete this category because it has transactions assigned to it. Please reassign or delete them first.'));
			}
		}

		// Cascade delete: Delete child categories first (recursively)
		$children = $this->getCategoryMapper()->findChildren($userId, $entity->getId());
		foreach ($children as $child) {
			// Recursively delete child and its descendants
			$this->delete($child->getId(), $userId);
		}

		$this->releaseReferences($entity->getId(), $userId);
	}

	/**
	 * Everything that names a category and must not outlive it: split
	 * parts, bills, income and split templates, budget snapshots, and its
	 * tag sets. Run before any category row is deleted - by delete() and by
	 * Setup's remove-duplicates and delete-all, which skipped the split
	 * parts and left them on a dead id.
	 */
	private function releaseReferences(int $categoryId, string $userId): void {
		// findByCategory() is deliberately split-blind (a category used only
		// by split parts must stay deletable, never guarded), so a category
		// can reach here with budget_tx_splits rows still pointing at it --
		// degrade those to uncategorized rather than leave them dangling on a
		// deleted category id (#360). This also covers deleteWithReassign()
		// below, which calls delete() per category through the cascade.
		$this->splitMapper?->clearCategory([$categoryId]);
		$this->releaseScheduleReferences($categoryId);

		// Cascade delete: Delete budget snapshots for this category
		$this->budgetSnapshotMapper->deleteByCategory($categoryId, $userId);

		// Money moved into its envelope goes back where it came from (#495)
		$this->envelopeMoves?->releaseCategory($categoryId, $userId);

		// Cascade delete: Delete all tag sets for this category
		$tagSets = $this->tagSetMapper->findByCategory($categoryId, $userId);
		foreach ($tagSets as $tagSet) {
			// Delete tags in this tag set
			$tags = $this->tagMapper->findByTagSet($tagSet->getId());
			foreach ($tags as $tag) {
				// Delete transaction tags first, and take the tag off bills,
				// which would link it to every payment they book from now on
				$this->transactionTagMapper->deleteByTag($tag->getId());
				$this->billMapper?->removeTagId($tag->getId());
				// Then delete the tag
				$this->tagMapper->delete($tag);
			}
			// Finally delete the tag set
			$this->tagSetMapper->delete($tagSet);
		}
	}

	/**
	 * Bills, recurring income and bill split templates name a category too.
	 * Left on a deleted one, every row they booked afterwards carried the dead
	 * id: in no category and not under Uncategorized either, counted in totals
	 * but in no breakdown. Saving such a bill failed with "Category not found",
	 * and a split template naming it made every split fail, so the whole
	 * payment went unsplit and uncategorised. They go to No category, like
	 * the category's transactions do.
	 */
	private function releaseScheduleReferences(int $categoryId): void {
		$this->billMapper?->clearCategory([$categoryId]);
		$this->incomeMapper?->clearCategory([$categoryId]);
		$this->billMapper?->clearSplitTemplateCategory($categoryId);
	}

	/**
	 * Delete a category after moving its transactions — and those of its
	 * descendant categories — to No Category, so a category that still has
	 * transactions can be removed without hand-recategorizing first (#332).
	 * Owner-only, like delete(). Split-line category references are cleared
	 * too, by beforeDelete() as the cascade deletes each category (#360).
	 */
	public function deleteWithReassign(int $id, string $userId): void {
		// Ownership check (throws if not found / not the user's).
		$this->find($id, $userId);

		// Before any transaction moves: a refusal must leave nothing changed
		$this->assertNotUsedByProject($id, $userId);

		$categoryIds = $this->collectSelfAndDescendantIds($id, $userId);
		$this->transactionMapper->clearCategory($categoryIds);

		// Transactions are now uncategorized, so beforeDelete()'s guard passes.
		$this->delete($id, $userId);
	}

	/**
	 * Delete a subcategory a Full control recipient added to the owner's tree,
	 * on that recipient's behalf. Delete is otherwise owner-only, so this is
	 * kept to what cannot touch anything of the owner's: the category must be
	 * one $creatorId created, with no subcategories, and no transaction,
	 * split part or envelope move anywhere using it. There is no reassign; a category in use
	 * is the owner's to remove.
	 *
	 * @throws \InvalidArgumentException when it isn't theirs to delete
	 */
	public function deleteAsCreator(int $id, string $ownerId, string $creatorId): void {
		$category = $this->find($id, $ownerId);
		if ($category->getCreatedBy() === null || $category->getCreatedBy() !== $creatorId) {
			throw new \InvalidArgumentException($this->l->t('Only the category owner can delete it'));
		}
		if ($this->getCategoryMapper()->findChildren($ownerId, $id) !== []) {
			throw new \InvalidArgumentException($this->l->t('This category has subcategories, so only its owner can delete it'));
		}
		if ($this->transactionMapper->categoryInUseAnywhere($id)) {
			throw new \InvalidArgumentException($this->l->t('This category has transactions, so only its owner can delete it'));
		}
		// Deleting it would hand money back to envelopes that may not be theirs
		if ($this->envelopeMoves?->hasMoves($id, $ownerId)) {
			throw new \InvalidArgumentException($this->l->t('Money has been moved in or out of this category\'s envelope, so only its owner can delete it'));
		}
		$this->delete($id, $ownerId);
	}

	/**
	 * Reorder a category relative to a target sibling, renumbering the whole
	 * destination sibling group sequentially. Setting a single sortOrder collides
	 * with existing values and the sort tiebreak then silently ignores the move;
	 * renumbering makes the result deterministic (#328). 'above'/'below' reorder
	 * within the target's level; 'child' nests under the target.
	 */
	public function reorderCategory(int $id, string $userId, int $targetId, string $position): Category {
		$category = $this->find($id, $userId);
		$target = $this->find($targetId, $userId);

		// Next to one of its own subcategories puts it under its own branch
		// just as nesting does: dropped above its child, a category became its
		// own parent and the whole branch dropped out of the tree
		$newParentId = $position === 'child' ? $targetId : $target->getParentId();
		if ($newParentId !== null
			&& in_array($newParentId, $this->collectSelfAndDescendantIds($id, $userId), true)) {
			throw new \InvalidArgumentException($this->l->t('A category cannot be nested inside itself'));
		}

		// The owner's full sibling group at the destination level, excluding the
		// moved category. Using the owner's full set (not just the shared subset)
		// keeps ordering clean when only some categories are shared.
		$siblings = $newParentId === null
			? $this->getCategoryMapper()->findRootCategories($userId)
			: $this->getCategoryMapper()->findChildren($userId, $newParentId);
		$siblings = array_values(array_filter($siblings, static fn ($c) => $c->getId() !== $id));

		if ($position === 'child') {
			$insertIndex = 0;
		} else {
			$insertIndex = count($siblings);
			foreach ($siblings as $i => $c) {
				if ($c->getId() === $targetId) {
					$insertIndex = $position === 'above' ? $i : $i + 1;
					break;
				}
			}
		}
		array_splice($siblings, $insertIndex, 0, [$category]);

		// Renumber sequentially; persist only rows that actually change.
		foreach ($siblings as $i => $c) {
			$changed = false;
			if ($c->getSortOrder() !== $i) {
				$c->setSortOrder($i);
				$changed = true;
			}
			if ($c->getId() === $id && $c->getParentId() !== $newParentId) {
				$c->setParentId($newParentId);
				$changed = true;
			}
			if ($changed) {
				$this->getCategoryMapper()->update($c);
			}
		}

		return $this->find($id, $userId);
	}

	/**
	 * This category id plus every descendant category id.
	 *
	 * Each id is visited once, so a parent chain that loops back on itself
	 * (left by a reorder before 3.0) ends the walk instead of recursing
	 * forever.
	 *
	 * @return int[]
	 */
	private function collectSelfAndDescendantIds(int $id, string $userId): array {
		$ids = [$id];
		$seen = [$id => true];
		for ($i = 0; $i < count($ids); $i++) {
			foreach ($this->getCategoryMapper()->findChildren($userId, $ids[$i]) as $child) {
				$childId = $child->getId();
				if (!isset($seen[$childId])) {
					$seen[$childId] = true;
					$ids[] = $childId;
				}
			}
		}
		return $ids;
	}

	/**
	 * @throws \InvalidArgumentException naming the project using this
	 *                                   category or a category below it
	 */
	private function assertNotUsedByProject(int $id, string $userId): void {
		if ($this->projectMapper === null) {
			return;
		}
		$categoryIds = $this->collectSelfAndDescendantIds($id, $userId);

		$projects = $this->projectMapper->findByCategoryIds($categoryIds, $userId);
		if ($projects === [] && $this->projectAllocationMapper !== null) {
			$projectIds = array_values(array_unique(array_map(
				static fn ($allocation) => $allocation->getProjectId(),
				$this->projectAllocationMapper->findByCategoryIds($categoryIds, $userId)
			)));
			$projects = $this->projectMapper->findByIds($projectIds);
		}

		if ($projects !== []) {
			throw new \InvalidArgumentException($this->l->t(
				'This category is used by the project "%1$s". Change or delete the project first.',
				[$projects[0]->getName()]
			));
		}
	}

	/**
	 * The categories the Category Details panel reports on, resolved once so
	 * its figures and its transaction list cannot disagree about what they
	 * cover (#359).
	 *
	 * The whole subtree, not just the direct children the count used to roll up
	 * while the list rolled up none — that mismatch made the panel report more
	 * transactions than it could show, and left grandchildren out of both.
	 * Descendants flagged excluded_from_reports drop out, matching the
	 * row-level exclusion every report aggregate applies; the selected category
	 * itself always stays, because the user asked for it.
	 *
	 * @return array{ids: int[], includesSubcategories: bool, type: string}
	 */
	private function resolveDetailScope(Category $category, string $userId): array {
		// One fetch and an in-memory walk: the recursive mapper version costs a
		// query per level, and this needs each descendant's flag anyway.
		$childrenMap = [];
		foreach ($this->findAll($userId) as $candidate) {
			$childrenMap[$candidate->getParentId()][] = $candidate;
		}

		$ids = [$category->getId()];
		$queue = [$category->getId()];
		while ($queue !== []) {
			$parentId = array_shift($queue);
			foreach ($childrenMap[$parentId] ?? [] as $child) {
				if ($child->getExcludedFromReports()) {
					continue;
				}
				$ids[] = $child->getId();
				$queue[] = $child->getId();
			}
		}

		return [
			'ids' => array_values(array_unique($ids)),
			'includesSubcategories' => count($ids) > 1,
			'type' => (string)($category->getType() ?? 'expense'),
		];
	}

	public function getCategoryTree(string $userId): array {
		$categories = $this->findAll($userId);

		// Build parent->children map in O(n) single pass
		$childrenMap = [];
		foreach ($categories as $category) {
			$pid = $category->getParentId();
			if (!isset($childrenMap[$pid])) {
				$childrenMap[$pid] = [];
			}
			$childrenMap[$pid][] = $category;
		}

		return $this->buildTreeFromMap($childrenMap, null);
	}

	private function buildTreeFromMap(array $childrenMap, ?int $parentId): array {
		$tree = [];
		foreach ($childrenMap[$parentId] ?? [] as $category) {
			$categoryArray = $category->jsonSerialize();
			$categoryArray['children'] = $this->buildTreeFromMap($childrenMap, $category->getId());
			$tree[] = $categoryArray;
		}
		return $tree;
	}

	/**
	 * Get full detail summary for a single category (analytics + monthly chart data)
	 *
	 * The months are budget months: with a custom start day each one is the
	 * period the Budget page lists under it, and "this month" is the period
	 * running today. They follow $viewerId's start day (the person looking,
	 * who may not own a shared category); null means $userId.
	 *
	 * $visibleAccountIds are the accounts the viewer can see: the figures
	 * come from those, never from accounts of the owner's that weren't
	 * shared with them. Null keeps $userId's own accounts.
	 *
	 * $calendarMonths ignores the start day and buckets by calendar month,
	 * for someone who reads the chart as history rather than budgeting (#447).
	 *
	 * @param int[]|null $visibleAccountIds
	 */
	public function getCategoryDetails(int $categoryId, string $userId, ?string $startDate = null, ?string $endDate = null, ?int $accountId = null, ?string $viewerId = null, ?array $visibleAccountIds = null, bool $calendarMonths = false): array {
		$category = $this->find($categoryId, $userId); // Verify ownership

		$scope = $this->resolveDetailScope($category, $userId);
		$categoryIds = $scope['ids'];

		$viewerId ??= $userId;
		$startDay = $calendarMonths ? 1 : $this->carryoverService->budgetStartDay($viewerId);

		$summary = $this->transactionMapper->getCategorySummary($userId, $categoryId, $categoryIds, $visibleAccountIds, $category->getType() ?? 'expense');
		$monthlySpending = $this->transactionMapper->getCategoryMonthlySpending(
			$userId, $categoryId, 12, $categoryIds, $startDate, $endDate, $accountId, $category->getType(), $startDay > 1, $visibleAccountIds
		);
		if ($startDay > 1) {
			$monthlySpending = $this->foldDaysIntoBudgetMonths($monthlySpending, $startDay);
		}

		// Include budget amount for chart overlay
		$budget = (float)($category->getBudgetAmount() ?? 0);
		$budgetPeriod = $category->getBudgetPeriod() ?? 'monthly';

		$count = $summary['count'];
		$total = $summary['total'];
		$average = $count > 0 ? $total / $count : 0.0;

		// How much of the count arrived as split allocations, so the panel can
		// say so rather than leave the user to wonder (#359).
		$splitCount = 0;
		foreach ($monthlySpending as $entry) {
			$splitCount += (int)($entry['splitCount'] ?? 0);
		}

		// This month's total from monthly data
		$currentMonth = $calendarMonths
			? BudgetPeriod::monthContaining($this->carryoverService->today($viewerId), 1)
			: $this->carryoverService->currentBudgetMonth($viewerId);
		$thisMonth = 0.0;
		foreach ($monthlySpending as $entry) {
			if ($entry['month'] === $currentMonth) {
				$thisMonth = $entry['total'];
				break;
			}
		}

		// Trend: compare current month vs average of previous 3 months
		$trend = 'stable';
		$previousMonths = [];
		foreach ($monthlySpending as $entry) {
			if ($entry['month'] !== $currentMonth) {
				$previousMonths[] = $entry['total'];
			}
		}
		// Take last 3 previous months
		$previousMonths = array_slice($previousMonths, -3);
		if (!empty($previousMonths)) {
			$prevAvg = array_sum($previousMonths) / count($previousMonths);
			if ($prevAvg > 0) {
				$change = ($thisMonth - $prevAvg) / $prevAvg;
				if ($change > 0.10) {
					$trend = 'increasing';
				} elseif ($change < -0.10) {
					$trend = 'decreasing';
				}
			} elseif ($thisMonth > 0) {
				$trend = 'increasing';
			}
		}

		return [
			'count' => $count,
			'total' => $total,
			'average' => round($average, 2),
			'thisMonth' => $thisMonth,
			'trend' => $trend,
			'monthlySpending' => $monthlySpending,
			'budget' => $budget,
			'budgetPeriod' => $budgetPeriod,
			'scope' => [
				'categoryIds' => $categoryIds,
				'includesSubcategories' => $scope['includesSubcategories'],
				'type' => $scope['type'],
				'splitCount' => $splitCount,
			],
		];
	}

	/**
	 * Sum per-day spending rows into the budget months they fall in.
	 *
	 * @param array<array{month: string, total: float, count: int, splitCount: int}> $days 'month' holds Y-m-d
	 * @return array<array{month: string, total: float, count: int, splitCount: int}>
	 */
	private function foldDaysIntoBudgetMonths(array $days, int $startDay): array {
		$byMonth = [];
		foreach ($days as $row) {
			$month = BudgetPeriod::monthContaining((string)$row['month'], $startDay);
			$byMonth[$month] ??= ['month' => $month, 'total' => 0.0, 'count' => 0, 'splitCount' => 0];
			$byMonth[$month]['total'] = round($byMonth[$month]['total'] + (float)$row['total'], 2);
			$byMonth[$month]['count'] += (int)$row['count'];
			$byMonth[$month]['splitCount'] += (int)($row['splitCount'] ?? 0);
		}
		ksort($byMonth);

		return array_values($byMonth);
	}

	/**
	 * Get recent transactions for a category (user-scoped).
	 *
	 * Covers the same categories as getCategoryDetails and counts split
	 * allocations the same way, so the panel lists the transactions behind the
	 * figures above it rather than a different set (#359). Each split row
	 * carries the share belonging to this category, the whole transaction it
	 * came from, and its parts. $visibleAccountIds scopes the rows as in
	 * getCategoryDetails().
	 *
	 * @param int[]|null $visibleAccountIds
	 * @return array<array<string, mixed>>
	 */
	public function getCategoryTransactions(int $categoryId, string $userId, int $limit = 5, ?array $visibleAccountIds = null): array {
		$category = $this->find($categoryId, $userId); // Verify ownership
		$scope = $this->resolveDetailScope($category, $userId);

		$rows = $this->transactionMapper->findCategoryTransactionRows($userId, $scope['ids'], $limit, $visibleAccountIds);

		$splitIds = [];
		foreach ($rows as $row) {
			if (!empty($row['isSplit'])) {
				$splitIds[] = (int)$row['id'];
			}
		}

		if (empty($splitIds) || $this->splitMapper === null) {
			return $rows;
		}

		$parts = $this->splitMapper->findByTransactionIds($splitIds);
		$inScope = array_flip($scope['ids']);

		foreach ($rows as &$row) {
			if (empty($row['isSplit']) || !isset($parts[$row['id']])) {
				continue;
			}
			$row['splitCategories'] = array_map(static function (array $part) use ($inScope): array {
				$part['inCategory'] = $part['categoryId'] !== null
					&& isset($inScope[(int)$part['categoryId']]);
				return $part;
			}, $parts[$row['id']]);
		}
		unset($row);

		return $rows;
	}

	/**
	 * Get transaction counts per category for tree display
	 * @return array<int, int> categoryId => count
	 */
	public function getCategoryTransactionCounts(string $userId, ?array $visibleAccountIds = null): array {
		return $this->transactionMapper->getCategoryTransactionCounts($userId, $visibleAccountIds);
	}

	public function getCategorySpending(int $categoryId, string $userId, string $startDate, string $endDate): float {
		$this->find($categoryId, $userId); // Verify ownership
		return $this->getCategoryMapper()->getCategorySpending($categoryId, $startDate, $endDate);
	}

	/**
	 * The Budget page's Spent figures. Totals are netted — a refund credit in
	 * an expense category reduces its spent, matching Category Details and
	 * every other budget surface (#361) — and the sign is preserved: a month
	 * whose refunds exceed its spending is genuinely negative, and an abs()
	 * here would flip it back into looking like money spent.
	 *
	 * Accounts in more than one currency are converted to the base currency
	 * first, as Cash Flow converts them: summed as stored, a 12.99 dollar
	 * subscription counted as 12.99 pounds against a budget in pounds, and
	 * the API's budget status labelled the mixed sum with the base currency.
	 * The Budget page, the API's budget status, Ready to Assign and the
	 * dashboard's spending tiles all read their spending here.
	 *
	 * @param int[]|null $visibleAccountIds If provided, scope by account IDs for cross-user aggregation
	 * @param bool $forBudget the figures are set against budgets, so accounts
	 *                        left out of budgets don't count (#503)
	 */
	public function getAllCategorySpending(string $userId, string $startDate, string $endDate, ?array $visibleAccountIds = null, string $transactionType = 'debit', bool $forBudget = false, ?int $accountId = null): array {
		$query = fn (?array $accountIds): array => $this->transactionMapper->getSpendingSummary(
			$userId, $startDate, $endDate, $accountId,
			visibleAccountIds: $accountIds,
			transactionType: $transactionType,
			netOpposite: true,
			forBudget: $forBudget
		);
		if ($this->currencyTotals === null || $accountId !== null) {
			$summary = $query($visibleAccountIds);
		} else {
			$summary = $this->currencyTotals->rowsInBase($userId, $visibleAccountIds, $query, ['id'], ['total'], ['count']);
			usort($summary, static fn (array $a, array $b) => (float)$b['total'] <=> (float)$a['total']);
		}

		return array_map(fn ($item) => [
			'categoryId' => (int)$item['id'],
			'spent' => (float)($item['total'] ?? 0),
			'name' => $item['name'] ?? '',
			'color' => $item['color'] ?? null,
			'count' => (int)($item['count'] ?? 0)
		], $summary);
	}

	/**
	 * Create a budget snapshot for the given month.
	 * Copies all current category budgets (or latest effective values) as a new baseline.
	 */
	public function createBudgetSnapshot(string $userId, string $month): array {
		// Don't create duplicate snapshots
		if ($this->budgetSnapshotMapper->hasSnapshot($userId, $month)) {
			throw new \Exception($this->l->t('A budget adjustment already exists for this month'));
		}

		$categories = $this->findAll($userId);
		$now = (new \DateTime())->format('Y-m-d H:i:s');

		// Get the effective budgets for this month (to snapshot from). One set
		// for this month only stays this month's: it must not run on from here
		$effectiveBudgets = $this->budgetSnapshotMapper->findEffectiveBatch($userId, $month, false);

		$snapshots = [];
		foreach ($categories as $category) {
			$catId = $category->getId();

			// Use effective snapshot value if one exists, otherwise use category default
			if (isset($effectiveBudgets[$catId])) {
				$amount = $effectiveBudgets[$catId]['amount'];
				$period = $effectiveBudgets[$catId]['period'];
			} else {
				$amount = $category->getBudgetAmount();
				$period = $category->getBudgetPeriod() ?? 'monthly';
			}

			$snapshots[] = $this->budgetSnapshotMapper->insert(
				$this->newSnapshot($userId, $catId, $month, $amount, $period, $now)
			);
		}

		return $snapshots;
	}

	/**
	 * Delete a budget snapshot for a given month.
	 */
	public function deleteBudgetSnapshot(string $userId, string $month): void {
		$this->budgetSnapshotMapper->deleteByMonth($userId, $month);
	}

	/**
	 * Get all snapshot months for a user.
	 *
	 * @return string[]
	 */
	public function getSnapshotMonths(string $userId): array {
		return $this->budgetSnapshotMapper->getSnapshotMonths($userId);
	}

	/**
	 * Check if a specific month has a snapshot.
	 */
	public function hasSnapshot(string $userId, string $month): bool {
		return $this->budgetSnapshotMapper->hasSnapshot($userId, $month);
	}

	/**
	 * Update a single category's budget within a snapshot month.
	 */
	public function updateSnapshotBudget(string $userId, int $categoryId, string $month, ?float $amount, ?string $period = null): BudgetSnapshot {
		if ($amount === null && $period === null) {
			throw new \InvalidArgumentException($this->l->t('No valid fields to update'));
		}

		$snapshots = $this->budgetSnapshotMapper->findByMonth($userId, $month);
		if ($snapshots === []) {
			throw new \Exception($this->l->t('No budget snapshot found for this category and month'));
		}

		$snapshot = self::rowFor($snapshots, $categoryId)
			?? $this->addToSnapshot($userId, $categoryId, $month);
		if ($amount !== null) {
			$snapshot->setAmount($amount);
		}
		if ($period !== null) {
			$snapshot->setPeriod($period);
		}

		return $this->budgetSnapshotMapper->update($snapshot);
	}

	/**
	 * A category created after a month's adjustment was made has no row in
	 * it (#416). Give it one, holding the budget the month already shows for
	 * it, for the caller to change.
	 */
	private function addToSnapshot(string $userId, int $categoryId, string $month): BudgetSnapshot {
		try {
			$this->find($categoryId, $userId);
		} catch (DoesNotExistException $e) {
			// The mapper's own message carries the SQL, and this one reaches
			// the browser
			throw new \Exception($this->l->t('No budget snapshot found for this category and month'));
		}
		$current = $this->resolveEffectiveBudget($categoryId, $userId, $month);

		try {
			return $this->budgetSnapshotMapper->insert(
				$this->newSnapshot($userId, $categoryId, $month, $current['amount'], $current['period'])
			);
		} catch (DbException $e) {
			// An overlapping save (the page sends the amount and the period
			// separately) added the row first: use theirs
			$added = $e->getReason() === DbException::REASON_UNIQUE_CONSTRAINT_VIOLATION
				? self::rowFor($this->budgetSnapshotMapper->findByMonth($userId, $month), $categoryId)
				: null;
			if ($added === null) {
				throw $e;
			}
			return $added;
		}
	}

	private function newSnapshot(string $userId, int $categoryId, string $month, ?float $amount, string $period, ?string $now = null): BudgetSnapshot {
		$snapshot = new BudgetSnapshot();
		$snapshot->setUserId($userId);
		$snapshot->setCategoryId($categoryId);
		$snapshot->setEffectiveFrom($month);
		$snapshot->setAmount($amount);
		$snapshot->setPeriod($period);
		$snapshot->setCreatedAt($now ?? (new \DateTime())->format('Y-m-d H:i:s'));

		return $snapshot;
	}

	/**
	 * Budget a category for one month only (#507): the month gets this
	 * amount and the normal budget applies again after it. Null goes back to
	 * the normal budget.
	 *
	 * @throws \InvalidArgumentException|DoesNotExistException
	 */
	public function setOneMonthBudget(string $userId, int $categoryId, string $month, ?float $amount): void {
		$this->find($categoryId, $userId);
		if ($amount !== null && !($amount >= 0 && $amount < 1e12)) {
			throw new \InvalidArgumentException($this->l->t('Enter an amount of zero or more'));
		}
		$this->budgetSnapshotMapper->setOneMonthBudget(
			$userId, $categoryId, $month, $amount === null ? null : MoneyCalculator::add('0', $amount, 8)
		);
	}

	/** @param BudgetSnapshot[] $snapshots */
	private static function rowFor(array $snapshots, int $categoryId): ?BudgetSnapshot {
		foreach ($snapshots as $snapshot) {
			if ($snapshot->getCategoryId() === $categoryId) {
				return $snapshot;
			}
		}

		return null;
	}

	/**
	 * Resolve the effective budget for a category at a given month.
	 * Returns snapshot value if one applies, otherwise category default.
	 *
	 * @return array{amount: float|null, period: string}
	 */
	public function resolveEffectiveBudget(int $categoryId, string $userId, string $month): array {
		$snapshot = $this->budgetSnapshotMapper->findEffective($categoryId, $userId, $month);
		if ($snapshot !== null) {
			return [
				'amount' => $snapshot->getAmount(),
				'period' => $snapshot->getPeriod() ?? 'monthly',
			];
		}

		$category = $this->find($categoryId, $userId);
		return [
			'amount' => $category->getBudgetAmount(),
			'period' => $category->getBudgetPeriod() ?? 'monthly',
		];
	}

	/**
	 * Batch-resolve effective budgets for all categories at a given month.
	 *
	 * Each entry composes the full envelope math server-side so every
	 * surface agrees (#269 lesson):
	 *   amount    — manual/snapshot value (raw, for the budget input box)
	 *   period    — budget period
	 *   rollover  — envelope flag (eligible categories only)
	 *   carried   — carryover into this month (0 unless rollover), with the
	 *               money moved in or out of the envelope during it (#495)
	 *   moved     — the moved part of carried
	 *   envelope  — an envelope runs here this month, so money can be moved
	 *   available — effective budget incl. recurring fallback + carryover
	 *   bills     — only with bills on top (#507): the category's recurring
	 *               amount this month, added to amount in available
	 *   oneMonth  — only when the amount is for this month only (#507), with
	 *   normal    — the amount and period that apply again after it
	 *   thisMonthOnly — how much of available belongs to this month alone (a
	 *               one-month budget's difference, money moved), so a quarter's
	 *               or year's total counts it once, not three or twelve times
	 *   billsOverAverage — how far this month's bills are from their monthly
	 *               average, which is what a quarter or year is made of
	 *
	 * Returns map of categoryId => array.
	 */
	public function resolveEffectiveBudgets(string $userId, string $month, ?array $visibleAccountIds = null): array {
		$categories = $this->findAll($userId);
		$snapshotOverrides = $this->budgetSnapshotMapper->findEffectiveBatch($userId, $month);
		$carryovers = $this->carryoverService->getCarryovers($userId, $month, $categories, $visibleAccountIds);
		$envelopes = $this->carryoverService->runningEnvelopes($categories, $month);
		$moved = $envelopes === [] ? [] : $this->carryoverService->movedIn($userId, $month);
		// Categories the user doesn't budget against get no entry at all
		$notBudgeted = BudgetScope::excludedCategoryIds($categories);

		// Recurring fallback only applies to current/future months (#269).
		// Bills on top (#507) are part of every month's limit: without them
		// a past month was measured against its variable costs alone.
		$billsOnTop = $this->recurringBudgetService->isOnTop($userId);
		$recurring = $billsOnTop || $month >= $this->carryoverService->currentBudgetMonth($userId)
			? $this->recurringBudgetService->getMonthlyBudgetsByCategory($userId, $month)
			: [];
		$averages = $billsOnTop ? $this->recurringBudgetService->getMonthlyBudgetsByCategory($userId, $month, true) : [];

		$result = [];
		foreach ($categories as $category) {
			$catId = $category->getId();
			if (isset($notBudgeted[$catId])) {
				continue;
			}
			if (isset($snapshotOverrides[$catId])) {
				$amount = $snapshotOverrides[$catId]['amount'];
				$period = $snapshotOverrides[$catId]['period'];
			} else {
				$amount = $category->getBudgetAmount();
				$period = $category->getBudgetPeriod() ?? 'monthly';
			}

			$base = (float)($amount ?? 0);
			if (($billsOnTop || $base <= 0) && isset($recurring[$catId])) {
				$base = RecurringBudgetService::withBills($base, $this->recurringBudgetService->convertMonthlyToPeriod(
					(float)$recurring[$catId],
					$period
				), $billsOnTop);
			}
			$carried = $carryovers[$catId] ?? 0.0;

			$result[$catId] = [
				'amount' => $amount,
				'period' => $period,
				'rollover' => ($category->getBudgetRollover() ?? false)
					&& ($category->getBudgetPeriod() ?? 'monthly') === 'monthly'
					&& $category->getType() === 'expense',
				'carried' => round($carried, 2),
				'available' => round($base + $carried, 2),
				'moved' => isset($envelopes[$catId]) ? round($moved[$catId] ?? 0.0, 2) : 0.0,
				'envelope' => isset($envelopes[$catId]),
			];
			if ($billsOnTop) {
				$result[$catId]['bills'] = (float)($recurring[$catId] ?? 0);
			}
			if (!empty($snapshotOverrides[$catId]['oneMonth'])) {
				$normal = $snapshotOverrides[$catId]['normal'];
				$result[$catId]['oneMonth'] = true;
				$result[$catId]['normal'] = [
					'amount' => $normal !== null ? $normal['amount'] : $category->getBudgetAmount(),
					'period' => $normal['period'] ?? $category->getBudgetPeriod() ?? 'monthly',
				];
			}
			if ($period === 'weekly' || $period === 'monthly') {
				$once = $result[$catId]['moved'] + self::overNormal($result[$catId], (float)($recurring[$catId] ?? 0), $billsOnTop);
				if (abs($once) >= 0.005) {
					$result[$catId]['thisMonthOnly'] = round($once, 8);
				}
				$over = $billsOnTop ? (float)($recurring[$catId] ?? 0) - (float)($averages[$catId] ?? 0) : 0.0;
				if (abs($over) >= 0.005) {
					$result[$catId]['billsOverAverage'] = round($over, 8);
				}
			}
		}

		return $result;
	}

	/** What a one-month budget has over the normal one's share of the month. */
	private static function overNormal(array $entry, float $recurring, bool $billsOnTop): float {
		if (!isset($entry['normal'])) {
			return 0.0;
		}
		$normal = (float)BudgetPeriod::shareOf(max((float)($entry['normal']['amount'] ?? 0), 0.0), $entry['normal']['period'], '1');
		return RecurringBudgetService::withBills((float)$entry['amount'], $recurring, $billsOnTop)
			- RecurringBudgetService::withBills($normal, $recurring, $billsOnTop);
	}

	/** The amount set, with the bills when they come on top of it (#507). */
	private static function ownBudget(array $entry): float {
		return isset($entry['bills'])
			? round((float)$entry['available'] - (float)$entry['carried'], 2)
			: (float)($entry['amount'] ?? 0);
	}

	public function getBudgetAnalysis(string $userId, ?string $month = null, ?array $visibleAccountIds = null): array {
		if (!$month) {
			// This month on the user's calendar, not the server's
			$month = substr($this->carryoverService->today($userId), 0, 7);
		}

		$startDate = $month . '-01';
		$endDate = date('Y-m-t', strtotime($startDate));

		$categories = $this->findAll($userId);

		// Resolve effective budgets for this month (snapshot-aware)
		$effectiveBudgets = $this->resolveEffectiveBudgets($userId, $month, $visibleAccountIds);

		// Categories excluded from reports, or not budgeted against
		$notBudgeted = BudgetScope::excludedCategoryIds($categories);

		// Split categories by type for correct transaction type queries
		$expenseCategoryIds = [];
		$incomeCategoryIds = [];
		foreach ($categories as $category) {
			if ($category->getExcludedFromReports() || isset($notBudgeted[$category->getId()])) {
				continue;
			}
			$catId = $category->getId();
			$budget = self::ownBudget($effectiveBudgets[$catId] ?? []);
			if ($budget > 0) {
				if ($category->getType() === 'income') {
					$incomeCategoryIds[] = $catId;
				} else {
					$expenseCategoryIds[] = $catId;
				}
			}
		}

		// Batch queries: debit for expenses, credit for income
		$spendingMap = $this->transactionMapper->getCategorySpendingBatch(
			$expenseCategoryIds, $startDate, $endDate, 'debit', forBudget: true
		);
		$incomeMap = $this->transactionMapper->getCategorySpendingBatch(
			$incomeCategoryIds, $startDate, $endDate, 'credit', forBudget: true
		);
		$spendingMap = $spendingMap + $incomeMap;

		$analysis = [];
		foreach ($categories as $category) {
			if ($category->getExcludedFromReports() || isset($notBudgeted[$category->getId()])) {
				continue;
			}
			$catId = $category->getId();
			$budget = self::ownBudget($effectiveBudgets[$catId] ?? []);
			if ($budget > 0) {
				$spent = $spendingMap[$catId] ?? 0.0;
				$remaining = $budget - $spent;
				$percentage = $budget > 0 ? ($spent / $budget) * 100 : 0;

				$analysis[] = [
					'category' => $category,
					'budget' => $budget,
					'spent' => $spent,
					'remaining' => $remaining,
					'percentage' => $percentage,
					'status' => $this->getBudgetStatus($percentage)
				];
			}
		}

		return $analysis;
	}

	/**
	 * "Ready to assign" for budget month $month: the income received in the
	 * month minus what the month's budgets hand out. Positive is money not
	 * yet given a job, negative means the budgets promise more than came in.
	 *
	 * Income: credits (net of any debits) filed under the user's income
	 * categories within the month's dates, start-day aware, through the same
	 * report-scoped aggregate the Budget page's spending figures use, so a
	 * report-excluded account or category counts here exactly as it counts
	 * there. An income category out of budgeting still counts: the money
	 * arrived even if the user sets no income target for it.
	 *
	 * Budgeted: each budgeted expense category's own budget for the month
	 * (manual/snapshot value, else the recurring fallback) turned into a
	 * monthly amount, over the categories BudgetScope keeps in budgeting and
	 * outside any report-excluded branch — the rows the Budget page lists.
	 * Envelope carryover is left out: money carried in was assigned from an
	 * earlier month's income, so counting it again would take it twice.
	 * Rollover therefore never changes this figure.
	 *
	 * Income from accounts in more than one currency is converted to the
	 * base currency, as the Budget page's spending is (getAllCategorySpending()).
	 *
	 * @param int[]|null $visibleAccountIds account scope, as the page's other calls
	 * @param array<int, array>|null $effectiveBudgets resolveEffectiveBudgets()
	 *                                                 output for $month when the caller already has it
	 * @return array{month: string, startDate: string, endDate: string, income: float, budgeted: float, amount: float}
	 */
	public function getReadyToAssign(string $userId, string $month, ?array $visibleAccountIds = null, ?array $effectiveBudgets = null): array {
		$categories = $this->findAll($userId);
		$effectiveBudgets ??= $this->resolveEffectiveBudgets($userId, $month, $visibleAccountIds);
		[$startDate, $endDate] = BudgetPeriod::range($month, $this->carryoverService->budgetStartDay($userId));

		$byId = [];
		foreach ($categories as $category) {
			$byId[$category->getId()] = $category;
		}
		$outOfReports = BudgetScope::reportExcludedIds($categories);

		$budgeted = [];
		foreach ($effectiveBudgets as $catId => $entry) {
			$category = $byId[$catId] ?? null;
			if ($category === null || $category->getType() !== 'expense' || isset($outOfReports[$catId])) {
				continue;
			}
			// available = base + carried; only the base is this month's money
			$base = MoneyCalculator::subtract(
				(string)($entry['available'] ?? 0),
				(string)($entry['carried'] ?? 0),
				6
			);
			if (MoneyCalculator::compare($base, '0', 6) <= 0) {
				continue;
			}
			$budgeted[] = [$base, (string)($entry['period'] ?? 'monthly')];
		}

		// The page's own income figures, in the base currency when the
		// accounts hold more than one
		$income = [];
		foreach ($this->getAllCategorySpending($userId, $startDate, $endDate, $visibleAccountIds, 'credit', true) as $row) {
			$catId = $row['categoryId'];
			$category = $byId[$catId] ?? null;
			if ($category === null || $category->getType() !== 'income' || isset($outOfReports[$catId])) {
				continue;
			}
			$income[] = $row['spent'];
		}

		$incomeTotal = MoneyCalculator::sum($income, 6);
		$budgetedTotal = BudgetPeriod::monthlyTotal($budgeted);

		return [
			'month' => $month,
			'startDate' => $startDate,
			'endDate' => $endDate,
			'income' => round(MoneyCalculator::toFloat($incomeTotal), 2),
			'budgeted' => round(MoneyCalculator::toFloat($budgetedTotal), 2),
			'amount' => round(MoneyCalculator::toFloat(MoneyCalculator::subtract($incomeTotal, $budgetedTotal, 6)), 2),
		];
	}

	private function getBudgetStatus(float $percentage): string {
		if ($percentage <= 50) {
			return 'good';
		} elseif ($percentage <= 80) {
			return 'warning';
		} elseif ($percentage <= 100) {
			return 'danger';
		} else {
			return 'over';
		}
	}

	/**
	 * The built-in default category catalog, with suggested budget
	 * percentages based on the 50/30/20 rule.
	 */
	public function getDefaultCategoryDefinitions(): array {
		return [
			// Income categories
			[
				'name' => 'Income',
				'type' => 'income',
				'icon' => 'icon-plus',
				'color' => '#4ade80',
				'children' => [
					['name' => 'Salary', 'icon' => 'icon-user'],
					['name' => 'Freelance', 'icon' => 'icon-briefcase'],
					['name' => 'Investment', 'icon' => 'icon-chart-line'],
					['name' => 'Other Income', 'icon' => 'icon-plus']
				]
			],
			// Expense categories with suggested budget percentages
			[
				'name' => 'Housing',
				'type' => 'expense',
				'icon' => 'icon-home',
				'color' => '#3b82f6',
				'budgetPercent' => 30,
				'children' => [
					['name' => 'Rent/Mortgage', 'icon' => 'icon-home', 'budgetPercent' => 25],
					['name' => 'Utilities', 'icon' => 'icon-flash', 'budgetPercent' => 3],
					['name' => 'Insurance', 'icon' => 'icon-shield', 'budgetPercent' => 1, 'period' => 'yearly'],
					['name' => 'Maintenance', 'icon' => 'icon-settings', 'budgetPercent' => 1]
				]
			],
			[
				'name' => 'Food',
				'type' => 'expense',
				'icon' => 'icon-food',
				'color' => '#f59e0b',
				'budgetPercent' => 15,
				'children' => [
					['name' => 'Groceries', 'icon' => 'icon-shopping-cart', 'budgetPercent' => 10],
					['name' => 'Dining Out', 'icon' => 'icon-restaurant', 'budgetPercent' => 4],
					['name' => 'Coffee/Tea', 'icon' => 'icon-coffee', 'budgetPercent' => 1]
				]
			],
			[
				'name' => 'Transportation',
				'type' => 'expense',
				'icon' => 'icon-car',
				'color' => '#8b5cf6',
				'budgetPercent' => 10,
				'children' => [
					['name' => 'Gas', 'icon' => 'icon-gas-station', 'budgetPercent' => 4],
					['name' => 'Car Payment', 'icon' => 'icon-car', 'budgetPercent' => 4],
					['name' => 'Public Transit', 'icon' => 'icon-bus', 'budgetPercent' => 1],
					['name' => 'Ride Share', 'icon' => 'icon-phone', 'budgetPercent' => 1]
				]
			],
			[
				'name' => 'Entertainment',
				'type' => 'expense',
				'icon' => 'icon-play',
				'color' => '#ec4899',
				'budgetPercent' => 5,
				'children' => [
					['name' => 'Movies/Shows', 'icon' => 'icon-video', 'budgetPercent' => 1],
					['name' => 'Music/Streaming', 'icon' => 'icon-music', 'budgetPercent' => 1],
					['name' => 'Games', 'icon' => 'icon-game', 'budgetPercent' => 1],
					['name' => 'Hobbies', 'icon' => 'icon-heart', 'budgetPercent' => 2]
				]
			],
			[
				'name' => 'Healthcare',
				'type' => 'expense',
				'icon' => 'icon-medical',
				'color' => '#ef4444',
				'budgetPercent' => 5,
				'children' => [
					['name' => 'Doctor Visits', 'icon' => 'icon-medical', 'budgetPercent' => 2],
					['name' => 'Prescriptions', 'icon' => 'icon-pill', 'budgetPercent' => 1],
					['name' => 'Insurance', 'icon' => 'icon-shield', 'budgetPercent' => 2]
				]
			],
			[
				'name' => 'Shopping',
				'type' => 'expense',
				'icon' => 'icon-shopping-bag',
				'color' => '#06b6d4',
				'budgetPercent' => 5,
				'children' => [
					['name' => 'Clothing', 'icon' => 'icon-shirt', 'budgetPercent' => 2],
					['name' => 'Electronics', 'icon' => 'icon-laptop', 'budgetPercent' => 2],
					['name' => 'Home Goods', 'icon' => 'icon-home', 'budgetPercent' => 1]
				]
			],
			[
				'name' => 'Savings',
				'type' => 'expense',
				'icon' => 'icon-piggy-bank',
				'color' => '#22c55e',
				'budgetPercent' => 20,
				'children' => [
					['name' => 'Emergency Fund', 'icon' => 'icon-shield', 'budgetPercent' => 10],
					['name' => 'Retirement', 'icon' => 'icon-clock', 'budgetPercent' => 5],
					['name' => 'Goals', 'icon' => 'icon-target', 'budgetPercent' => 5]
				]
			],
			[
				'name' => 'Subscriptions',
				'type' => 'expense',
				'icon' => 'icon-refresh',
				'color' => '#a855f7',
				'budgetPercent' => 3,
				'children' => [
					['name' => 'Streaming Services', 'icon' => 'icon-play', 'budgetPercent' => 1],
					['name' => 'Software', 'icon' => 'icon-code', 'budgetPercent' => 1],
					['name' => 'Memberships', 'icon' => 'icon-card', 'budgetPercent' => 1]
				]
			],
			[
				'name' => 'Personal',
				'type' => 'expense',
				'icon' => 'icon-user',
				'color' => '#f97316',
				'budgetPercent' => 5,
				'children' => [
					['name' => 'Grooming', 'icon' => 'icon-scissors', 'budgetPercent' => 1],
					['name' => 'Gifts', 'icon' => 'icon-gift', 'budgetPercent' => 2],
					['name' => 'Education', 'icon' => 'icon-book', 'budgetPercent' => 2]
				]
			]
		];
	}

	public function createDefaultCategories(string $userId, ?float $monthlyIncome = null): array {
		$created = [];
		foreach ($this->getDefaultCategoryDefinitions() as $categoryData) {
			$budgetAmount = null;
			if ($monthlyIncome && isset($categoryData['budgetPercent'])) {
				$budgetAmount = ($monthlyIncome * $categoryData['budgetPercent']) / 100;
			}

			// Reuse an existing root instead of failing on it: the seed button
			// must fill in whatever is missing, never abort because part of the
			// tree still exists — e.g. the income side after the user emptied
			// the expense side (#348).
			$parent = $this->getCategoryMapper()->findByName($userId, $categoryData['name'], $categoryData['type'], null);
			if ($parent === null) {
				$parent = $this->create(
					$userId,
					$categoryData['name'],
					$categoryData['type'],
					null,
					$categoryData['icon'],
					$categoryData['color'],
					$budgetAmount
				);

				$created[] = $parent;
			}

			foreach ($categoryData['children'] ?? [] as $childData) {
				if ($this->getCategoryMapper()->findByName($userId, $childData['name'], $categoryData['type'], $parent->getId()) !== null) {
					continue;
				}

				$childBudget = null;
				if ($monthlyIncome && isset($childData['budgetPercent'])) {
					$childBudget = ($monthlyIncome * $childData['budgetPercent']) / 100;
				}

				$child = $this->create(
					$userId,
					$childData['name'],
					$categoryData['type'],
					$parent->getId(),
					$childData['icon'],
					$parent->getColor(),
					$childBudget
				);

				// Set budget period if specified (e.g., yearly for insurance)
				if (isset($childData['period'])) {
					$child->setBudgetPeriod($childData['period']);
					$this->mapper->update($child);
				}

				$created[] = $child;
			}
		}

		return $created;
	}

	/**
	 * Remove duplicate categories, keeping only the first occurrence of each name/type/parent combination
	 */
	public function removeDuplicates(string $userId): array {
		$categories = $this->findAll($userId);
		$seen = [];
		$deleted = [];

		foreach ($categories as $category) {
			// Create a unique key based on name, type, and parent
			$key = $category->getName() . '|' . $category->getType() . '|' . ($category->getParentId() ?? 'null');

			if (isset($seen[$key])) {
				// This is a duplicate - check if it has transactions
				$transactions = $this->transactionMapper->findByCategory($category->getId(), $userId, 1);
				if (empty($transactions)) {
					// Check for children
					$children = $this->getCategoryMapper()->findChildren($userId, $category->getId());
					if (empty($children) && !$this->isUsedByProject($category->getId(), $userId)) {
						// Safe to delete
						$this->releaseReferences($category->getId(), $userId);
						$this->mapper->delete($category);
						$deleted[] = $category->getName();
					}
				}
			} else {
				$seen[$key] = $category->getId();
			}
		}

		return $deleted;
	}

	/**
	 * Delete all categories for a user
	 */
	/**
	 * Per-viewer report mute (card: write-shared excludedFromReports).
	 * Hides a category from THIS user's reports only — the owner's
	 * excluded_from_reports flag (which affects every viewer) is untouched.
	 */
	public function setReportMute(int $categoryId, string $userId, bool $muted): void {
		if ($this->categoryMuteMapper === null) {
			return;
		}
		if ($muted) {
			$this->categoryMuteMapper->addMute($userId, $categoryId);
		} else {
			$this->categoryMuteMapper->removeMute($userId, $categoryId);
		}
	}

	/** @return int[] Category ids this user muted from their own reports */
	public function getMutedCategoryIds(string $userId): array {
		return $this->categoryMuteMapper?->findMutedCategoryIds($userId) ?? [];
	}

	/**
	 * Whether a project still points at the category, which delete() refuses
	 * (#391); Setup's bulk deletes skip such a category instead.
	 */
	private function isUsedByProject(int $categoryId, string $userId): bool {
		try {
			$this->assertNotUsedByProject($categoryId, $userId);
			return false;
		} catch (\InvalidArgumentException $e) {
			return true;
		}
	}

	public function deleteAll(string $userId): int {
		$categories = $this->findAll($userId);
		$count = 0;

		// Delete children first, then parents
		$parents = [];
		$children = [];

		foreach ($categories as $category) {
			if ($category->getParentId() === null) {
				$parents[] = $category;
			} else {
				$children[] = $category;
			}
		}

		// Delete children first
		foreach ($children as $category) {
			$transactions = $this->transactionMapper->findByCategory($category->getId(), $userId, 1);
			if (empty($transactions) && !$this->isUsedByProject($category->getId(), $userId)) {
				$this->releaseReferences($category->getId(), $userId);
				$this->mapper->delete($category);
				$count++;
			}
		}

		// Then delete parents
		foreach ($parents as $category) {
			$remainingChildren = $this->getCategoryMapper()->findChildren($userId, $category->getId());
			$transactions = $this->transactionMapper->findByCategory($category->getId(), $userId, 1);
			if (empty($remainingChildren) && empty($transactions) && !$this->isUsedByProject($category->getId(), $userId)) {
				$this->releaseReferences($category->getId(), $userId);
				$this->mapper->delete($category);
				$count++;
			}
		}

		return $count;
	}

	/**
	 * Get suggested budget percentages
	 */
	public function getSuggestedBudgetPercentages(): array {
		return [
			'Housing' => 30,
			'Food' => 15,
			'Transportation' => 10,
			'Healthcare' => 5,
			'Entertainment' => 5,
			'Shopping' => 5,
			'Savings' => 20,
			'Subscriptions' => 3,
			'Personal' => 5,
		];
	}

	private function generateRandomColor(): string {
		$colors = [
			'#ef4444', '#f97316', '#f59e0b', '#eab308',
			'#84cc16', '#22c55e', '#10b981', '#14b8a6',
			'#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1',
			'#8b5cf6', '#a855f7', '#d946ef', '#ec4899'
		];

		return $colors[array_rand($colors)];
	}
}
