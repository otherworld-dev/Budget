<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Exception\DuplicateSplitException;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\SharedExpenseService;
use OCA\Budget\Service\ShareService;
use OCA\Budget\Traits\SharedAccessTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\Collaboration\Collaborators\ISearch;
use OCP\IL10N;
use OCP\IRequest;
use OCP\IUserManager;
use OCP\Share\IShare;
use Psr\Log\LoggerInterface;

class SharedExpenseController extends Controller {
	use SharedAccessTrait;

	private SharedExpenseService $service;
	private IUserManager $userManager;
	private IL10N $l;
	private string $userId;
	private LoggerInterface $logger;

	public function __construct(
		IRequest $request,
		SharedExpenseService $service,
		GranularShareService $granularShareService,
		IUserManager $userManager,
		IL10N $l,
		string $userId,
		LoggerInterface $logger,
		private ISearch $collaboratorSearch,
		private ShareService $shareService,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->service = $service;
		$this->userManager = $userManager;
		$this->l = $l;
		$this->userId = $userId;
		$this->logger = $logger;
		$this->setGranularShareService($granularShareService);
	}

	/**
	 * Every id here is looked up as the user's own, so another user's id, or
	 * one that is gone, is simply not found: it was answered with a 500 and
	 * an error in nextcloud.log.
	 */
	private function notFound(string $message): DataResponse {
		return new DataResponse(['error' => $message], Http::STATUS_NOT_FOUND);
	}

	// ==================== Contact Endpoints ====================

