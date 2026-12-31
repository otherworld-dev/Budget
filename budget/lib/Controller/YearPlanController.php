<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Service\YearPlanService;
use OCA\Budget\Traits\ApiErrorHandlerTrait;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * The Budget page's year plan (#507): the web UI's own API, not part of the
 * public v1 API.
 */
class YearPlanController extends Controller {
	use ApiErrorHandlerTrait;

	public function __construct(
		IRequest $request,
		private YearPlanService $service,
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
	public function show(int $year): DataResponse {
		if ($year < 1970 || $year > 2200) {
			return new DataResponse(['error' => $this->l->t('Invalid year')], Http::STATUS_BAD_REQUEST);
		}
		try {
			return new DataResponse($this->service->forYear($this->userId, $year));
		} catch (\Exception $e) {
			return $this->handleError($e, $this->l->t('Failed to load the year plan'));
		}
	}
}
