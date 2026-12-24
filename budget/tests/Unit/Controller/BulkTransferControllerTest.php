<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Controller;

use OCA\Budget\Controller\BulkTransferController;
use OCA\Budget\Exception\ReadOnlyShareException;
use OCA\Budget\Service\BulkTransferService;
use OCA\Budget\Service\GranularShareService;
use OCP\AppFramework\Http;
use OCP\IL10N;
use OCP\IRequest;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

class BulkTransferControllerTest extends TestCase {
	private BulkTransferService&MockObject $service;
	private GranularShareService&MockObject $shares;
	private BulkTransferController $controller;

	protected function setUp(): void {
		$this->service = $this->createMock(BulkTransferService::class);
		$this->shares = $this->createMock(GranularShareService::class);
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnCallback(fn (string $text, $params = []) => vsprintf($text, (array)$params));
		$this->controller = new BulkTransferController(
			$this->createMock(IRequest::class),
			$this->service,
			$this->shares,
			$l,
			'user1',
			$this->createMock(LoggerInterface::class)
		);
	}

	public function testPassesTheAccountsTheUserMayWriteTo(): void {
		$this->shares->method('getWritableAccountIds')->with('user1')->willReturn([4, 5]);
		$result = ['linked' => 1, 'created' => 0, 'skipped' => []];
		$this->service->expects($this->once())->method('transferTo')
			->with('user1', [1], 5, false, 7, [4, 5])->willReturn($result);

		$response = $this->controller->create([1], 5, false, 7);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame($result, $response->getData());
	}

	public function testNeedsRowsAndNotTooMany(): void {
		$this->service->expects($this->never())->method('transferTo');

		$this->assertSame(Http::STATUS_BAD_REQUEST, $this->controller->create([], 5)->getStatus());
		$tooMany = range(1, BulkTransferService::MAX_ROWS + 1);
		$this->assertSame(Http::STATUS_BAD_REQUEST, $this->controller->create($tooMany, 5)->getStatus());
	}

	public function testRefusesAnAccountSharedReadOnly(): void {
		$this->shares->method('requireWriteAccess')->with('user1', 'account', 5)->willThrowException(new ReadOnlyShareException());
		$this->service->expects($this->never())->method('transferTo');

		$this->assertSame(Http::STATUS_FORBIDDEN, $this->controller->create([1], 5)->getStatus());
	}
}
