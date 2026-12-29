<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Db\BankAccountMapping;
use OCA\Budget\Exception\BankSyncException;
use OCA\Budget\Service\AdminSettingService;
use OCA\Budget\Service\BankSync\BankSyncService;
use OCA\Budget\Service\BankSync\EnableBanking\EnableBankingAuthException;
use OCA\Budget\Service\BankSync\InstitutionListingProviderInterface;
use OCA\Budget\Service\BankSync\ProviderFactory;
use OCA\Budget\Traits\ApiErrorHandlerTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;
use OCP\IURLGenerator;
use Psr\Log\LoggerInterface;

/**
 * Errors here are logged through handleErrorWithoutTrace(): the providers
 * take the decrypted bank credentials as arguments, and an exception's trace
 * would carry them into nextcloud.log on PHP 8.1. Throwable is caught, not
 * just Exception, so a TypeError inside a provider doesn't escape to
 * Nextcloud's own handler, which logs the full trace.
 */
class BankSyncController extends Controller {
	use ApiErrorHandlerTrait;

	public function __construct(
		IRequest $request,
		private BankSyncService $syncService,
		private AdminSettingService $adminSettings,
		private ProviderFactory $providerFactory,
		private IL10N $l,
		private IURLGenerator $urlGenerator,
		private string $userId,
		LoggerInterface $logger,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->setLogger($logger);
	}

	private function requireBankSync(): ?DataResponse {
		if (!$this->adminSettings->isBankSyncEnabled()) {
			return new DataResponse(
				['error' => $this->l->t('Bank sync is disabled by the administrator')],
				Http::STATUS_FORBIDDEN
			);
		}
		return null;
	}

	/**
	 * Check if bank sync is enabled and if user has connections.
	 * @NoAdminRequired
	 */
	public function status(): DataResponse {
		$enabled = $this->adminSettings->isBankSyncEnabled();
		$connections = $enabled ? $this->syncService->getConnections($this->userId) : [];
		return new DataResponse([
			'enabled' => $enabled,
			'hasConnections' => count($connections) > 0,
			'connectionCount' => count($connections),
		]);
	}

