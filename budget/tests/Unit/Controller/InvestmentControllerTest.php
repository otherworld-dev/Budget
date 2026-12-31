<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Controller;

use OCA\Budget\Controller\InvestmentController;
use OCA\Budget\Db\InvestmentPortfolio;
use OCA\Budget\Db\InvestmentTransaction;
use OCA\Budget\Service\Investment\InvestmentService;
use OCA\Budget\Service\ValidationService;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IL10N;
use OCP\IRequest;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

class InvestmentControllerTest extends TestCase {
	private InvestmentService&MockObject $service;
	/** @var array<string, mixed> */
	private array $sent = [];

	private function controller(?string $userId = 'alice'): InvestmentController {
		$request = $this->createMock(IRequest::class);
		$request->method('getParams')->willReturnCallback(fn () => $this->sent);
		$request->method('getParam')->willReturnCallback(fn (string $key, mixed $default = null) => $this->sent[$key] ?? $default);
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnCallback(static fn (string $text, array $args = []) => vsprintf($text, $args));
		return new InvestmentController($request, $this->service, new ValidationService($l), $l, $userId, $this->createMock(LoggerInterface::class));
	}

	protected function setUp(): void {
		$this->service = $this->createMock(InvestmentService::class);
	}

	public function testCreateChecksAndTidiesWhatWasSent(): void {
		$this->sent = ['name' => ' Shares ', 'currency' => 'eur', 'accountId' => 3, 'inNetWorth' => false, 'notes' => ''];
		$this->service->expects($this->once())->method('createPortfolio')
			->with('alice', ['name' => 'Shares', 'currency' => 'EUR', 'notes' => null, 'inNetWorth' => false, 'accountId' => 3])
			->willReturn(new InvestmentPortfolio());
		$this->assertSame(201, $this->controller()->create()->getStatus());
	}

	public function testAnUnknownCurrencyOrNoNameIsRefused(): void {
		$this->service->expects($this->never())->method('createPortfolio');
		$this->sent = ['name' => 'Shares', 'currency' => 'XYZ'];
		$this->assertSame(400, $this->controller()->create()->getStatus());
		$this->sent = ['name' => '  ', 'currency' => 'EUR'];
		$this->assertSame(400, $this->controller()->create()->getStatus());
	}

	public function testUpdatePassesOnlyWhatWasSent(): void {
		$this->sent = ['inNetWorth' => 'true'];
		$this->service->expects($this->once())->method('updatePortfolio')
			->with(5, 'alice', ['inNetWorth' => true])->willReturn(new InvestmentPortfolio());
		$this->assertSame(200, $this->controller()->update(5)->getStatus());
	}

	public function testARefusalKeepsItsMessage(): void {
		$this->sent = ['type' => 'sell', 'quantity' => '5', 'price' => ['x'], 'user_id' => 'bob'];
		$this->service->method('saveTransaction')->willReturnCallback(function (int $portfolio, ?int $id, string $user, array $data): InvestmentTransaction {
			$this->assertSame([5, null, 'alice'], [$portfolio, $id, $user]);
			// Only the known fields, and only plain values, get through
			$this->assertSame(['notes' => null, 'type' => 'sell', 'quantity' => '5'], $data);
			throw new \InvalidArgumentException('You held 3');
		});
		$answer = $this->controller()->createTransaction(5);
		$this->assertSame(400, $answer->getStatus());
		$this->assertSame('You held 3', $answer->getData()['error']);
	}

	public function testSomebodyElsesPortfolioIsNotFound(): void {
		$this->service->method('get')->willThrowException(new DoesNotExistException('x'));
		$this->assertSame(404, $this->controller()->show(5)->getStatus());
	}

	public function testNothingWithoutAUser(): void {
		$this->service->expects($this->never())->method('findAll');
		$this->assertSame(400, $this->controller(null)->index()->getStatus());
	}
}
