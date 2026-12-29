<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Db\TransactionSplit;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCA\Budget\Service\Export\TransactionCsvExporter;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\SplitTagService;
use OCA\Budget\Service\TransactionService;
use OCA\Budget\Service\TransactionSplitService;
use OCA\Budget\Service\TransactionTagService;
use OCA\Budget\Service\ValidationService;
use OCA\Budget\Traits\ApiErrorHandlerTrait;
use OCA\Budget\Traits\InputValidationTrait;
use OCA\Budget\Traits\SharedAccessTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataDownloadResponse;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

class TransactionController extends Controller {
	use ApiErrorHandlerTrait;
	use InputValidationTrait;
	use SharedAccessTrait;

	private TransactionService $service;
	private TransactionSplitService $splitService;
	private TransactionTagService $tagService;
	private ValidationService $validationService;
	private TransactionCsvExporter $csvExporter;
	private IL10N $l;
	private string $userId;

	public function __construct(
		IRequest $request,
		TransactionService $service,
		TransactionSplitService $splitService,
		TransactionTagService $tagService,
		ValidationService $validationService,
		GranularShareService $granularShareService,
		TransactionCsvExporter $csvExporter,
		IL10N $l,
		string $userId,
		LoggerInterface $logger,
		// The parts' own tags (#496, #515); last, as the tests build this
		// controller by position
		private ?SplitTagService $splitTagService = null,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->service = $service;
		$this->splitService = $splitService;
		$this->tagService = $tagService;
		$this->validationService = $validationService;
		$this->csvExporter = $csvExporter;
		$this->l = $l;
		$this->userId = $userId;
		$this->setLogger($logger);
		$this->setInputValidator($validationService);
		$this->setGranularShareService($granularShareService);
	}

	/**
	 * The accounts a list looks in. The list behind a report's slice
	 * ($inReports) looks in the ones the report covered, by the reports' own
	 * rule, and its filters keep to what a report counts.
	 *
	 * @param array<string, mixed> $filters
	 * @param int[]|null $accountIds the accounts ticked on the report
	 * @return int[]
	 */
	private function scopeList(array &$filters, bool $excludeShared, bool $inReports, ?array $accountIds, bool $includeUntagged): array {
		if (!$inReports) {
			return $this->getEffectiveAccountIds($excludeShared);
		}
		[$filters['accountId'], $visibleAccountIds] = $this->resolveAccountScope($filters['accountId'], $accountIds, $excludeShared);
		$filters['inReports'] = true;
		$filters['includeUntagged'] = $includeUntagged;
		return $visibleAccountIds;
	}

	/**
	 * @NoAdminRequired
	 */
	public function index(
		?int $accountId = null,
		int $limit = 100,
		int $page = 1,
		?string $search = null,
		?string $dateFrom = null,
		?string $dateTo = null,
		?string $createdAtFrom = null,
		?string $createdAtTo = null,
		?string $category = null,
		?string $type = null,
		?float $amountMin = null,
		?float $amountMax = null,
		?string $sort = 'date',
		?string $direction = 'desc',
		?string $status = null,
		?array $tagIds = null,
		?bool $reconciled = null,
		?bool $excludeShared = null,
		?array $accountIds = null,
		?bool $inReports = null,
		?bool $includeUntagged = null,
	): DataResponse {
		try {
			$offset = ($page - 1) * $limit;

			$filters = [
				'accountId' => $accountId,
				'search' => $search,
				'dateFrom' => $dateFrom,
				'dateTo' => $dateTo,
				'createdAtFrom' => $createdAtFrom,
				'createdAtTo' => $createdAtTo,
				'category' => $category,
				'type' => $type,
				'amountMin' => $amountMin,
				'amountMax' => $amountMax,
				'sort' => $sort,
				'direction' => $direction,
				'status' => $status,
				'tagIds' => $tagIds,
				'reconciled' => $reconciled,
			];

			$visibleAccountIds = $this->scopeList($filters, (bool)$excludeShared, (bool)$inReports, $accountIds, $includeUntagged ?? true);
			$result = $this->service->findWithFilters($this->userId, $filters, $limit, $offset, $visibleAccountIds);

			$transactions = TransactionService::hideUnseenLinkedAccounts(
				$result['transactions'],
				$this->getVisibleAccountIds()
			);
			$responseData = [
				'transactions' => $this->withListedPartTags($transactions),
				'total' => $result['total'],
				'page' => $page,
				'totalPages' => ceil($result['total'] / $limit),
				// The page's tags, keyed by transaction id: the list fetched
				// them with one request per row. The rows are the ones the
				// user may see, so their tags are too.
				'tags' => (object)$this->tagService->getTagsForTransactions(array_column($transactions, 'id')),
			];

			if (isset($result['runningBalances'])) {
				$responseData['runningBalances'] = $result['runningBalances'];
			}

			return new DataResponse($responseData);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to retrieve transactions'));
		}
	}

	/**
	 * All transaction IDs matching the given filters (no pagination), for the
	 * transactions list's "select all matching" bulk selection. Same filter
	 * semantics and account scoping as index(). billCount reports how many of
	 * the matches were auto-generated from bills, so the client can warn
	 * before a bulk delete.
	 *
	 * @NoAdminRequired
	 */
	public function ids(
		?int $accountId = null,
		?string $search = null,
		?string $dateFrom = null,
		?string $dateTo = null,
		?string $createdAtFrom = null,
		?string $createdAtTo = null,
		?string $category = null,
		?string $type = null,
		?float $amountMin = null,
		?float $amountMax = null,
		?string $status = null,
		?array $tagIds = null,
		?bool $reconciled = null,
		?bool $excludeShared = null,
		?array $accountIds = null,
		?bool $inReports = null,
		?bool $includeUntagged = null,
	): DataResponse {
		try {
			$filters = [
				'accountId' => $accountId,
				'search' => $search,
				'dateFrom' => $dateFrom,
				'dateTo' => $dateTo,
				'createdAtFrom' => $createdAtFrom,
				'createdAtTo' => $createdAtTo,
				'category' => $category,
				'type' => $type,
				'amountMin' => $amountMin,
				'amountMax' => $amountMax,
				'status' => $status,
				'tagIds' => $tagIds,
				'reconciled' => $reconciled,
			];

			$visibleAccountIds = $this->scopeList($filters, (bool)$excludeShared, (bool)$inReports, $accountIds, $includeUntagged ?? true);
			$result = $this->service->findIdsWithFilters($this->userId, $filters, $visibleAccountIds);

			return new DataResponse([
				'ids' => $result['ids'],
				'total' => count($result['ids']),
				'billCount' => $result['billCount'],
			]);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to retrieve transactions'));
		}
	}