	/**
	 * Get all contacts.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function contacts(): DataResponse {
		try {
			$contacts = $this->service->getContacts($this->getEffectiveUserId());
			return new DataResponse(array_map(fn ($c) => $c->jsonSerialize(), $contacts));
		} catch (\Exception $e) {
			$this->logger->error('Failed to get contacts', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get contacts')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Create a new contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function createContact(string $name, ?string $email = null): DataResponse {
		try {
			$params = $this->request->getParams();
			$nextcloudUserId = $params['nextcloudUserId'] ?? null;

			// If linking to a Nextcloud user, validate they exist and auto-fill
			// name. Only someone the user picker would offer: the admin's
			// sharing settings apply, and a guessed user id that the picker
			// keeps hidden gets the same answer as one that doesn't exist, so
			// it can't be used to look up who is on the server and their name.
			if ($nextcloudUserId) {
				$ncUser = is_string($nextcloudUserId) ? $this->userManager->get($nextcloudUserId) : null;
				if ($ncUser === null
					|| !$this->shareService->mayShareWith($this->getEffectiveUserId(), $ncUser)
					|| !$this->isOfferedByUserSearch($nextcloudUserId)) {
					return new DataResponse(
						['error' => $this->l->t('Nextcloud user not found')],
						Http::STATUS_BAD_REQUEST
					);
				}
				// Use display name if no name provided
				if (empty($name) || $name === $nextcloudUserId) {
					$name = $ncUser->getDisplayName() ?: $nextcloudUserId;
				}
			}

			$contact = $this->service->createContact($this->getEffectiveUserId(), $name, $email, $nextcloudUserId);
			return new DataResponse($contact->jsonSerialize(), Http::STATUS_CREATED);
		} catch (\Exception $e) {
			$this->logger->error('Failed to create contact', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to create contact')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Search Nextcloud users by display name or username.
	 *
	 * Goes through Nextcloud's own sharee search (the one the Files share
	 * dialog uses), so the admin's sharing settings apply here too: user
	 * enumeration off, enumeration limited to the caller's groups or phone
	 * book, and "only share with group members". A direct user-manager search
	 * ignored all of them — `query=*` listed up to 50 accounts on any server.
	 * With enumeration off only an exact match on the user id, display name
	 * or email comes back, exactly as in the share dialog.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function searchUsers(string $query = ''): DataResponse {
		// '*' lists whoever the admin's settings allow; otherwise 2+ chars
		$searchQuery = ($query === '*') ? '' : $query;
		if ($query !== '*' && mb_strlen($query) < 2) {
			return new DataResponse([]);
		}

		try {
			[$found] = $this->collaboratorSearch->search($searchQuery, [IShare::TYPE_USER], false, 50, 0);
		} catch (\Exception $e) {
			$this->logger->error('User search failed', ['exception' => $e]);
			return new DataResponse([]);
		}

		$currentUserId = $this->getEffectiveUserId();
		$results = [];
		$seen = [];
		foreach (array_merge($found['exact']['users'] ?? [], $found['users'] ?? []) as $entry) {
			$uid = $entry['value']['shareWith'] ?? null;
			if (!is_string($uid) || $uid === '' || $uid === $currentUserId || isset($seen[$uid])) {
				continue;
			}
			$seen[$uid] = true;
			$results[] = [
				'uid' => $uid,
				'displayName' => (string)($entry['label'] ?? $uid),
			];
		}

		return new DataResponse($results);
	}

	/**
	 * Whether the sharee search behind searchUsers() returns this user id
	 * for a search on it, so linking a contact sees no more of the server's
	 * users than the picker does.
	 */
	private function isOfferedByUserSearch(string $uid): bool {
		try {
			[$found] = $this->collaboratorSearch->search($uid, [IShare::TYPE_USER], false, 50, 0);
		} catch (\Exception $e) {
			$this->logger->error('User search failed', ['exception' => $e]);
			return false;
		}
		foreach (array_merge($found['exact']['users'] ?? [], $found['users'] ?? []) as $entry) {
			if (($entry['value']['shareWith'] ?? null) === $uid) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Update a contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updateContact(int $id, string $name, ?string $email = null): DataResponse {
		try {
			$contact = $this->service->updateContact($id, $this->getEffectiveUserId(), $name, $email);
			return new DataResponse($contact->jsonSerialize());
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to update contact', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to update contact')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Delete a contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function destroyContact(int $id): DataResponse {
		try {
			$this->service->deleteContact($id, $this->getEffectiveUserId());
			return new DataResponse(['status' => 'deleted']);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to delete contact', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to delete contact')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Get detailed information for a contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function contactDetails(int $id): DataResponse {
		try {
			$details = $this->service->getContactDetails($id, $this->getEffectiveUserId(), $this->getVisibleAccountIds());
			return new DataResponse($details);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to get contact details', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get contact details')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	// ==================== Balance Endpoints ====================

	/**
	 * Get balance summary for all contacts.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function balances(): DataResponse {
		try {
			$summary = $this->service->getBalanceSummary($this->getEffectiveUserId());
			return new DataResponse($summary);
		} catch (\Exception $e) {
			$this->logger->error('Failed to get balances', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get balances')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Get expenses that other users have shared with the current user.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function sharedWithMe(): DataResponse {
		try {
			$shares = $this->service->getExpensesSharedWithMe($this->getEffectiveUserId());
			return new DataResponse($shares);
		} catch (\Exception $e) {
			$this->logger->error('Failed to get expenses shared with me', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get shared expenses')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Get transaction IDs that have been shared with contacts.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function sharedTransactionIds(): DataResponse {
		try {
			$statuses = $this->service->getSharedTransactionStatuses($this->getEffectiveUserId());
			return new DataResponse($statuses);
		} catch (\Exception $e) {
			$this->logger->error('Failed to get shared transaction statuses', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get shared transactions')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	// ==================== Expense Share Endpoints ====================

	/**
	 * Share an expense with a contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function shareExpense(
		int $transactionId,
		int $contactId,
		float $amount,
		?string $notes = null,
	): DataResponse {
		try {
			$share = $this->service->shareExpense(
				$this->getEffectiveUserId(),
				$transactionId,
				$contactId,
				$amount,
				$notes,
				$this->getVisibleAccountIds()
			);
			return new DataResponse($share->jsonSerialize(), Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(
				['error' => $this->l->t('This transaction is already shared with this contact')],
				Http::STATUS_BAD_REQUEST
			);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Transaction or contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to share expense', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to share expense')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Split a transaction 50/50 with a contact.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function splitFiftyFifty(int $transactionId, int $contactId, ?string $notes = null): DataResponse {
		try {
			$share = $this->service->splitFiftyFifty($this->getEffectiveUserId(), $transactionId, $contactId, $notes, $this->getVisibleAccountIds());
			return new DataResponse($share->jsonSerialize(), Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(
				['error' => $this->l->t('This transaction is already shared with this contact')],
				Http::STATUS_BAD_REQUEST
			);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Transaction or contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to split 50/50', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to split expense')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Set everyone a transaction is split with in one go (#391). $splits is
	 * the complete list of open splits, [{contactId, amount}], and
	 * $payerContactId the contact who paid, if it wasn't the user (#477);
	 * see SharedExpenseService::setTransactionShares().
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function setTransactionShares(
		int $transactionId,
		array $splits = [],
		?string $notes = null,
		?int $payerContactId = null,
		bool $allowDuplicate = false,
	): DataResponse {
		return $this->saveSplit(fn () => array_map(
			fn ($s) => $s->jsonSerialize(),
			$this->service->setTransactionShares(
				$this->getEffectiveUserId(),
				$transactionId,
				$splits,
				$notes,
				$this->getVisibleAccountIds(),
				$payerContactId,
				$allowDuplicate
			)
		), $this->l->t('Transaction or contact not found'));
	}

	/**
	 * Run a save of a whole split and turn every way it can be refused into
	 * an answer the dialog can show. A likely duplicate is a 409 with
	 * duplicate set, which the dialog asks about and may send again.
	 *
	 * @param callable(): array $save
	 */
	private function saveSplit(callable $save, string $notFound, int $status = Http::STATUS_OK): DataResponse {
		try {
			return new DataResponse($save(), $status);
		} catch (\InvalidArgumentException $e) {
			$message = match ($e->getCode()) {
				SharedExpenseService::SPLIT_ERR_DUPLICATE => $this->l->t('Each person can only be in a split once'),
				SharedExpenseService::SPLIT_ERR_SETTLED => $this->l->t('A split that has been settled cannot be changed'),
				SharedExpenseService::SPLIT_ERR_AMOUNT => $this->l->t('Every split needs an amount'),
				SharedExpenseService::SPLIT_ERR_OVER_TOTAL => $this->l->t('The splits add up to more than the transaction'),
				SharedExpenseService::SPLIT_ERR_PAYER_ONLY => $this->l->t('Someone other than the person who paid has to take part'),
				SharedExpenseService::SPLIT_ERR_PAYER_INCOME => $this->l->t('Money coming in cannot be marked as paid by someone else'),
				SharedExpenseService::SPLIT_ERR_NO_PAYER => $this->l->t('Choose who paid'),
				SharedExpenseService::SPLIT_ERR_DESCRIPTION => $this->l->t('Description is required'),
				SharedExpenseService::SPLIT_ERR_DATE => $this->l->t('Date is required'),
				SharedExpenseService::SPLIT_ERR_CURRENCY => $this->l->t('Choose a currency'),
				SharedExpenseService::SPLIT_ERR_TOTAL => $this->l->t('Enter an amount above zero'),
				default => $this->l->t('Failed to save the split'),
			};
			return new DataResponse(['error' => $message], Http::STATUS_BAD_REQUEST);
		} catch (DuplicateSplitException $e) {
			return new DataResponse([
				'error' => $this->l->t('This expense is already recorded'),
				'duplicate' => ['name' => $e->contactName, 'description' => $e->description, 'date' => $e->date],
			], Http::STATUS_CONFLICT);
		} catch (DoesNotExistException $e) {
			return $this->notFound($notFound);
		} catch (\Exception $e) {
			$this->logger->error('Failed to save a split', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to save the split')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	// ==================== Expenses paid by a contact, without a transaction (#477) ====================

	/** @param array{expense: \OCA\Budget\Db\SharedExpense, shares: \OCA\Budget\Db\ExpenseShare[]} $paid */
	private static function paidExpenseJson(array $paid): array {
		return [
			'expense' => $paid['expense']->jsonSerialize(),
			'shares' => array_map(fn ($s) => $s->jsonSerialize(), $paid['shares']),
		];
	}

	/**
	 * An expense a contact paid, with its splits.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function paidExpense(int $id): DataResponse {
		try {
			return new DataResponse(self::paidExpenseJson($this->service->getPaidExpense($id, $this->getEffectiveUserId())));
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to get a shared expense', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to load the expense')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Add an expense a contact paid.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function createPaidExpense(
		string $description = '',
		string $date = '',
		string $amount = '',
		string $currency = '',
		array $splits = [],
		?int $payerContactId = null,
		?string $notes = null,
		bool $allowDuplicate = false,
	): DataResponse {
		return $this->saveSplit(fn () => self::paidExpenseJson($this->service->savePaidExpense(
			$this->getEffectiveUserId(),
			null,
			$description,
			$date,
			$amount,
			$currency,
			$splits,
			$payerContactId,
			$notes,
			$allowDuplicate
		)), $this->l->t('Contact not found'), Http::STATUS_CREATED);
	}

	/**
	 * Change an expense a contact paid.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updatePaidExpense(
		int $id,
		string $description = '',
		string $date = '',
		string $amount = '',
		string $currency = '',
		array $splits = [],
		?int $payerContactId = null,
		?string $notes = null,
		bool $allowDuplicate = false,
	): DataResponse {
		return $this->saveSplit(fn () => self::paidExpenseJson($this->service->savePaidExpense(
			$this->getEffectiveUserId(),
			$id,
			$description,
			$date,
			$amount,
			$currency,
			$splits,
			$payerContactId,
			$notes,
			$allowDuplicate
		)), $this->l->t('Shared expense not found'));
	}

	/**
	 * Delete an expense a contact paid, with its splits.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function destroyPaidExpense(int $id): DataResponse {
		try {
			$this->service->deletePaidExpense($id, $this->getEffectiveUserId());
			return new DataResponse(['status' => 'deleted']);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to delete a shared expense', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to delete the expense')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Get shares for a transaction.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function transactionShares(int $transactionId): DataResponse {
		try {
			$shares = $this->service->getSharesByTransaction($transactionId, $this->getEffectiveUserId());
			return new DataResponse(array_map(fn ($s) => $s->jsonSerialize(), $shares));
		} catch (\Exception $e) {
			$this->logger->error('Failed to get transaction shares', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get shares')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Update an expense share.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updateShare(int $id, float $amount, ?string $notes = null): DataResponse {
		try {
			$share = $this->service->updateExpenseShare($id, $this->getEffectiveUserId(), $amount, $notes);
			return new DataResponse($share->jsonSerialize());
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to update share', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to update share')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Mark a share as settled.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function markSettled(int $id): DataResponse {
		try {
			$share = $this->service->markShareSettled($id, $this->getEffectiveUserId());
			return new DataResponse($share->jsonSerialize());
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to mark share settled', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to mark settled')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Delete an expense share.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function destroyShare(int $id): DataResponse {
		try {
			$this->service->deleteExpenseShare($id, $this->getEffectiveUserId());
			return new DataResponse(['status' => 'deleted']);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to delete share', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to delete share')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	// ==================== Settlement Endpoints ====================

	/**
	 * Settle selected expense shares.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function settleSelected(array $shareIds, string $date, ?string $notes = null): DataResponse {
		try {
			if (empty($shareIds)) {
				return new DataResponse(
					['error' => $this->l->t('Please select at least one expense to settle')],
					Http::STATUS_BAD_REQUEST
				);
			}
			$settlements = $this->service->settleSelectedShares($this->getEffectiveUserId(), $shareIds, $date, $notes);
			return new DataResponse(
				array_map(fn ($s) => $s->jsonSerialize(), $settlements),
				Http::STATUS_CREATED
			);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Shared expense not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to settle selected shares', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to settle expenses')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Record a settlement.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function recordSettlement(
		int $contactId,
		float $amount,
		string $date,
		?string $notes = null,
		?string $currency = null,
	): DataResponse {
		try {
			$settlement = $this->service->recordSettlement(
				$this->getEffectiveUserId(),
				$contactId,
				$amount,
				$date,
				$notes,
				$currency
			);
			return new DataResponse($settlement->jsonSerialize(), Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['error' => $this->l->t('Choose a currency')], Http::STATUS_BAD_REQUEST);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to record settlement', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to record settlement')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Settle all with a contact (mark all unsettled shares as settled).
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function settleWithContact(int $contactId, string $date, ?string $notes = null): DataResponse {
		try {
			$settlements = $this->service->settleWithContact($this->getEffectiveUserId(), $contactId, $date, $notes);
			return new DataResponse(
				array_map(fn ($s) => $s->jsonSerialize(), $settlements),
				Http::STATUS_CREATED
			);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Contact not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to settle with contact', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to settle')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Get all settlements.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function settlements(): DataResponse {
		try {
			$settlements = $this->service->getSettlements($this->getEffectiveUserId());
			return new DataResponse(array_map(fn ($s) => $s->jsonSerialize(), $settlements));
		} catch (\Exception $e) {
			$this->logger->error('Failed to get settlements', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to get settlements')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}

	/**
	 * Undo a settlement: delete it and open the splits it settled again.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function destroySettlement(int $id): DataResponse {
		try {
			$reopened = $this->service->deleteSettlement($id, $this->getEffectiveUserId());
			return new DataResponse(['status' => 'deleted', 'reopened' => $reopened]);
		} catch (DoesNotExistException $e) {
			return $this->notFound($this->l->t('Settlement not found'));
		} catch (\Exception $e) {
			$this->logger->error('Failed to delete settlement', [
				'exception' => $e,
				'userId' => $this->getEffectiveUserId(),
			]);
			return new DataResponse(
				['error' => $this->l->t('Failed to delete settlement')],
				Http::STATUS_INTERNAL_SERVER_ERROR
			);
		}
	}
}
