<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Service\CombinedBudgetService;
use OCA\Budget\Traits\ApiErrorHandlerTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Combined budgets (#503): the web UI's own API. Not part of the public v1
 * API. Every call is over the signed-in user's own combined budgets.
 */
class CombinedBudgetController extends Controller {
	use ApiErrorHandlerTrait;

	public function __construct(
		IRequest $request,
		private CombinedBudgetService $service,
		private IL10N $l,
		private string $userId,
		LoggerInterface $logger,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->setLogger($logger);
	}

	/**
	 * @NoAdminRequired
	 */
	public function index(string $month = ''): DataResponse {
		try {
			if (preg_match('/^\d{4}-(0[1-9]|1[0-2])$/D', $month) !== 1) {
				return new DataResponse(['error' => $this->l->t('Invalid month format. Use YYYY-MM')], Http::STATUS_BAD_REQUEST);
			}
			return new DataResponse($this->service->forMonth($this->userId, $month));
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to load combined budgets'));
		}
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function create(string $name = '', float $amount = 0.0, string $period = 'monthly', array $categoryIds = [], ?array $accountIds = null): DataResponse {
		return $this->save(fn () => $this->service->create($this->userId, $name, $amount, $period, $categoryIds, $accountIds), Http::STATUS_CREATED);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function update(int $id, string $name = '', float $amount = 0.0, string $period = 'monthly', array $categoryIds = [], ?array $accountIds = null): DataResponse {
		return $this->save(fn () => $this->service->update($this->userId, $id, $name, $amount, $period, $categoryIds, $accountIds), Http::STATUS_OK);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function destroy(int $id): DataResponse {
		try {
			$this->service->delete($this->userId, $id);
			return new DataResponse(['status' => 'success']);
		} catch (DoesNotExistException $e) {
			return new DataResponse(['error' => $this->l->t('Combined budget not found')], Http::STATUS_NOT_FOUND);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to delete the combined budget'));
		}
	}

	private function save(callable $write, int $status): DataResponse {
		try {
			return new DataResponse(['id' => $write()->getId()], $status);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
		} catch (DoesNotExistException $e) {
			return new DataResponse(['error' => $this->l->t('Combined budget not found')], Http::STATUS_NOT_FOUND);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to save the combined budget'));
		}
	}
}