	/**
	 * Every transaction matching the given filters as a CSV download.
	 *
	 * Same filter semantics and account scoping as index(), minus the
	 * pagination: the list view's own export used to build its CSV from the
	 * rows already on screen, so a year-end export silently stopped at one
	 * page (#344).
	 *
	 * @NoAdminRequired
	 */
	public function export(
		?int $accountId = null,
		?string $search = null,
		?string $dateFrom = null,
		?string $dateTo = null,
		?string $createdAtFrom = null,
		?string $createdAtTo = null,
		?string $category = null,
		?string $type = null,
		?float $amountMin = null,
		?float $amountMax = null,
		?string $sort = 'date',
		?string $direction = 'desc',
		?string $status = null,
		?array $tagIds = null,
		?bool $reconciled = null,
		?bool $excludeShared = null,
		?string $filename = null,
		?array $accountIds = null,
		?bool $inReports = null,
		?bool $includeUntagged = null,
	): DataDownloadResponse|DataResponse {
		try {
			$filters = [
				'accountId' => $accountId,
				'search' => $search,
				'dateFrom' => $dateFrom,
				'dateTo' => $dateTo,
				'createdAtFrom' => $createdAtFrom,
				'createdAtTo' => $createdAtTo,
				'category' => $category,
				'type' => $type,
				'amountMin' => $amountMin,
				'amountMax' => $amountMax,
				'sort' => $sort,
				'direction' => $direction,
				'status' => $status,
				'tagIds' => $tagIds,
				'reconciled' => $reconciled,
			];

			$visibleAccountIds = $this->scopeList($filters, (bool)$excludeShared, (bool)$inReports, $accountIds, $includeUntagged ?? true);
			$batches = $this->service->findAllForExport($this->userId, $filters, $visibleAccountIds);

			$handle = fopen('php://memory', 'w+');
			$this->csvExporter->write($handle, $batches, $this->userId);
			rewind($handle);
			$csv = stream_get_contents($handle);
			fclose($handle);

			return new DataDownloadResponse(
				$csv,
				$this->exportFilename($filename),
				'text/csv'
			);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to export transactions'));
		}
	}

	/**
	 * A safe download filename. The caller passes the account or view name so
	 * the file is recognisable, but it reaches us as user-entered text, so
	 * everything outside a small safe set is dropped rather than escaped.
	 */
	private function exportFilename(?string $requested): string {
		$base = preg_replace('/[^A-Za-z0-9 _-]/', '', trim((string)$requested));
		$base = trim(preg_replace('/\s+/', '_', (string)$base), '_');

		if ($base === '') {
			$base = 'transactions';
		}

		return mb_substr($base, 0, 60) . '_' . date('Y-m-d') . '.csv';
	}