	/**
	 * List available providers.
	 * @NoAdminRequired
	 */
	public function providers(): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}
		return new DataResponse($this->providerFactory->getAvailableProviders());
	}

	/**
	 * List institutions for a provider (bank list).
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function institutions(string $provider): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$p = $this->providerFactory->getProvider($provider);
			if (!($p instanceof InstitutionListingProviderInterface)) {
				return new DataResponse(['error' => $this->l->t('This provider does not support institution listing')], Http::STATUS_BAD_REQUEST);
			}

			$params = $this->request->getParams();
			$country = strtoupper(trim($params['country'] ?? 'GB'));
			if (!preg_match('/^[A-Z]{2}$/', $country)) {
				return new DataResponse(['error' => $this->l->t('Invalid country code')], Http::STATUS_BAD_REQUEST);
			}

			$listParams = ['country' => $country];
			if ($provider === 'gocardless') {
				$secretId = $params['secretId'] ?? null;
				$secretKey = $params['secretKey'] ?? null;
				if (!$secretId || !$secretKey) {
					return new DataResponse(['error' => $this->l->t('API credentials required')], Http::STATUS_BAD_REQUEST);
				}
				$listParams['secretId'] = $secretId;
				$listParams['secretKey'] = $secretKey;
			}
			// Enable Banking reads its keys from the key store; nothing secret is accepted from the client.

			return new DataResponse($p->listInstitutions($this->userId, $listParams));
		} catch (\Throwable $e) {
			if ($r = $this->enableBankingAuthResponse($e)) {
				return $r;
			}
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to fetch institutions'), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * List user's bank connections.
	 * @NoAdminRequired
	 */
	public function connections(): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}
		return new DataResponse($this->syncService->getConnections($this->userId));
	}

	/**
	 * Create a new bank connection.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function connect(): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$params = $this->request->getParams();
			$provider = $params['provider'] ?? null;
			$name = $params['name'] ?? null;

			if (!$provider || !$name) {
				return new DataResponse(['error' => $this->l->t('Provider and name are required')], Http::STATUS_BAD_REQUEST);
			}

			$name = trim($name);
			if (strlen($name) === 0 || strlen($name) > 255) {
				return new DataResponse(['error' => $this->l->t('Connection name must be between 1 and 255 characters')], Http::STATUS_BAD_REQUEST);
			}

			$validProviders = ['simplefin', 'gocardless', 'enablebanking'];
			if (!in_array($provider, $validProviders, true)) {
				return new DataResponse(['error' => $this->l->t('Invalid provider')], Http::STATUS_BAD_REQUEST);
			}

			// Extract provider-specific params
			$providerParams = [];
			if ($provider === 'simplefin') {
				$providerParams['setupToken'] = $params['setupToken'] ?? null;
			} elseif ($provider === 'gocardless') {
				$providerParams['secretId'] = $params['secretId'] ?? null;
				$providerParams['secretKey'] = $params['secretKey'] ?? null;
				$providerParams['institutionId'] = $params['institutionId'] ?? null;
				$providerParams['redirectUrl'] = $params['redirectUrl'] ?? null;
			} else {
				$providerParams['userId'] = $this->userId;
				$providerParams['institutionId'] = $params['institutionId'] ?? null;
				$providerParams['country'] = $params['country'] ?? null;
				$providerParams['maximumConsentValidity'] = $params['maximumConsentValidity'] ?? null;
				// Never from the client: the bank must return to our own callback route.
				$providerParams['redirectUrl'] = $this->callbackUrl();
			}

			if ($provider !== 'enablebanking' && !empty($providerParams['redirectUrl'])) {
				$baseUrl = $this->request->getServerProtocol() . '://' . $this->request->getServerHost();
				if (!str_starts_with($providerParams['redirectUrl'], $baseUrl)) {
					$providerParams['redirectUrl'] = '';
				}
			}

			$result = $this->syncService->connect($this->userId, $provider, $providerParams, $name);
			return new DataResponse($result);
		} catch (\Throwable $e) {
			if ($r = $this->enableBankingAuthResponse($e)) {
				return $r;
			}
			return $this->handleErrorWithoutTrace($e, $this->reasonFor($e, $this->l->t('Failed to connect bank')), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * Disconnect a bank connection.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function disconnect(int $id): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$this->syncService->disconnect($this->userId, $id);
			return new DataResponse(['status' => 'ok']);
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to disconnect bank'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * Update connection settings.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updateConnection(int $id): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$params = $this->request->getParams();
			$connection = $this->syncService->getConnection($this->userId, $id);

			if (isset($params['applyRules'])) {
				$connection->setApplyRules((bool)$params['applyRules']);
			}

			if (isset($params['includePending'])) {
				$connection->setIncludePending((bool)$params['includePending']);
			}

			$connection->setUpdatedAt(date('Y-m-d H:i:s'));
			$this->syncService->updateConnectionEntity($connection);

			return new DataResponse($connection);
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to update connection'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * Manually trigger a sync for a connection.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function sync(int $id, bool $force = false): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$result = $this->syncService->sync($this->userId, $id, $force);
			return new DataResponse($result);
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->reasonFor($e, $this->l->t('Failed to sync bank data')), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * Get account mappings for a connection.
	 * @NoAdminRequired
	 */
	public function mappings(int $id): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			// Verify connection ownership
			$connections = $this->syncService->getConnections($this->userId);
			$found = false;
			$mappings = [];
			foreach ($connections as $conn) {
				if ($conn['connection']->getId() === $id) {
					$found = true;
					$mappings = $conn['mappings'];
					break;
				}
			}

			if (!$found) {
				return new DataResponse(['error' => $this->l->t('Connection not found')], Http::STATUS_NOT_FOUND);
			}

			// The difference to the bank's balance, for the Reconcile action
			return new DataResponse(array_map(
				fn ($m) => $m->jsonSerialize() + ['balanceDifference' => $this->balanceDifferenceOrNull($m, $id)],
				$mappings
			));
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to fetch mappings'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * One mapping whose difference can't be computed must not hide the
	 * others: it shows none. Fixed text only, the message could carry amounts.
	 */
	private function balanceDifferenceOrNull(BankAccountMapping $mapping, int $connectionId): ?string {
		try {
			return $this->syncService->getBalanceDifference($mapping, $this->userId);
		} catch (\Exception $e) {
			$this->logger?->warning('Bank sync: could not compute a balance difference', [
				'app' => 'budget',
				'connectionId' => $connectionId,
				'mappingId' => $mapping->getId(),
			]);
			return null;
		}
	}

	/**
	 * Match the Budget account's balance to the bank's by moving its opening balance.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function reconcileMapping(int $id, int $mappingId): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			return new DataResponse($this->syncService->reconcileMapping($this->userId, $id, $mappingId));
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to reconcile the balance'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * Update an account mapping.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function updateMapping(int $id, int $mappingId): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$params = $this->request->getParams();
			$hasBudgetAccountId = array_key_exists('budgetAccountId', $params);
			$budgetAccountId = $hasBudgetAccountId ? ($params['budgetAccountId'] !== null ? (int)$params['budgetAccountId'] : null) : null;
			$clearBudgetAccount = $hasBudgetAccountId && $params['budgetAccountId'] === null;
			$enabled = isset($params['enabled']) ? (bool)$params['enabled'] : null;

			$mapping = $this->syncService->updateMapping($this->userId, $id, $mappingId, $budgetAccountId, $clearBudgetAccount, $enabled);
			return new DataResponse($mapping);
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to update mapping'), Http::STATUS_BAD_REQUEST);
		}
	}

	/**
	 * Refresh account list from provider.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 10, period: 60)]
	public function refreshAccounts(int $id): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$mappings = $this->syncService->refreshAccounts($this->userId, $id);
			return new DataResponse($mappings);
		} catch (\Throwable $e) {
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to refresh accounts'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/**
	 * Re-authorize an expired connection.
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 5, period: 60)]
	public function reauthorize(int $id): DataResponse {
		if ($r = $this->requireBankSync()) {
			return $r;
		}

		try {
			$params = $this->request->getParams();
			$institutionId = $params['institutionId'] ?? null;

			if (!$institutionId) {
				return new DataResponse(['error' => $this->l->t('Institution ID is required')], Http::STATUS_BAD_REQUEST);
			}

			$connection = $this->syncService->getConnection($this->userId, $id);
			if ($connection->getProvider() === 'enablebanking') {
				$providerParams = [
					'institutionId' => $institutionId,
					'country' => $params['country'] ?? null,
					'redirectUrl' => $this->callbackUrl(),
					'maximumConsentValidity' => $params['maximumConsentValidity'] ?? null,
				];
			} else {
				$redirectUrl = $params['redirectUrl'] ?? null;
				if ($redirectUrl) {
					$baseUrl = $this->request->getServerProtocol() . '://' . $this->request->getServerHost();
					if (!str_starts_with($redirectUrl, $baseUrl)) {
						$redirectUrl = '';
					}
				}
				$providerParams = [
					'institutionId' => $institutionId,
					'redirectUrl' => $redirectUrl ?? '',
				];
			}

			$result = $this->syncService->reauthorize($this->userId, $id, $providerParams);
			return new DataResponse($result);
		} catch (\Throwable $e) {
			if ($r = $this->enableBankingAuthResponse($e)) {
				return $r;
			}
			return $this->handleErrorWithoutTrace($e, $this->l->t('Failed to re-authorize'), Http::STATUS_BAD_REQUEST, ['connectionId' => $id]);
		}
	}

	/** What to tell the user: the bank's reason where there is one to show */
	private function reasonFor(\Throwable $e, string $generic): string {
		return $e instanceof BankSyncException ? $e->getMessage() : $generic;
	}

	/**
	 * Enable Banking refused the request with 401/403: the application is not
	 * active yet, or it rejected the application ID or private key (a wrong
	 * or deleted application, a key from another application). Either way
	 * the user has to fix something on their side, so say what. Nothing from
	 * the API's answer is passed on.
	 */
	private function enableBankingAuthResponse(\Throwable $e): ?DataResponse {
		if (!($e instanceof EnableBankingAuthException)) {
			return null;
		}
		$message = $e->getReason() === EnableBankingAuthException::REASON_APPLICATION_INACTIVE
			? $this->l->t('Your Enable Banking application is not active yet. Link at least one of your accounts in the Enable Banking control panel, then try again.')
			: $this->l->t('Enable Banking rejected the application ID or private key. Check that both belong to the same application in the Enable Banking control panel, then enter them again with Replace keys.');
		return new DataResponse(['error' => $message], Http::STATUS_BAD_REQUEST);
	}

	/** Where a CallbackAuthorizationProviderInterface provider's bank sends the browser back to */
	private function callbackUrl(): string {
		return $this->urlGenerator->linkToRouteAbsolute('budget.bankSyncCallback.callback');
	}
}
