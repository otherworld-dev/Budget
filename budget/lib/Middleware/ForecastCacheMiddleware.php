<?php

declare(strict_types=1);

namespace OCA\Budget\Middleware;

use OCA\Budget\Service\ForecastService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Response;
use OCP\AppFramework\Middleware;
use OCP\ICacheFactory;
use OCP\IRequest;

/**
 * Forgets the cached forecasts after a request that can change something.
 *
 * A forecast reads transactions, bills, income, budgets, accounts, rates and
 * settings, each written from many places, and in a shared account from
 * another user's session. One hook on every write covers them all, where a
 * call in each service would miss the next one added.
 */
class ForecastCacheMiddleware extends Middleware {
	public function __construct(
		private IRequest $request,
		private ICacheFactory $cacheFactory,
	) {
	}

	public function afterController(Controller $controller, string $methodName, Response $response): Response {
		if (!in_array($this->request->getMethod(), ['GET', 'HEAD', 'OPTIONS'], true)) {
			ForecastService::forgetCached($this->cacheFactory);
		}
		return $response;
	}
}
