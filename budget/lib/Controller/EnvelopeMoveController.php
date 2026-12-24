<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Service\EnvelopeMoveService;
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
 * Money moved between envelope budgets (#495): the web UI's own API. Not part
 * of the public v1 API.
 */
class EnvelopeMoveController extends Controller {
	use ApiErrorHandlerTrait;

	public function __construct(
		IRequest $request,
		private EnvelopeMoveService $service,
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
			if (!self::isMonth($month)) {
				return $this->invalidMonth();
			}
			return new DataResponse($this->service->overview($this->userId, $month));
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to load envelope transfers'));
		}
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function create(int $fromCategoryId = 0, int $toCategoryId = 0, float $amount = 0.0, string $month = '', ?string $note = null): DataResponse {
		try {
			if (!self::isMonth($month)) {
				return $this->invalidMonth();
			}
			$move = $this->service->create($this->userId, $fromCategoryId, $toCategoryId, $amount, $month, $note);
			return new DataResponse(['id' => $move->getId()], Http::STATUS_CREATED);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to move the money'));
		}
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
			return new DataResponse(['error' => $this->l->t('Envelope transfer not found')], Http::STATUS_NOT_FOUND);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to delete the envelope transfer'));
		}
	}

	private static function isMonth(string $month): bool {
		return preg_match('/^\d{4}-(0[1-9]|1[0-2])$/D', $month) === 1;
	}

	private function invalidMonth(): DataResponse {
		return new DataResponse(['error' => $this->l->t('Invalid month format. Use YYYY-MM')], Http::STATUS_BAD_REQUEST);
	}
}