	/**
	 * @NoAdminRequired
	 */
	public function show(int $id): DataResponse {
		try {
			// Try own first, fall back to shared accounts
			try {
				$transaction = $this->service->find($id, $this->userId);
			} catch (\Exception $e) {
				$transaction = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
			}
			// With its category's name, as the list gives every row: the form
			// opened from a link to a row in a shared account names the
			// owner's category even when it isn't shared with the user
			return new DataResponse($transaction->jsonSerialize() + [
				'categoryName' => $this->service->categoryNameOf($transaction, $this->userId),
			]);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		}
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function create(
		int $accountId,
		string $date,
		string $description,
		float $amount,
		string $type,
		?int $categoryId = null,
		?string $vendor = null,
		?string $reference = null,
		?string $notes = null,
		bool $excludedFromForecast = false,
	): DataResponse {
		try {
			// Validate description: required unless a vendor names the
			// transaction (unnamed()), and stored empty when left out
			$descValidation = $this->validationService->validateDescription($description, false);
			if (!$descValidation['valid']) {
				return new DataResponse(['error' => $descValidation['error']], Http::STATUS_BAD_REQUEST);
			}
			$description = $descValidation['sanitized'] ?? '';

			// Validate date
			$dateValidation = $this->validationService->validateDate($date, $this->l->t('Date'), true);
			if (!$dateValidation['valid']) {
				return new DataResponse(['error' => $dateValidation['error']], Http::STATUS_BAD_REQUEST);
			}

			// Validate type
			$validTypes = ['credit', 'debit'];
			if (!in_array($type, $validTypes, true)) {
				return new DataResponse(['error' => $this->l->t('Invalid transaction type. Must be credit or debit')], Http::STATUS_BAD_REQUEST);
			}

			// Validate optional fields
			if ($vendor !== null) {
				$vendorValidation = $this->validationService->validateVendor($vendor);
				if (!$vendorValidation['valid']) {
					return new DataResponse(['error' => $vendorValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$vendor = $vendorValidation['sanitized'];
			}
			if ($this->unnamed($description, $vendor)) {
				return $this->unnamedRefusal();
			}

			if ($reference !== null) {
				$refValidation = $this->validationService->validateReference($reference);
				if (!$refValidation['valid']) {
					return new DataResponse(['error' => $refValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$reference = $refValidation['sanitized'];
			}

			if ($notes !== null) {
				$notesValidation = $this->validationService->validateNotes($notes);
				if (!$notesValidation['valid']) {
					return new DataResponse(['error' => $notesValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$notes = $notesValidation['sanitized'];
			}

			// For shared accounts, verify write access and resolve the account owner
			$effectiveUserId = $this->userId;
			if (!in_array($accountId, $this->granularShareService->getOwnAccountIds($this->userId))) {
				$this->requireWriteAccess('account', $accountId);
				// Find the account's actual owner for the service call
				$account = $this->service->findAccountById($accountId);
				$effectiveUserId = $account->getUserId();
			}

			// The row lands in the owner's ledger, so the category must be one
			// the owner can see — any other id leaked its name back (400)
			if ($categoryId !== null && $categoryId <= 0) {
				$categoryId = null;
			}
			$this->granularShareService->requireUsableCategory($effectiveUserId, $categoryId);
			// ...and on someone else's account, one this user can see too
			$this->granularShareService->requireCategoryVisibleToWriter($effectiveUserId, $this->userId, $categoryId);

			$transaction = $this->service->create(
				$effectiveUserId,
				$accountId,
				$date,
				$description,
				$amount,
				$type,
				$categoryId,
				$vendor,
				$reference,
				$notes,
				excludedFromForecast: $excludedFromForecast
			);
			return new DataResponse($transaction, Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to create transaction'));
		}
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function update(
		int $id,
		?string $date = null,
		?string $description = null,
		?float $amount = null,
		?string $type = null,
		?int $categoryId = null,
		?int $accountId = null,
		?string $vendor = null,
		?string $reference = null,
		?string $notes = null,
		?bool $reconciled = null,
		?string $status = null,
		?bool $excludedFromForecast = null,
	): DataResponse {
		try {
			$updates = [];
			$params = $this->request->getParams();

			// Validate description if provided. Left empty it is stored empty:
			// the column takes no null, and an edit that sent one failed.
			if ($description !== null) {
				$descValidation = $this->validationService->validateDescription($description, false);
				if (!$descValidation['valid']) {
					return new DataResponse(['error' => $descValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['description'] = $descValidation['sanitized'] ?? '';
			}

			// Validate date if provided
			if ($date !== null) {
				$dateValidation = $this->validationService->validateDate($date, $this->l->t('Date'), false);
				if (!$dateValidation['valid']) {
					return new DataResponse(['error' => $dateValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['date'] = $date;
			}

			// Validate type if provided
			if ($type !== null) {
				$validTypes = ['credit', 'debit'];
				if (!in_array($type, $validTypes, true)) {
					return new DataResponse(['error' => $this->l->t('Invalid transaction type. Must be credit or debit')], Http::STATUS_BAD_REQUEST);
				}
				$updates['type'] = $type;
			}

			// Nullable string fields: use getParams() to distinguish "sent as null"
			// from "not sent" (both map to null in method parameters).
			// The validators already handle null/empty → sanitized null.
			if (array_key_exists('vendor', $params)) {
				$vendorValidation = $this->validationService->validateVendor($params['vendor']);
				if (!$vendorValidation['valid']) {
					return new DataResponse(['error' => $vendorValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['vendor'] = $vendorValidation['sanitized'];
			}

			if (array_key_exists('reference', $params)) {
				$refValidation = $this->validationService->validateReference($params['reference']);
				if (!$refValidation['valid']) {
					return new DataResponse(['error' => $refValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['reference'] = $refValidation['sanitized'];
			}

			if (array_key_exists('notes', $params)) {
				$notesValidation = $this->validationService->validateNotes($params['notes']);
				if (!$notesValidation['valid']) {
					return new DataResponse(['error' => $notesValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['notes'] = $notesValidation['sanitized'];
			}

			// Handle non-string fields
			if ($amount !== null) {
				$updates['amount'] = $amount;
			}
			if (array_key_exists('categoryId', $params)) {
				$catValue = $params['categoryId'];
				// Empty or 0 means uncategorised
				$updates['categoryId'] = ($catValue === null || $catValue === '' || (int)$catValue <= 0) ? null : (int)$catValue;
			}
			if ($accountId !== null) {
				$updates['accountId'] = $accountId;
			}
			if ($reconciled !== null) {
				$updates['reconciled'] = $reconciled;
			}
			if ($excludedFromForecast !== null) {
				$updates['excludedFromForecast'] = $excludedFromForecast;
			}
			if ($status !== null) {
				if (!in_array($status, ['cleared', 'scheduled', 'pending'], true)) {
					return new DataResponse(['error' => $this->l->t('Invalid status. Must be cleared, scheduled or pending')], Http::STATUS_BAD_REQUEST);
				}
				$updates['status'] = $status;
			}

			if (empty($updates)) {
				return new DataResponse(['error' => $this->l->t('No valid fields to update')], Http::STATUS_BAD_REQUEST);
			}

			// Resolve account owner for shared accounts
			$effectiveUserId = $this->userId;
			$storedCategoryId = null;
			try {
				$existing = $this->service->find($id, $this->userId);
			} catch (\Exception $e) {
				$existing = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
				$storedCategoryId = $existing->getCategoryId();
				if ($existing->getAccountId() !== null) {
					$this->requireWriteAccess('account', $existing->getAccountId());
					$account = $this->service->findAccountById($existing->getAccountId());
					$effectiveUserId = $account->getUserId();
				}
			}

			// A description or a vendor has to name the row once the edit is
			// made: taking one out leaves the other, as sent or as it was. The
			// list edits the vendor cell on its own, so clearing the vendor of
			// a row the app booked with no description is refused too.
			if (array_key_exists('description', $updates) || array_key_exists('vendor', $updates)) {
				$descriptionAfter = array_key_exists('description', $updates) ? $updates['description'] : $existing->getDescription();
				$vendorAfter = array_key_exists('vendor', $updates) ? $updates['vendor'] : $existing->getVendor();
				if ($this->unnamed($descriptionAfter, $vendorAfter)) {
					return $this->unnamedRefusal();
				}
			}

			if (array_key_exists('categoryId', $updates)) {
				$this->granularShareService->requireUsableCategory($effectiveUserId, $updates['categoryId']);
				// A row the owner filed under a category this user can't see
				// keeps saving with it; changing to one is refused
				$this->granularShareService->requireCategoryVisibleToWriter(
					$effectiveUserId, $this->userId, $updates['categoryId'], [$storedCategoryId]
				);
			}

			// The service only checks the new account against the ledger
			// owner's accounts, so on a shared account any of the owner's,
			// shared or not, would do. It has to be one this user can write to.
			if (isset($updates['accountId'])) {
				if (!$this->granularShareService->canAccess($this->userId, 'account', $updates['accountId'])) {
					return new DataResponse(['error' => $this->l->t('Account not found')], Http::STATUS_NOT_FOUND);
				}
				$this->requireWriteAccess('account', $updates['accountId']);
			}

			$transaction = $this->service->update($id, $effectiveUserId, $updates, $this->userId);
			return new DataResponse($transaction);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to update transaction'), Http::STATUS_BAD_REQUEST, ['transactionId' => $id]);
		}
	}

	/**
	 * Whether a transaction would be named by neither a description nor a
	 * vendor. Either will do (#399): Mark Paid and Mark Received book their
	 * rows with the bill's or income's name as the vendor and no
	 * description, and the form wouldn't save a date change on one until a
	 * description was made up for it.
	 */
	private function unnamed(?string $description, ?string $vendor): bool {
		return trim((string)$description) === '' && trim((string)$vendor) === '';
	}

	/** The refusal for a transaction unnamed() finds: its description is missing */
	private function unnamedRefusal(): DataResponse {
		return new DataResponse(
			['error' => $this->validationService->validateDescription(null, true)['error']],
			Http::STATUS_BAD_REQUEST
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function destroy(int $id): DataResponse {
		try {
			// Try own accounts first
			$effectiveUserId = $this->userId;
			try {
				$this->service->find($id, $this->userId);
			} catch (\Exception $e) {
				// Fall back to shared accounts — verify write access
				$transaction = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
				$this->requireWriteAccess('account', $transaction->getAccountId());
				$account = $this->service->findAccountById($transaction->getAccountId());
				$effectiveUserId = $account->getUserId();
			}

			$this->service->delete($id, $effectiveUserId);
			return new DataResponse(['status' => 'success']);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		}
	}

	/**
	 * @NoAdminRequired
	 */
	public function search(string $query, int $limit = 100): DataResponse {
		try {
			$transactions = $this->service->search($this->getEffectiveUserId(), $query, $limit);
			return new DataResponse($transactions);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to search transactions'));
		}
	}

	/**
	 * @NoAdminRequired
	 */
	public function uncategorized(int $limit = 100): DataResponse {
		try {
			$transactions = $this->service->findUncategorized($this->getEffectiveUserId(), $limit);
			return new DataResponse($transactions);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to retrieve uncategorized transactions'));
		}
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function bulkCategorize(array $updates): DataResponse {
		try {
			$categoryOf = [];
			$malformed = 0;
			foreach ($updates as $update) {
				if (!is_array($update) || !isset($update['id']) || !is_numeric($update['id'])) {
					$malformed++;
					continue;
				}
				$raw = $update['categoryId'] ?? null;
				$categoryOf[(int)$update['id']] = ($raw === null || $raw === '' || (int)$raw <= 0) ? null : (int)$raw;
			}

			[$byOwner, $refused] = $this->writableIdsByOwner(array_keys($categoryOf));
			$results = ['success' => 0, 'failed' => $malformed + count($refused)];
			foreach ($byOwner as $owner => $ownerIds) {
				// The category check every other write path makes (#359): the
				// row is in its account owner's ledger, and any other id was
				// stored and its name shown back in the transaction list
				$usable = [];
				foreach ($ownerIds as $id) {
					try {
						$this->granularShareService->requireUsableCategory((string)$owner, $categoryOf[$id]);
						$this->granularShareService->requireCategoryVisibleToWriter((string)$owner, $this->userId, $categoryOf[$id]);
						$usable[] = ['id' => $id, 'categoryId' => $categoryOf[$id]];
					} catch (\InvalidArgumentException $e) {
						$results['failed']++;
					}
				}
				if ($usable !== []) {
					$part = $this->service->bulkCategorize((string)$owner, $usable);
					$results['success'] += (int)($part['success'] ?? 0);
					$results['failed'] += (int)($part['failed'] ?? 0);
				}
			}
			return new DataResponse($results);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to categorize transactions'));
		}
	}

	/**
	 * Get potential transfer matches for a transaction
	 *
	 * @NoAdminRequired
	 */
	public function getMatches(int $id, int $dateWindow = 3): DataResponse {
		try {
			// A transfer's counterpart legitimately sits in an account owned by
			// someone else, so search every account this user may write to
			// rather than their own rows — the own-scoped search is what hid
			// cross-owner pairs (#378). Writable, not merely visible: link()
			// writes BOTH legs, so a read-only candidate could never be linked.
			$source = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
			$this->requireWriteAccess('account', $source->getAccountId());

			// Manual dialog: include cross-currency candidates — the user picks,
			// and linkTransactions() accepts different amounts across currencies.
			// For the same reason it offers rows a bill or an income booked,
			// which no automatic flow pairs.
			$matches = $this->service->findPotentialMatches(
				$id,
				$this->userId,
				$dateWindow,
				true,
				$this->getWritableAccountIds(),
				true
			);
			return new DataResponse([
				'matches' => $matches,
				'count' => count($matches)
			]);
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		}
	}

	/**
	 * Link two transactions as a transfer pair
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function link(int $id, int $targetId): DataResponse {
		try {
			// Either leg can sit in an account owned by someone else — the two
			// legs of a transfer into a shared account belong to that account's
			// owner, not to whoever is clicking. Authorize against what this
			// user can see and write to, then scope the service the same way
			// instead of to the acting user, whose own-scoped lookup would find
			// neither row (#368).
			$visibleAccountIds = $this->getVisibleAccountIds();
			foreach ([$id, $targetId] as $legId) {
				$leg = $this->service->findForAccounts($legId, $visibleAccountIds);
				$this->requireWriteAccess('account', $leg->getAccountId());
			}

			$result = $this->service->linkTransactions($id, $targetId, $this->userId, $visibleAccountIds);
			return new DataResponse($result);
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (DoesNotExistException $e) {
			// Not handleValidationError: its "message" is the failing SQL, which
			// this endpoint put in front of the user verbatim (#368)
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		} catch (\Exception $e) {
			// Use validation error handler to show actual message (e.g., "already linked")
			return $this->handleValidationError($e);
		}
	}

	/**
	 * Convert a transaction into a transfer by creating its opposite leg
	 * in another account and linking the pair
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function convertToTransfer(int $id, int $targetAccountId): DataResponse {
		try {
			// Same shared-account scoping as link() — the counterpart is
			// created in the target account, so both must be writable (#368)
			$visibleAccountIds = $this->getVisibleAccountIds();
			$source = $this->service->findForAccounts($id, $visibleAccountIds);
			$this->requireWriteAccess('account', $source->getAccountId());
			$this->requireWriteAccess('account', $targetAccountId);

			$result = $this->service->convertToTransfer($id, $targetAccountId, $this->userId, $visibleAccountIds);
			return new DataResponse($result);
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (DoesNotExistException $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		} catch (\Exception $e) {
			// Use validation error handler to show actual message (e.g., "already linked")
			return $this->handleValidationError($e);
		}
	}

	/**
	 * Unlink a transaction from its transfer partner
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function unlink(int $id): DataResponse {
		try {
			$visibleAccountIds = $this->getVisibleAccountIds();
			$transaction = $this->service->findForAccounts($id, $visibleAccountIds);
			$this->requireWriteAccess('account', $transaction->getAccountId());
			// Unlinking clears the other side's link too, so its account must
			// be writable as well, as link() requires. Without this a share
			// recipient could change a row in an account never shared with them
			// (GHSA-c2qv-6p3r-hjc7).
			$partnerAccountId = $this->service->transferPartnerAccountId($transaction);
			if ($partnerAccountId !== null) {
				$this->requireWriteAccess('account', $partnerAccountId);
			}

			$result = $this->service->unlinkTransaction($id, $this->userId, $visibleAccountIds);
			return new DataResponse($result);
		} catch (\InvalidArgumentException $e) {
			// A refusal says why (a recurring transfer's pre-booked pair)
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to unlink transaction'), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * File a transaction under one of the user's bills as a payment of it
	 * (#399). TransactionService::attachToBill() has the rules.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function linkBill(int $id, int $billId): DataResponse {
		try {
			$this->requireWritableRow($id);
			return new DataResponse($this->service->attachToBill($id, $billId, $this->userId, $this->getWritableAccountIds()));
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (DoesNotExistException $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		} catch (\InvalidArgumentException $e) {
			// A refusal says why (another bill's payment, another account)
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to link the transaction to the bill'), Http::STATUS_BAD_REQUEST, ['transactionId' => $id]);
		}
	}

	/**
	 * Take a transaction out of the bill it is filed under (#399).
	 * TransactionService::detachFromBill() has the rules.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function unlinkBill(int $id): DataResponse {
		try {
			$this->requireWritableRow($id);
			return new DataResponse($this->service->detachFromBill($id, $this->userId, $this->getWritableAccountIds()));
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (DoesNotExistException $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		} catch (\InvalidArgumentException $e) {
			// A refusal says why (the bill's latest payment, its next one)
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to unlink the transaction from the bill'), Http::STATUS_BAD_REQUEST, ['transactionId' => $id]);
		}
	}

	/**
	 * A row this user can see and change. It may sit in an account shared
	 * with them, and one shared read-only is refused with that reason rather
	 * than as not found, as Link transfer does (#368).
	 *
	 * @throws DoesNotExistException when the user can't see the row
	 * @throws ReadOnlyShareException when its account is shared read-only
	 */
	private function requireWritableRow(int $id): void {
		$transaction = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
		$this->requireWriteAccess('account', $transaction->getAccountId());
	}

	/**
	 * Bulk find and match transactions
	 * Auto-links single matches, returns multiple matches for manual review
	 *
	 * The import screen runs this after every import and passes the rows it
	 * imported in $transactionIds, so only those are paired up. Without them
	 * the whole ledger is searched.
	 *
	 * @NoAdminRequired
	 * @deprecated Use scanMatches + bulkLink instead
	 * @param int[]|null $transactionIds
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function bulkMatch(int $dateWindow = 3, ?array $transactionIds = null): DataResponse {
		try {
			$result = $this->service->bulkFindAndMatch(
				$this->userId,
				$dateWindow,
				100,
				$this->getWritableAccountIds(),
				$transactionIds === null ? null : array_map('intval', $transactionIds)
			);
			return new DataResponse($result);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to bulk match transactions'));
		}
	}

	/**
	 * Scan for potential transfer matches (read-only, no linking)
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function scanMatches(int $dateWindow = 3): DataResponse {
		try {
			$result = $this->service->scanForMatches($this->userId, $dateWindow, 100, $this->getWritableAccountIds());
			return new DataResponse($result);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to scan for matches'));
		}
	}

	/**
	 * Transfers among the newest transactions that look unmatched, for the
	 * dashboard tile. Matching costs a search per transaction, so the tile
	 * doesn't go through all of them as Match Transfers does.
	 *
	 * @NoAdminRequired
	 */
	public function unmatchedTransfers(): DataResponse {
		try {
			return new DataResponse($this->service->scanForMatches($this->userId, 3, 50, $this->getWritableAccountIds(), true));
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to scan for matches'));
		}
	}

	/**
	 * Bulk link transaction pairs
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function bulkLink(): DataResponse {
		try {
			$params = $this->request->getParams();
			$pairs = $params['pairs'] ?? [];

			if (empty($pairs) || !is_array($pairs)) {
				return new DataResponse(['error' => $this->l->t('No valid pairs provided')], Http::STATUS_BAD_REQUEST);
			}

			$result = $this->service->bulkLinkTransactions($this->userId, $pairs, $this->getWritableAccountIds());
			return new DataResponse($result);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to bulk link transactions'));
		}
	}

	/**
	 * A transaction this user can see, and the user its rows belong to: the
	 * owner of its account.
	 *
	 * The services scope every lookup to the user they are given, and a row
	 * in an account shared with this user belongs to the account's owner, so
	 * acting as themselves a recipient found nothing ("Transaction not
	 * found") on rows they could see and edit. They act as the owner, after
	 * the write check, as ApiV1TransactionController::findWritable() does
	 * (#333/#334).
	 *
	 * @return array{0: \OCA\Budget\Db\Transaction, 1: string}
	 * @throws DoesNotExistException when the user can't see the transaction
	 * @throws ReadOnlyShareException when $write and the account is shared read-only
	 */
	private function findWithOwner(int $id, bool $write): array {
		$transaction = $this->service->findForAccounts($id, $this->getVisibleAccountIds());
		$accountId = (int)$transaction->getAccountId();
		if (in_array($accountId, $this->granularShareService->getOwnAccountIds($this->userId), true)) {
			return [$transaction, $this->userId];
		}
		if ($write) {
			$this->requireWriteAccess('account', $accountId);
		}
		return [$transaction, $this->service->findAccountById($accountId)->getUserId()];
	}

	/**
	 * The ids a bulk action names, grouped by the user each row belongs to
	 * (its account's owner), keeping only rows this user may change; see
	 * findWithOwner(). A row they can't see, or see read-only, is refused
	 * on its own with a plain reason, never the failing lookup's SQL.
	 *
	 * @param array $ids as sent by the client
	 * @return array{0: array<string, int[]>, 1: list<array{id: int, message: string}>}
	 */
	private function writableIdsByOwner(array $ids): array {
		$ids = array_values(array_unique(array_map('intval', $ids)));
		$accountOf = $this->service->findAccountIdsWithin($ids, $this->getVisibleAccountIds());
		$ownAccountIds = $this->granularShareService->getOwnAccountIds($this->userId);

		$ownerOf = [];
		$byOwner = [];
		$refused = [];
		foreach ($ids as $id) {
			$accountId = $accountOf[$id] ?? null;
			if ($accountId === null) {
				$refused[] = ['id' => $id, 'message' => $this->l->t('%1$s not found', [$this->l->t('Transaction')])];
				continue;
			}
			if (!array_key_exists($accountId, $ownerOf)) {
				if (in_array($accountId, $ownAccountIds, true)) {
					$ownerOf[$accountId] = $this->userId;
				} elseif ($this->granularShareService->canWrite($this->userId, 'account', $accountId)) {
					$ownerOf[$accountId] = $this->service->findAccountById($accountId)->getUserId();
				} else {
					$ownerOf[$accountId] = null;
				}
			}
			if ($ownerOf[$accountId] === null) {
				$refused[] = ['id' => $id, 'message' => $this->l->t('This shared item is read-only')];
				continue;
			}
			$byOwner[$ownerOf[$accountId]][] = $id;
		}

		return [$byOwner, $refused];
	}

	/**
	 * Run a bulk service call once per owner from writableIdsByOwner() and
	 * add up what each returns, counting the refused rows as failed.
	 *
	 * @param array<string, int[]> $byOwner
	 * @param list<array{id: int, message: string}> $refused
	 * @param callable(string, int[]): array $run
	 * @param bool $withErrors whether the response lists each failure
	 */
	private function runAsOwners(array $byOwner, array $refused, callable $run, bool $withErrors = true): array {
		$results = ['success' => 0, 'failed' => count($refused)];
		if ($withErrors) {
			$results['errors'] = $refused;
		}
		foreach ($byOwner as $owner => $ownerIds) {
			$part = $run((string)$owner, $ownerIds);
			$results['success'] += (int)($part['success'] ?? 0);
			$results['failed'] += (int)($part['failed'] ?? 0);
			if ($withErrors) {
				$results['errors'] = array_merge($results['errors'], $part['errors'] ?? []);
			}
		}
		return $results;
	}

	/**
	 * The categories a transaction carries now, its own and its parts'. A
	 * write recipient may keep these on it even when one was never shared
	 * with them (GranularShareService::requireCategoryVisibleToWriter()), so
	 * a split the owner filed that way can still be edited.
	 *
	 * @return array<int|null>
	 */
	private function categoriesOn(\OCA\Budget\Db\Transaction $transaction, string $owner): array {
		$ids = [$transaction->getCategoryId()];
		foreach ($this->splitService->getSplits((int)$transaction->getId(), $owner) as $part) {
			$ids[] = $part->getCategoryId();
		}
		return $ids;
	}

	/** A split part's category as the split service reads it: empty or 0 is none. */
	private static function partCategoryOf(mixed $raw): ?int {
		if ($raw === null || $raw === '' || $raw === false || !is_numeric($raw)) {
			return null;
		}
		$id = (int)$raw;
		return $id > 0 ? $id : null;
	}

	/**
	 * A bulk-edit yes/no flag as sent by the client: a bool, 0/1 or
	 * "0"/"1"/"true"/"false". Anything else (null included) is null, which
	 * the caller refuses.
	 */
	private static function parseBulkFlag(mixed $raw): ?bool {
		if (is_bool($raw)) {
			return $raw;
		}
		if ($raw === 1 || $raw === '1' || $raw === 'true') {
			return true;
		}
		if ($raw === 0 || $raw === '0' || $raw === 'false') {
			return false;
		}
		return null;
	}

	/**
	 * The ledger-category check for a row of $ownerId's. On the user's own
	 * rows the refusal stays the plain "Category not found"; on someone
	 * else's it says whose categories are needed, as the API does.
	 *
	 * @throws \InvalidArgumentException
	 */
	private function requireOwnersCategory(string $ownerId, ?int $categoryId): void {
		try {
			$this->granularShareService->requireUsableCategory($ownerId, $categoryId);
		} catch (\InvalidArgumentException $e) {
			if ($ownerId === $this->userId) {
				throw $e;
			}
			throw new \InvalidArgumentException(
				$this->l->t("Category not found. It must be one of the account owner's categories"),
				0,
				$e
			);
		}
	}

	/**
	 * Bulk delete transactions
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function bulkDelete(array $ids): DataResponse {
		try {
			if (empty($ids)) {
				return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
			}

			[$byOwner, $refused] = $this->writableIdsByOwner($ids);
			$results = $this->runAsOwners($byOwner, $refused,
				fn (string $owner, array $ownerIds) => $this->service->bulkDelete($owner, $ownerIds));
			return new DataResponse($results);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to delete transactions'));
		}
	}

	/**
	 * Bulk update reconciled status
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function bulkReconcile(array $ids, bool $reconciled): DataResponse {
		try {
			if (empty($ids)) {
				return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
			}

			[$byOwner, $refused] = $this->writableIdsByOwner($ids);
			$results = $this->runAsOwners($byOwner, $refused,
				fn (string $owner, array $ownerIds) => $this->service->bulkReconcile($owner, $ownerIds, $reconciled, $this->userId),
				false);
			return new DataResponse($results);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to update reconcile status'));
		}
	}

	/**
	 * Bulk edit transaction fields
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function bulkEdit(array $ids, array $updates): DataResponse {
		try {
			if (empty($ids)) {
				return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
			}

			if (empty($updates)) {
				return new DataResponse(['error' => $this->l->t('No update fields provided')], Http::STATUS_BAD_REQUEST);
			}

			// Validate allowed fields
			$allowedFields = ['categoryId', 'vendor', 'reference', 'notes', 'excludedFromForecast'];
			$invalidFields = array_diff(array_keys($updates), $allowedFields);
			if (!empty($invalidFields)) {
				return new DataResponse([
					'error' => $this->l->t('Invalid fields: %1$s', [implode(', ', $invalidFields)])
				], Http::STATUS_BAD_REQUEST);
			}

			// Exclude from forecast (#491): only a real yes or no. The form
			// leaves the key out for "Don't change", so a null or anything
			// else is a bad request rather than a silent false.
			if (array_key_exists('excludedFromForecast', $updates)) {
				$flag = self::parseBulkFlag($updates['excludedFromForecast']);
				if ($flag === null) {
					return new DataResponse([
						'error' => $this->l->t('Invalid fields: %1$s', ['excludedFromForecast'])
					], Http::STATUS_BAD_REQUEST);
				}
				$updates['excludedFromForecast'] = $flag;
			}

			// Validate and sanitize string fields
			if (isset($updates['vendor'])) {
				$vendorValidation = $this->validationService->validateVendor($updates['vendor']);
				if (!$vendorValidation['valid']) {
					return new DataResponse(['error' => $vendorValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['vendor'] = $vendorValidation['sanitized'];
			}

			if (isset($updates['reference'])) {
				$refValidation = $this->validationService->validateReference($updates['reference']);
				if (!$refValidation['valid']) {
					return new DataResponse(['error' => $refValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['reference'] = $refValidation['sanitized'];
			}

			if (isset($updates['notes'])) {
				$notesValidation = $this->validationService->validateNotes($updates['notes']);
				if (!$notesValidation['valid']) {
					return new DataResponse(['error' => $notesValidation['error']], Http::STATUS_BAD_REQUEST);
				}
				$updates['notes'] = $notesValidation['sanitized'];
			}

			[$byOwner, $refused] = $this->writableIdsByOwner($ids);

			if (array_key_exists('categoryId', $updates)) {
				$raw = $updates['categoryId'];
				$updates['categoryId'] = ($raw === null || $raw === '' || (int)$raw <= 0) ? null : (int)$raw;
				// Each row lands in its account owner's ledger, so the category
				// has to be one every owner in the selection can see
				foreach (array_keys($byOwner) as $owner) {
					$this->requireOwnersCategory((string)$owner, $updates['categoryId']);
					$this->granularShareService->requireCategoryVisibleToWriter((string)$owner, $this->userId, $updates['categoryId']);
				}
			}

			$results = $this->runAsOwners($byOwner, $refused,
				fn (string $owner, array $ownerIds) => $this->service->bulkEdit($owner, $ownerIds, $updates));
			return new DataResponse($results);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to bulk edit transactions'));
		}
	}

	/**
	 * Bulk add and/or remove global tags across selected transactions (#379).
	 *
	 * Global tags only -- see TransactionTagService::bulkUpdateGlobalTags for
	 * why category-scoped tags are refused here. The service owns the domain
	 * rules (global-only, add/remove disjoint) and throws; this only checks the
	 * structural preconditions and maps a rejection onto a 400.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function bulkTags(array $ids, array $addTagIds = [], array $removeTagIds = []): DataResponse {
		try {
			if (empty($ids)) {
				return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
			}

			if (empty($addTagIds) && empty($removeTagIds)) {
				return new DataResponse(['error' => $this->l->t('No tags provided')], Http::STATUS_BAD_REQUEST);
			}

			$results = $this->tagService->bulkUpdateTags(
				$this->getEffectiveUserId(),
				array_map('intval', $ids),
				array_map('intval', $addTagIds),
				array_map('intval', $removeTagIds)
			);

			return new DataResponse($results);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to update transaction tags'), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * What the bulk tag picker may offer for a selection (#379).
	 *
	 * A POST because the selection can be thousands of ids -- "select all
	 * matching" materialises every one browser-side -- which is far past what
	 * belongs in a query string. It reads rather than writes.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function bulkTagOptions(array $ids): DataResponse {
		try {
			if (empty($ids)) {
				return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
			}

			$options = $this->tagService->getBulkTagOptions(
				$this->getEffectiveUserId(),
				array_map('intval', $ids)
			);

			return new DataResponse($options);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to load tag options'), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * The parts with their own tags on them. The caller has found their
	 * transaction for the user.
	 *
	 * @param TransactionSplit[] $splits
	 * @return TransactionSplit[]
	 */
	private function withPartTags(array $splits): array {
		return $this->splitTagService?->attachTags($splits) ?? $splits;
	}

	/**
	 * Name each listed part's own tags, for the rows of the transactions list.
	 *
	 * @param array<int, array<string, mixed>> $transactions
	 * @return array<int, array<string, mixed>>
	 */
	private function withListedPartTags(array $transactions): array {
		$partIds = [];
		foreach ($transactions as $transaction) {
			foreach ($transaction['splitCategories'] ?? [] as $part) {
				$partIds[] = (int)$part['id'];
			}
		}
		if ($partIds === [] || $this->splitTagService === null) {
			return $transactions;
		}
		$tags = $this->splitTagService->getTagsForSplits($partIds);
		foreach ($transactions as &$transaction) {
			foreach ($transaction['splitCategories'] ?? [] as $i => $part) {
				$transaction['splitCategories'][$i]['tags'] = $tags[(int)$part['id']] ?? [];
			}
		}
		unset($transaction);
		return $transactions;
	}

	/**
	 * Get splits for a transaction
	 *
	 * @NoAdminRequired
	 */
	public function getSplits(int $id): DataResponse {
		try {
			// Readable by anyone who can see the transaction, read-only too
			[, $owner] = $this->findWithOwner($id, false);
			$splits = $this->splitService->getSplits($id, $owner);
			return new DataResponse($this->withPartTags($splits));
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['id' => $id]);
		}
	}

	/**
	 * Split a transaction across multiple categories
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function split(int $id): DataResponse {
		try {
			$data = $this->request->getParams();

			if (!isset($data['splits']) || !is_array($data['splits'])) {
				return new DataResponse(['error' => $this->l->t('Invalid splits data')], Http::STATUS_BAD_REQUEST);
			}

			// Validate each split.
			//
			// A part may be NEGATIVE: a receipt's savings or coupon line is a
			// real allocation, and the items either side of it sum higher than
			// the amount actually paid. Rejecting negatives here refused every
			// supermarket receipt — the parts arrived correct and summing to
			// the total, and were turned away one at a time. What must hold is
			// the SUM, which splitTransaction() enforces; a single part's sign
			// is not the invariant. Zero is still refused: an empty row is not
			// an allocation.
			foreach ($data['splits'] as $i => $split) {
				if (!isset($split['amount']) || !is_numeric($split['amount'])) {
					return new DataResponse(['error' => $this->l->t('Split %1$s: amount is required', [$i])], Http::STATUS_BAD_REQUEST);
				}
				// At the column's scale: a part of a bitcoin can be tiny
				if (abs((float)$split['amount']) < 0.000000005) {
					return new DataResponse(['error' => $this->l->t('Split %1$s: amount cannot be zero', [$i])], Http::STATUS_BAD_REQUEST);
				}
			}

			[$transaction, $owner] = $this->findWithOwner($id, true);
			if ($owner !== $this->userId) {
				$kept = $this->categoriesOn($transaction, $owner);
				foreach ($data['splits'] as $split) {
					$this->granularShareService->requireCategoryVisibleToWriter(
						$owner, $this->userId, self::partCategoryOf(is_array($split) ? ($split['categoryId'] ?? null) : null), $kept
					);
				}
			}
			$splits = $this->splitService->splitTransaction($id, $owner, $data['splits'], $this->userId);
			return new DataResponse($this->withPartTags($splits), Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['id' => $id]);
		}
	}

	/**
	 * Remove splits from a transaction (unsplit)
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function unsplit(int $id, ?int $categoryId = null): DataResponse {
		try {
			[$transaction, $owner] = $this->findWithOwner($id, true);
			if ($owner !== $this->userId) {
				$this->granularShareService->requireCategoryVisibleToWriter(
					$owner, $this->userId, $categoryId, $this->categoriesOn($transaction, $owner)
				);
			}
			$transaction = $this->splitService->unsplitTransaction($id, $owner, $categoryId);
			return new DataResponse($transaction);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['id' => $id]);
		}
	}

	/**
	 * Update a specific split
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updateSplit(int $id, int $splitId): DataResponse {
		try {
			$data = $this->request->getParams();

			if (empty($data)) {
				return new DataResponse(['error' => $this->l->t('Invalid JSON data')], Http::STATUS_BAD_REQUEST);
			}

			[, $owner] = $this->findWithOwner($id, true);
			// The write check was for transaction $id, so the part has to be
			// one of its own: the service finds a part by its id alone, and
			// as the owner any of their transactions' parts would do
			$part = null;
			foreach ($this->splitService->getSplits($id, $owner) as $candidate) {
				if ((int)$candidate->getId() === $splitId) {
					$part = $candidate;
				}
			}
			if ($part === null) {
				throw new DoesNotExistException('Split ' . $splitId . ' is not a part of transaction ' . $id);
			}
			if (isset($data['categoryId'])) {
				$this->granularShareService->requireCategoryVisibleToWriter(
					$owner, $this->userId, self::partCategoryOf($data['categoryId']), [$part->getCategoryId()]
				);
			}
			$split = $this->splitService->updateSplit($splitId, $owner, $data, $this->userId);
			return new DataResponse($this->withPartTags([$split])[0]);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Split'), ['splitId' => $splitId]);
		}
	}

	/**
	 * Get tags for a transaction
	 *
	 * @NoAdminRequired
	 */
	public function getTags(int $id): DataResponse {
		try {
			// Try own first, fall back to shared via visible accounts
			try {
				$tags = $this->tagService->getTransactionTags($id, $this->userId);
			} catch (\Exception $e) {
				// Verify the transaction is in a visible account
				$this->service->findForAccounts($id, $this->getVisibleAccountIds());
				// Fetch tags without user ownership check
				$tags = $this->tagService->getTransactionTagsUnscoped($id);
			}
			return new DataResponse($tags);
		} catch (\Exception $e) {
			return $this->handleNotFoundError($e, $this->l->t('Transaction'), ['transactionId' => $id]);
		}
	}

	/**
	 * Set tags for a transaction (replaces existing tags)
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function setTags(int $id): DataResponse {
		try {
			$data = $this->request->getParams();
			if (!isset($data['tagIds']) || !is_array($data['tagIds'])) {
				return new DataResponse(['error' => 'tagIds array is required'], Http::STATUS_BAD_REQUEST);
			}
			// As the row's owner, after the write check; the rules are the
			// API's too (TransactionTagService::resolveTagsAs())
			[$transaction, $owner] = $this->findWithOwner($id, true);
			$final = $this->tagService->resolveTagsAs($this->userId, $owner, $id, $transaction->getCategoryId(), array_map('intval', $data['tagIds']));
			$this->tagService->replaceTransactionTags($id, $final);

			return new DataResponse(['status' => 'success', 'transactionTags' => $this->tagService->getTransactionTags($id, $owner)]);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to set transaction tags'), Http::STATUS_BAD_REQUEST, ['transactionId' => $id]);
		}
	}

	/**
	 * Clear all tags from a transaction
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function clearTags(int $id): DataResponse {
		try {
			[$transaction, $owner] = $this->findWithOwner($id, true);
			$this->tagService->replaceTransactionTags($id, $this->tagService->resolveTagsAs($this->userId, $owner, $id, $transaction->getCategoryId(), []));
			return new DataResponse(['status' => 'success']);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to clear transaction tags'), Http::STATUS_BAD_REQUEST, ['transactionId' => $id]);
		}
	}

	/**
	 * Find suspected duplicate transactions
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function duplicates(): DataResponse {
		try {
			$groups = $this->service->findDuplicates($this->getEffectiveUserId());
			return new DataResponse([
				'groups' => $groups,
				'totalGroups' => count($groups),
			]);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to find duplicates'));
		}
	}

}
