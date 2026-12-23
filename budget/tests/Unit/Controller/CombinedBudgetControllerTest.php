<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Controller;

use OCA\Budget\Controller\CombinedBudgetController;
use OCA\Budget\Db\CombinedBudget;
use OCA\Budget\Service\CombinedBudgetService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;
use OCP\IRequest;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

class CombinedBudgetControllerTest extends TestCase {
	private CombinedBudgetService $service;
	private CombinedBudgetController $controller;

	protected function setUp(): void {
		$this->service = $this->createMock(CombinedBudgetService::class);
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnArgument(0);
		$this->controller = new CombinedBudgetController(
			$this->createMock(IRequest::class), $this->service, $l, 'alice', $this->createMock(LoggerInterface::class)
		);
	}

	public function testIndexNeedsARealMonth(): void {
		$this->service->expects($this->once())->method('forMonth')->with('alice', '2026-10')->willReturn([]);
		$this->assertSame(200, $this->controller->index('2026-10')->getStatus());
		$this->assertSame(400, $this->controller->index('2026-13')->getStatus());
		$this->assertSame(400, $this->controller->index()->getStatus());
	}

	public function testSavingAnswersTheReasonItWasRefused(): void {
		$saved = new CombinedBudget();
		$saved->setId(4);
		$this->service->method('create')->willReturnOnConsecutiveCalls($saved, $this->throwException(new \InvalidArgumentException('No')));
		$this->assertSame(201, $this->controller->create('a', 5.0, 'monthly', [1])->getStatus());
		$refused = $this->controller->create('a', 0.0, 'monthly', [1]);
		$this->assertSame([400, ['error' => 'No']], [$refused->getStatus(), $refused->getData()]);
	}

	public function testSomeoneElsesIsNotFound(): void {
		$this->service->method('update')->willThrowException(new DoesNotExistException('x'));
		$this->service->method('delete')->willThrowException(new DoesNotExistException('x'));
		$this->assertSame(404, $this->controller->update(9, 'a', 5.0, 'monthly', [1])->getStatus());
		$this->assertSame(404, $this->controller->destroy(9)->getStatus());
	}
}
