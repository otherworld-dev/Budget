<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Middleware;

use OCA\Budget\Middleware\ForecastCacheMiddleware;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\DataResponse;
use OCP\ICache;
use OCP\ICacheFactory;
use OCP\IRequest;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class ForecastCacheMiddlewareTest extends TestCase {
	public static function methods(): array {
		return [['GET', 0], ['POST', 1], ['PUT', 1], ['PATCH', 1], ['DELETE', 1]];
	}

	#[DataProvider('methods')]
	public function testEveryWriteForgetsTheCachedForecasts(string $method, int $times): void {
		$request = $this->createMock(IRequest::class);
		$request->method('getMethod')->willReturn($method);
		$cache = $this->createMock(ICache::class);
		$cache->expects($this->exactly($times))->method('set');
		$factory = $this->createMock(ICacheFactory::class);
		$factory->method('createDistributed')->willReturn($cache);
		$response = new DataResponse([]);

		$middleware = new ForecastCacheMiddleware($request, $factory);

		$this->assertSame($response, $middleware->afterController($this->createMock(Controller::class), 'any', $response));
	}
}
