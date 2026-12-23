<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCA\Budget\Service\BulkTransferService;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Traits\ApiErrorHandlerTrait;
use OCA\Budget\Traits\SharedAccessTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * "Link as transfer" for the selected transactions (#510).
 */
class BulkTransferController extends Controller {
	use ApiErrorHandlerTrait;
	use SharedAccessTrait;

	private string $userId;

	public function __construct(
		IRequest $request,
		private BulkTransferService $service,
		GranularShareService $granularShareService,
		private IL10N $l,
		?string $userId,
		LoggerInterface $logger,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->userId = $userId ?? '';
		$this->setLogger($logger);
		$this->setGranularShareService($granularShareService);
	}

	/**
	 * @param int[] $ids at most BulkTransferService::MAX_ROWS; the page sends a bigger selection in parts
	 */
	#[NoAdminRequired]
	#[UserRateLimit(limit: 120, period: 60)]
	public function create(array $ids, int $targetAccountId, bool $createMissing = true, int $dateWindow = 3): DataResponse {
		if ($ids === []) {
			return new DataResponse(['error' => $this->l->t('No transaction IDs provided')], Http::STATUS_BAD_REQUEST);
		}
		if (count($ids) > BulkTransferService::MAX_ROWS) {
			return new DataResponse(['error' => $this->l->t('Too many transactions in one request')], Http::STATUS_BAD_REQUEST);
		}
		try {
			// Both sides are written, so both accounts must be writable
			$this->requireWriteAccess('account', $targetAccountId);
			return new DataResponse($this->service->transferTo(
				$this->userId,
				$ids,
				$targetAccountId,
				$createMissing,
				$dateWindow,
				$this->getWritableAccountIds()
			));
		} catch (ReadOnlyShareException $e) {
			return $this->handleError($e);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to link the transactions'));
		}
	}
}
