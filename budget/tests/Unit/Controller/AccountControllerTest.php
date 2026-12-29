<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit\Controller;

use OCA\Budget\Controller\AccountController;
use OCA\Budget\Db\Account;
use OCA\Budget\Service\AccountService;
use OCA\Budget\Service\AuditService;
use OCA\Budget\Service\GranularShareService;
use OCA\Budget\Service\InterestService;
use OCA\Budget\Service\InvestmentService;
use OCA\Budget\Service\ValidationService;
use OCP\AppFramework\Http;
use OCP\IL10N;
use OCP\IRequest;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

class AccountControllerTest extends TestCase {
	private AccountController $controller;
	private AccountService $service;
	private ValidationService $validationService;
	private AuditService $auditService;
	private IRequest $request;
	private LoggerInterface $logger;
	private IL10N $l;
	private InterestService $interestService;
	protected function setUp(): void {
		$this->request = $this->createMock(IRequest::class);
		$this->service = $this->createMock(AccountService::class);
		$this->validationService = $this->createMock(ValidationService::class);
		$this->auditService = $this->createMock(AuditService::class);
		$this->logger = $this->createMock(LoggerInterface::class);
		$this->l = $this->createMock(IL10N::class);
		$this->l->method('t')->willReturnCallback(function ($text, $parameters = []) {
			return vsprintf($text, $parameters);
		});

		// Default validation mocks
		$this->validationService->method('validateName')
			->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$this->validationService->method('validateAccountType')
			->willReturn(['valid' => true, 'formatted' => 'checking']);
		$this->validationService->method('validateCurrency')
			->willReturn(['valid' => true, 'formatted' => 'USD']);
		$this->validationService->method('validateStringLength')
			->willReturn(['valid' => true, 'sanitized' => 'sanitized']);
		$this->validationService->method('validateRoutingNumber')
			->willReturn(['valid' => true, 'formatted' => '021000021']);
		$this->validationService->method('validateSortCode')
			->willReturn(['valid' => true, 'formatted' => '12-34-56']);
		$this->validationService->method('validateIban')
			->willReturn(['valid' => true, 'formatted' => 'GB82WEST12345698765432']);
		$this->validationService->method('validateSwiftBic')
			->willReturn(['valid' => true, 'formatted' => 'DEUTDEFF']);

		$granularShareService = $this->createMock(GranularShareService::class);
		$granularShareService->method('canAccess')->willReturn(true);
		$granularShareService->method('getOwnAccountIds')->willReturn([1, 2, 3]);
		$granularShareService->method('getSharedAccounts')->willReturn([]);
		$granularShareService->method('resolveOwner')
			->willReturnCallback(fn (string $user, string $type, int $id) => in_array($id, [1, 2, 3], true) ? 'user1' : null);
		$interestService = $this->interestService = $this->createMock(InterestService::class);
		$investmentService = $this->createMock(InvestmentService::class);

		$this->controller = new AccountController(
			$this->request,
			$this->service,
			$this->validationService,
			$this->auditService,
			$granularShareService,
			$interestService,
			$investmentService,
			$this->l,
			'user1',
			$this->logger
		);
	}

	private function mockInput(string $json): void {
		$data = json_decode($json, true);
		if ($data === null && $json !== 'null') {
			$this->request->method('getParams')->willReturn([]);
		} else {
			$this->request->method('getParams')->willReturn(is_array($data) ? $data : []);
		}
	}

	private function makeAccount(array $overrides = []): Account {
		$a = new Account();
		$a->setId($overrides['id'] ?? 1);
		$a->setUserId('user1');
		$a->setName($overrides['name'] ?? 'Checking');
		$a->setType($overrides['type'] ?? 'checking');
		$a->setBalance($overrides['balance'] ?? 1000.00);
		$a->setCurrency($overrides['currency'] ?? 'GBP');
		return $a;
	}

	private function controllerWithValidation(ValidationService $vs): AccountController {
		$granularShareService = $this->createMock(GranularShareService::class);
		$granularShareService->method('canAccess')->willReturn(true);
		$granularShareService->method('getOwnAccountIds')->willReturn([1, 2, 3]);
		$granularShareService->method('getSharedAccounts')->willReturn([]);
		$granularShareService->method('resolveOwner')
			->willReturnCallback(fn (string $user, string $type, int $id) => in_array($id, [1, 2, 3], true) ? 'user1' : null);
		$interestService = $this->createMock(InterestService::class);
		$investmentService = $this->createMock(InvestmentService::class);
		return new AccountController(
			$this->request,
			$this->service,
			$vs,
			$this->auditService,
			$granularShareService,
			$interestService,
			$investmentService,
			$this->l,
			'user1',
			$this->logger
		);
	}

	// ── index ───────────────────────────────────────────────────────

	public function testIndexReturnsAccounts(): void {
		$accounts = [['id' => 1, 'name' => 'Checking'], ['id' => 2, 'name' => 'Savings']];
		$this->service->method('findAllWithCurrentBalances')->with('user1')->willReturn($accounts);

		$response = $this->controller->index();

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertCount(2, $response->getData());
	}

	public function testIndexGivesSharedAccountsTodaysBalanceLikeOwnOnes(): void {
		// The raw stored balance counts future-dated transactions, so the web
		// and the API (#767) must both take shared accounts as of today
		$this->service->method('findAllWithCurrentBalances')->willReturn([['id' => 1, 'name' => 'Checking', 'balance' => 100.0]]);
		$this->service->expects($this->once())->method('findSharedWithCurrentBalances')->with('user1')
			->willReturn([['id' => 9, 'name' => 'Joint', 'balance' => 2387.8, '_shared' => true]]);

		$data = $this->controller->index()->getData();

		$this->assertSame([1, 9], array_column($data, 'id'));
		$this->assertSame(2387.8, $data[1]['balance']);
	}

	public function testIndexHandlesError(): void {
		$this->service->method('findAllWithCurrentBalances')->willThrowException(new \RuntimeException('DB error'));

		$response = $this->controller->index();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertSame('Failed to retrieve accounts', $response->getData()['error']);
	}

	// ── show ────────────────────────────────────────────────────────

	public function testShowReturnsAccount(): void {
		$account = ['id' => 1, 'name' => 'Checking'];
		$this->service->method('findWithCurrentBalance')->with(1, 'user1')->willReturn($account);

		$response = $this->controller->show(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame(1, $response->getData()['id']);
	}

	public function testShowReturnsNotFoundOnError(): void {
		$this->service->method('findWithCurrentBalance')->willThrowException(new \RuntimeException('not found'));

		$response = $this->controller->show(999);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
		$this->assertSame('Account not found', $response->getData()['error']);
	}

	// ── metrics (#285) ──────────────────────────────────────────────

	public function testGetMetricsReturnsServiceData(): void {
		$metrics = [
			'totalTransactions' => 1603,
			'thisMonthIncome' => 300.0,
			'thisMonthExpenses' => 180.0,
			'avgTransaction' => 12.5,
		];
		$this->service->method('getAccountMetrics')->with(1, 'user1')->willReturn($metrics);

		$response = $this->controller->getMetrics(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame($metrics, $response->getData());
	}

	public function testGetMetricsReturnsNotFoundOnError(): void {
		$this->service->method('getAccountMetrics')->willThrowException(new \RuntimeException('no access'));

		$response = $this->controller->getMetrics(999);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
	}

	public function testPaymentTransfersComeFromTheService(): void {
		$payments = [['nextDueDate' => '2026-10-25', 'amount' => 0.0, 'amountType' => 'statement', 'mine' => false]];
		$this->service->method('getPaymentTransfers')->with(7, 'user1')->willReturn($payments);

		$this->assertSame($payments, $this->controller->paymentTransfers(7)->getData());
	}

	public function testPaymentTransfersOfAnAccountOutOfReachAreNotFound(): void {
		$this->service->method('getPaymentTransfers')->willThrowException(new \OCP\AppFramework\Db\DoesNotExistException('no'));

		$this->assertSame(Http::STATUS_NOT_FOUND, $this->controller->paymentTransfers(999)->getStatus());
	}

	// ── create ──────────────────────────────────────────────────────

	public function testCreateSuccess(): void {
		$this->mockInput(json_encode([
			'name' => 'Checking',
			'type' => 'checking',
		]));

		$account = $this->makeAccount();
		$this->service->method('create')->willReturn($account);

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
	}

	public function testCreateSwitchesInterestTrackingOn(): void {
		$this->mockInput(json_encode([
			'name' => 'Loan', 'type' => 'loan', 'interestRate' => 5, 'interestEnabled' => true, 'compoundingFrequency' => 'monthly',
		]));
		$this->service->method('create')->willReturn($this->makeAccount(['id' => 7]));
		$tracked = $this->makeAccount(['id' => 7]);
		$tracked->setInterestEnabled(true);
		$this->service->expects($this->once())->method('find')->with(7, 'user1')->willReturn($tracked);
		$this->interestService->expects($this->once())->method('enableInterest')->with(7, 'user1', 'monthly');

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
		$this->assertTrue($response->getData()->getInterestEnabled());
	}

	public function testCreateLeavesInterestTrackingOff(): void {
		$this->mockInput(json_encode(['name' => 'Loan', 'type' => 'loan', 'interestEnabled' => false, 'compoundingFrequency' => 'daily']));
		$this->service->method('create')->willReturn($this->makeAccount());
		$this->interestService->expects($this->never())->method('enableInterest');

		$this->assertSame(Http::STATUS_CREATED, $this->controller->create()->getStatus());
	}

	public function testCreateLogsAudit(): void {
		$this->mockInput(json_encode([
			'name' => 'Checking',
			'type' => 'checking',
		]));

		$account = $this->makeAccount();
		$this->service->method('create')->willReturn($account);
		$this->auditService->expects($this->once())
			->method('logAccountCreated')
			->with('user1', 1, 'Checking');

		$this->controller->create();
	}

	public function testCreateInvalidJson(): void {
		$this->mockInput('not json');

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid JSON', $response->getData()['error']);
	}

	public function testCreateEmptyBody(): void {
		$this->mockInput('');

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testCreateInvalidName(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => false, 'error' => 'Name required']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['name' => '', 'type' => 'checking']));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testCreateEmptyType(): void {
		$this->mockInput(json_encode(['name' => 'Checking', 'type' => '']));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('type is required', $response->getData()['error']);
	}

	public function testCreateMissingType(): void {
		$this->mockInput(json_encode(['name' => 'Checking']));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testCreateInvalidAccountType(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => false, 'error' => 'Bad type']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['name' => 'Checking', 'type' => 'bad']));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid account type', $response->getData()['error']);
	}

	public function testCreateInvalidCurrency(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => false, 'error' => 'Bad currency']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['name' => 'Checking', 'type' => 'checking', 'currency' => 'XXX']));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid currency', $response->getData()['error']);
	}

	public function testCreateInvalidInstitutionLength(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => true, 'formatted' => 'USD']);
		$vs->method('validateStringLength')->willReturn(['valid' => false, 'error' => 'Too long']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode([
			'name' => 'Checking', 'type' => 'checking',
			'institution' => str_repeat('x', 500),
		]));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testCreateInvalidRoutingNumber(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => true, 'formatted' => 'USD']);
		$vs->method('validateStringLength')->willReturn(['valid' => true, 'sanitized' => 'x']);
		$vs->method('validateRoutingNumber')->willReturn(['valid' => false, 'error' => 'Bad routing']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode([
			'name' => 'Checking', 'type' => 'checking',
			'routingNumber' => 'bad',
		]));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid routing', $response->getData()['error']);
	}

	public function testCreateInvalidSortCode(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => true, 'formatted' => 'GBP']);
		$vs->method('validateStringLength')->willReturn(['valid' => true, 'sanitized' => 'x']);
		$vs->method('validateSortCode')->willReturn(['valid' => false, 'error' => 'Bad sort code']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode([
			'name' => 'Checking', 'type' => 'checking',
			'sortCode' => 'bad',
		]));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid sort code', $response->getData()['error']);
	}

	public function testCreateInvalidIban(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => true, 'formatted' => 'EUR']);
		$vs->method('validateStringLength')->willReturn(['valid' => true, 'sanitized' => 'x']);
		$vs->method('validateIban')->willReturn(['valid' => false, 'error' => 'Bad IBAN']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode([
			'name' => 'Checking', 'type' => 'checking', 'iban' => 'bad',
		]));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid IBAN', $response->getData()['error']);
	}

	public function testCreateInvalidSwiftBic(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => true, 'sanitized' => 'Checking']);
		$vs->method('validateAccountType')->willReturn(['valid' => true, 'formatted' => 'checking']);
		$vs->method('validateCurrency')->willReturn(['valid' => true, 'formatted' => 'EUR']);
		$vs->method('validateStringLength')->willReturn(['valid' => true, 'sanitized' => 'x']);
		$vs->method('validateSwiftBic')->willReturn(['valid' => false, 'error' => 'Bad SWIFT']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode([
			'name' => 'Checking', 'type' => 'checking', 'swiftBic' => 'bad',
		]));

		$response = $controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid SWIFT', $response->getData()['error']);
	}

	public function testCreateWithAllOptionalFields(): void {
		$this->mockInput(json_encode([
			'name' => 'Full Account',
			'type' => 'checking',
			'currency' => 'GBP',
			'balance' => 5000.50,
			'institution' => 'Barclays',
			'accountNumber' => '12345678',
			'routingNumber' => '021000021',
			'sortCode' => '12-34-56',
			'iban' => 'GB82WEST12345698765432',
			'swiftBic' => 'DEUTDEFF',
			'accountHolderName' => 'John Doe',
			'openingDate' => '2025-01-01',
			'interestRate' => 1.5,
			'creditLimit' => 10000.00,
			'overdraftLimit' => 500.00,
			'minimumPayment' => 25.00,
			'walletAddress' => '0xABC123',
		]));

		$account = $this->makeAccount();
		$this->service->method('create')->willReturn($account);

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
	}

	public function testCreateServiceException(): void {
		$this->mockInput(json_encode(['name' => 'Checking', 'type' => 'checking']));
		$this->service->method('create')->willThrowException(new \RuntimeException('DB error'));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	// ── update ──────────────────────────────────────────────────────

	public function testUpdateSuccess(): void {
		$this->mockInput(json_encode(['name' => 'Updated']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateLogsAudit(): void {
		$this->mockInput(json_encode(['name' => 'Updated']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);
		$this->auditService->expects($this->once())
			->method('logAccountUpdated');

		$this->controller->update(1);
	}

	public function testUpdateInvalidJson(): void {
		$this->mockInput('not json');

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateEmptyUpdates(): void {
		$this->mockInput(json_encode([]));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('Invalid request data', $response->getData()['error']);
	}

	public function testUpdateWithoutPromoKeysKeepsPromo(): void {
		$this->mockInput(json_encode(['name' => 'Updated']));
		$captured = null;
		$this->service->method('update')->willReturnCallback(function ($id, $uid, $updates) use (&$captured) {
			$captured = $updates;
			return $this->makeAccount();
		});

		$this->controller->update(1);

		$this->assertArrayNotHasKey('promoRate', $captured);
		$this->assertArrayNotHasKey('promoStart', $captured);
		$this->assertArrayNotHasKey('promoEnd', $captured);
	}

	public function testUpdatePassesPromoKeysAndNormalisesEmptyStrings(): void {
		$this->mockInput(json_encode(['promoRate' => '0', 'promoStart' => '', 'promoEnd' => '2027-01-01']));
		$captured = null;
		$this->service->method('update')->willReturnCallback(function ($id, $uid, $updates) use (&$captured) {
			$captured = $updates;
			return $this->makeAccount();
		});

		$this->controller->update(1);

		$this->assertSame(0.0, $captured['promoRate']);
		$this->assertNull($captured['promoStart']);
		$this->assertSame('2027-01-01', $captured['promoEnd']);
	}

	public function testUpdateWithInvalidPromoReturns400(): void {
		$this->mockInput(json_encode(['promoRate' => 0, 'promoEnd' => '2027-01-01']));
		$this->service->method('update')
			->willThrowException(new \InvalidArgumentException('A promotional rate needs a start date.'));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('start date', $response->getData()['error']);
	}

	public function testUpdateInvalidName(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateName')->willReturn(['valid' => false, 'error' => 'Bad name']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['name' => '']));

		$response = $controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateInvalidType(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateAccountType')->willReturn(['valid' => false, 'error' => 'Bad type']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['type' => 'bad']));

		$response = $controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateInvalidCurrency(): void {
		$vs = $this->createMock(ValidationService::class);
		$vs->method('validateCurrency')->willReturn(['valid' => false, 'error' => 'Bad currency']);

		$controller = $this->controllerWithValidation($vs);
		$this->mockInput(json_encode(['currency' => 'bad']));

		$response = $controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateStringFieldClearsOnEmpty(): void {
		$this->mockInput(json_encode(['institution' => '']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateSkipsMaskedRoutingNumber(): void {
		$this->mockInput(json_encode(['routingNumber' => '****0021']));

		// Should not validate (masked value skipped), but also no valid updates
		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertStringContainsString('No valid fields', $response->getData()['error']);
	}

	public function testUpdateClearsRoutingNumber(): void {
		$this->mockInput(json_encode(['routingNumber' => '']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateSkipsMaskedIban(): void {
		$this->mockInput(json_encode(['iban' => 'GB82****5432']));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateClearsIban(): void {
		$this->mockInput(json_encode(['iban' => '']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateSkipsMaskedSortCode(): void {
		$this->mockInput(json_encode(['sortCode' => '**-**-56']));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateSkipsMaskedSwiftBic(): void {
		$this->mockInput(json_encode(['swiftBic' => 'DEUT****']));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateSkipsDecryptionFailedValues(): void {
		$this->mockInput(json_encode(['routingNumber' => '[DECRYPTION FAILED]']));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateAccountNumberMaskedSkipped(): void {
		$this->mockInput(json_encode(['accountNumber' => '****5678']));

		// Masked account number should be skipped
		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateAccountNumberCleared(): void {
		$this->mockInput(json_encode(['accountNumber' => '']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateWalletAddressMaskedSkipped(): void {
		$this->mockInput(json_encode(['walletAddress' => '0xAB...23']));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateNumericFields(): void {
		$this->mockInput(json_encode([
			'interestRate' => 2.5,
			'creditLimit' => 5000.00,
			'overdraftLimit' => 250.00,
			'minimumPayment' => 50.00,
			'openingBalance' => 1000.00,
		]));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testUpdateOpeningDate(): void {
		$this->mockInput(json_encode(['openingDate' => '2025-06-01']));

		$account = $this->makeAccount();
		$this->service->method('update')->willReturn($account);

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	// ===== exclude-from-reports (#286) =====

	public function testUpdatePassesExcludedFromReports(): void {
		$this->mockInput(json_encode(['excludedFromReports' => true]));

		$this->service->expects($this->once())
			->method('update')
			->with(1, 'user1', $this->callback(fn ($updates) => ($updates['excludedFromReports'] ?? null) === true))
			->willReturn($this->makeAccount());

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testCreatePassesExcludedFromReports(): void {
		$captured = null;
		$account = $this->makeAccount();
		$this->service->method('create')->willReturnCallback(function (...$args) use (&$captured, $account) {
			$captured = $args;
			return $account;
		});
		$this->mockInput(json_encode(['name' => 'Hidden', 'type' => 'checking', 'excludedFromReports' => true]));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
		// excludedFromReports is the 19th positional argument to AccountService::create
		$this->assertTrue($captured[18]);
	}

	public function testUpdateServiceException(): void {
		$this->mockInput(json_encode(['name' => 'Updated']));
		$this->service->method('update')->willThrowException(new \RuntimeException('DB error'));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	// ── destroy ─────────────────────────────────────────────────────

	public function testDestroyDeletesAccount(): void {
		$account = $this->makeAccount();
		$this->service->method('find')->with(1, 'user1')->willReturn($account);
		$this->service->expects($this->once())->method('delete')->with(1, 'user1');
		$this->auditService->expects($this->once())->method('logAccountDeleted');

		$response = $this->controller->destroy(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame('success', $response->getData()['status']);
	}

	public function testDestroyReturnsConflictWithCodeAndCountWhenAccountInUse(): void {
		// An account with transactions returns a machine-readable code and the
		// count so the client can offer to delete them too and retry (#336).
		$this->service->method('find')->with(1, 'user1')->willReturn($this->makeAccount());
		$this->service->method('delete')->willThrowException(
			new \OCA\Budget\Exception\AccountInUseException('existing transactions', 7)
		);

		$response = $this->controller->destroy(1);

		$this->assertSame(Http::STATUS_CONFLICT, $response->getStatus());
		$this->assertSame('has_transactions', $response->getData()['code']);
		$this->assertSame(7, $response->getData()['transactionCount']);
		$this->assertSame('existing transactions', $response->getData()['error']);
	}

	public function testDestroyDeletesTransactionsWhenRequested(): void {
		$this->service->method('find')->with(1, 'user1')->willReturn($this->makeAccount());
		$this->service->expects($this->never())->method('delete');
		$this->service->expects($this->once())
			->method('deleteWithTransactions')
			->with(1, 'user1')
			->willReturn(3);
		$this->auditService->expects($this->once())->method('logAccountDeleted');
		$this->auditService->expects($this->once())->method('log');

		$response = $this->controller->destroy(1, true);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame(3, $response->getData()['deletedTransactions']);
	}

	public function testDestroyWithoutTransactionsSkipsTheBulkAuditEntry(): void {
		$this->service->method('find')->with(1, 'user1')->willReturn($this->makeAccount());
		$this->service->method('deleteWithTransactions')->willReturn(0);
		$this->auditService->expects($this->once())->method('logAccountDeleted');
		$this->auditService->expects($this->never())->method('log');

		$response = $this->controller->destroy(1, true);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame(0, $response->getData()['deletedTransactions']);
	}

	public function testDestroyReturnsNotFoundOnError(): void {
		$this->service->method('find')->willThrowException(
			new \OCP\AppFramework\Db\DoesNotExistException('not found')
		);

		$response = $this->controller->destroy(999);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
	}

	// ── only the owner deletes an account ───────────────────────────

	/** user1 owns 1-3; account 9 is shared to them with write access. */
	private function controllerWithSharedAccount(): AccountController {
		$granularShareService = $this->createMock(GranularShareService::class);
		$granularShareService->method('canAccess')->willReturn(true);
		$granularShareService->method('canWrite')->willReturn(true);
		$granularShareService->method('getOwnAccountIds')->willReturn([1, 2, 3]);
		$granularShareService->method('getVisibleAccountIds')->willReturn([1, 2, 3, 9]);
		return new AccountController(
			$this->request, $this->service, $this->validationService, $this->auditService,
			$granularShareService, $this->createMock(InterestService::class),
			$this->createMock(InvestmentService::class), $this->l, 'user1', $this->logger
		);
	}

	/**
	 * Write access to a shared account covers its transactions. It used to
	 * also let the recipient delete the account and its entire ledger.
	 */
	public function testDestroyRefusesASharedAccountEvenWithWriteAccess(): void {
		$this->service->expects($this->never())->method('delete');
		$this->service->expects($this->never())->method('deleteWithTransactions');

		$response = $this->controllerWithSharedAccount()->destroy(9, true);

		$this->assertSame(Http::STATUS_FORBIDDEN, $response->getStatus());
		$this->assertSame('Only the account owner can delete an account', $response->getData()['error']);
	}

	public function testDestroyOfAnAccountTheCallerCannotSeeIsNotFound(): void {
		$this->service->expects($this->never())->method('delete');

		$response = $this->controllerWithSharedAccount()->destroy(77);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
	}

	public function testBulkDeleteRefusesTheWholeSelectionIfAnyAccountIsShared(): void {
		$this->service->expects($this->never())->method('bulkDelete');

		$response = $this->controllerWithSharedAccount()->bulkDelete([1, 9], true);

		$this->assertSame(Http::STATUS_FORBIDDEN, $response->getStatus());
	}

	public function testBulkDeleteOfOwnAccountsDeletesThemAsTheOwner(): void {
		$this->service->method('find')->willReturnCallback(fn (int $id) => $this->makeAccount(['id' => $id]));
		$this->service->expects($this->once())->method('bulkDelete')
			->with('user1', [1, 2], false)
			->willReturn(['deleted' => [1, 2], 'blocked' => [], 'errors' => [], 'deletedTransactions' => 0]);
		$this->auditService->expects($this->exactly(2))->method('logAccountDeleted');

		$response = $this->controllerWithSharedAccount()->bulkDelete([1, 2]);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame([1, 2], $response->getData()['deleted']);
	}

	// ── reveal ──────────────────────────────────────────────────────

	public function testRevealReturnsFullDataWhenSensitiveDataExists(): void {
		$account = $this->createMock(Account::class);
		$account->method('hasSensitiveData')->willReturn(true);
		$account->method('getPopulatedSensitiveFields')->willReturn(['accountNumber']);
		$account->method('toArrayFull')->willReturn(['id' => 1, 'accountNumber' => '12345678']);
		$this->service->method('find')->with(1, 'user1')->willReturn($account);

		$response = $this->controller->reveal(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame('12345678', $response->getData()['accountNumber']);
	}

	public function testRevealReturnsBadRequestWhenNoSensitiveData(): void {
		$account = $this->createMock(Account::class);
		$account->method('hasSensitiveData')->willReturn(false);
		$this->service->method('find')->with(1, 'user1')->willReturn($account);

		$response = $this->controller->reveal(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testRevealLogsAudit(): void {
		$account = $this->createMock(Account::class);
		$account->method('hasSensitiveData')->willReturn(true);
		$account->method('getPopulatedSensitiveFields')->willReturn(['accountNumber']);
		$account->method('toArrayFull')->willReturn(['id' => 1]);
		$this->service->method('find')->willReturn($account);

		$this->auditService->expects($this->once())
			->method('logAccountRevealed')
			->with('user1', 1, ['accountNumber']);

		$this->controller->reveal(1);
	}

	public function testRevealReturnsNotFoundOnError(): void {
		$this->service->method('find')->willThrowException(new \RuntimeException('not found'));

		$response = $this->controller->reveal(999);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
	}

	// ── summary ─────────────────────────────────────────────────────

	public function testSummaryReturnsSummary(): void {
		$summary = ['total' => 5000.00, 'count' => 3];
		$this->service->method('getSummary')->with('user1')->willReturn($summary);

		$response = $this->controller->summary();

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertSame(5000.00, $response->getData()['total']);
	}

	public function testSummaryHandlesError(): void {
		$this->service->method('getSummary')->willThrowException(new \RuntimeException('error'));

		$response = $this->controller->summary();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	// ── validation endpoints ────────────────────────────────────────

	public function testValidateIbanReturnsResult(): void {
		$response = $this->controller->validateIban('GB82WEST12345698765432');

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertTrue($response->getData()['valid']);
	}

	public function testValidateRoutingNumberReturnsResult(): void {
		$response = $this->controller->validateRoutingNumber('021000021');

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testValidateSortCodeReturnsResult(): void {
		$response = $this->controller->validateSortCode('12-34-56');

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	public function testValidateSwiftBicReturnsResult(): void {
		$response = $this->controller->validateSwiftBic('DEUTDEFF');

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	// ── getBankingInstitutions ──────────────────────────────────────

	public function testGetBankingInstitutionsReturnsData(): void {
		$institutions = [['name' => 'Chase', 'routingNumber' => '021000021']];
		$this->validationService->method('getBankingInstitutions')->willReturn($institutions);

		$response = $this->controller->getBankingInstitutions();

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertCount(1, $response->getData());
	}

	// ── getBankingFieldRequirements ─────────────────────────────────

	public function testGetBankingFieldRequirementsReturnsData(): void {
		$requirements = ['sortCode' => true, 'iban' => false];
		$this->validationService->method('getBankingFieldRequirements')
			->with('GBP')
			->willReturn($requirements);

		$response = $this->controller->getBankingFieldRequirements('GBP');

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	// ── getBalanceHistory ───────────────────────────────────────────

	public function testGetBalanceHistoryReturnsData(): void {
		$history = [['date' => '2026-03-01', 'balance' => 1000.00]];
		$this->service->method('getBalanceHistory')->with(1, 'user1', 30)->willReturn($history);

		$response = $this->controller->getBalanceHistory(1, 30);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertCount(1, $response->getData());
	}

	public function testGetBalanceHistoryClampsTheDays(): void {
		// A day count of 100000000 looped that many times in one request
		$asked = [];
		$this->service->method('getBalanceHistory')->willReturnCallback(function (int $id, string $user, int $days) use (&$asked) {
			$asked[] = $days;
			return [];
		});

		$this->controller->getBalanceHistory(1, 100000000);
		$this->controller->getBalanceHistory(1, 0);
		$this->controller->getBalanceHistory(1, -5);
		$this->controller->getBalanceHistory(1, 365);

		$this->assertSame([3650, 1, 1, 365], $asked);
	}

	public function testGetBalanceHistoryReturnsNotFoundOnError(): void {
		$this->service->method('getBalanceHistory')->willThrowException(new \RuntimeException('not found'));

		$response = $this->controller->getBalanceHistory(999);

		$this->assertSame(Http::STATUS_NOT_FOUND, $response->getStatus());
	}

	// ── reconcile ───────────────────────────────────────────────────

	public function testReconcileReturnsResult(): void {
		$result = ['difference' => 0.00, 'reconciled' => true];
		$this->service->method('reconcile')->with(1, 'user1', 1000.00)->willReturn($result);

		$response = $this->controller->reconcile(1, 1000.00);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
		$this->assertTrue($response->getData()['reconciled']);
	}

	public function testReconcileHandlesError(): void {
		$this->service->method('reconcile')->willThrowException(new \RuntimeException('error'));

		$response = $this->controller->reconcile(1, 1000.00);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	// ── reconcile, interest and valuation of a shared account (V4-2) ──

	/**
	 * Account 9 is owen's, shared with user1 (write unless $readOnly);
	 * account 12 is one she can't see.
	 *
	 * @return array{0: AccountController, 1: InterestService, 2: InvestmentService}
	 */
	private function onASharedAccount(bool $readOnly = false): array {
		$shares = $this->createMock(GranularShareService::class);
		$shares->method('getOwnAccountIds')->willReturn([1, 2, 3]);
		$shares->method('resolveOwner')
			->willReturnCallback(fn (string $user, string $type, int $id) => $id === 9 ? 'owen' : null);
		$shares->method('canWrite')->willReturn(!$readOnly);
		$shares->method('requireWriteAccess')->willReturnCallback(function () use ($readOnly): void {
			if ($readOnly) {
				throw new \OCA\Budget\Exception\ReadOnlyShareException();
			}
		});
		$interest = $this->createMock(InterestService::class);
		$investment = $this->createMock(InvestmentService::class);
		$controller = new AccountController($this->request, $this->service, $this->validationService,
			$this->auditService, $shares, $interest, $investment, $this->l, 'user1', $this->logger);
		return [$controller, $interest, $investment];
	}

	public function testReconcilingASharedAccountRunsAsItsOwner(): void {
		[$controller] = $this->onASharedAccount();
		$this->service->expects($this->once())->method('reconcile')
			->with(9, 'owen', 100.0, null)->willReturn(['isBalanced' => false]);
		$this->service->expects($this->once())->method('completeReconciliation')
			->with(9, 'owen', [])->willReturn(['reconciledCount' => 0]);

		$this->assertSame(Http::STATUS_OK, $controller->reconcile(9, 100.0)->getStatus());
		$this->assertSame(Http::STATUS_OK, $controller->completeReconciliation(9)->getStatus());
	}

	public function testAReadOnlyRecipientCannotReconcile(): void {
		[$controller] = $this->onASharedAccount(true);
		$this->service->expects($this->never())->method('reconcile');

		$this->assertSame(Http::STATUS_FORBIDDEN, $controller->reconcile(9, 100.0)->getStatus());
	}

	public function testReconcilingAnAccountTheUserCannotSeeIsNotFound(): void {
		[$controller] = $this->onASharedAccount();
		$this->service->expects($this->never())->method('reconcile');

		$this->assertSame(Http::STATUS_NOT_FOUND, $controller->reconcile(12, 100.0)->getStatus());
	}

	public function testASharedAccountsInterestAndValuationAreReadAsItsOwner(): void {
		// Read-only is enough to see them
		[$controller, $interest, $investment] = $this->onASharedAccount(true);
		$interest->expects($this->once())->method('calculateAccruedInterest')->with(9, 'owen')->willReturn(['accruedInterest' => 1.0]);
		$interest->expects($this->exactly(2))->method('getRateHistory')->with(9, 'owen')->willReturn([]);
		$investment->expects($this->once())->method('calculateUnrealisedPnL')->with(9, 'owen')->willReturn([]);

		$this->assertSame(Http::STATUS_OK, $controller->getInterestDetails(9)->getStatus());
		$this->assertSame(Http::STATUS_OK, $controller->getInterestRates(9)->getStatus());
		$this->assertSame(Http::STATUS_OK, $controller->getValuation(9)->getStatus());
	}

	public function testInterestOfAnAccountTheUserCannotSeeIsNotFound(): void {
		// The rates route answered anyone, with an empty list
		[$controller, $interest] = $this->onASharedAccount();
		$interest->expects($this->never())->method('getRateHistory');

		$this->assertSame(Http::STATUS_NOT_FOUND, $controller->getInterestRates(12)->getStatus());
		$this->assertSame(Http::STATUS_NOT_FOUND, $controller->getInterestDetails(12)->getStatus());
		$this->assertSame(Http::STATUS_NOT_FOUND, $controller->getValuation(12)->getStatus());
	}

	public function testARateAddedToASharedAccountIsTheOwners(): void {
		[$controller, $interest] = $this->onASharedAccount();
		$this->mockInput(json_encode(['rate' => 2.5, 'compoundingFrequency' => 'monthly', 'effectiveDate' => '2026-10-01']));
		$interest->expects($this->once())->method('addRateChange')
			->with(9, 'owen', 2.5, 'monthly', '2026-10-01')->willReturn(new \OCA\Budget\Db\InterestRate());

		$this->assertSame(Http::STATUS_OK, $controller->addInterestRate(9)->getStatus());
	}

	private function rate(int $id): \OCA\Budget\Db\InterestRate {
		$rate = new \OCA\Budget\Db\InterestRate();
		$rate->setId($id);
		return $rate;
	}

	public function testARateIsDeletedOnlyThroughItsOwnAccount(): void {
		// Rate 77 is on another of owen's accounts, maybe one never shared
		[$controller, $interest] = $this->onASharedAccount();
		$interest->method('getRateHistory')->with(9, 'owen')->willReturn([$this->rate(5), $this->rate(6)]);
		$interest->expects($this->once())->method('deleteRateChange')->with(6, 'owen');

		$this->assertSame(Http::STATUS_NOT_FOUND, $controller->deleteInterestRate(9, 77)->getStatus());
		$this->assertSame(Http::STATUS_OK, $controller->deleteInterestRate(9, 6)->getStatus());
	}

	public function testAReadOnlyRecipientCannotChangeRates(): void {
		[$controller, $interest] = $this->onASharedAccount(true);
		$this->mockInput(json_encode(['rate' => 2.5]));
		$interest->expects($this->never())->method('addRateChange');
		$interest->expects($this->never())->method('deleteRateChange');

		$this->assertSame(Http::STATUS_FORBIDDEN, $controller->addInterestRate(9)->getStatus());
		$this->assertSame(Http::STATUS_FORBIDDEN, $controller->deleteInterestRate(9, 5)->getStatus());
	}

	// ── statementDay (#347) ─────────────────────────────────────────

	public function testCreatePassesStatementDayToService(): void {
		$this->mockInput(json_encode([
			'name' => 'Visa', 'type' => 'credit_card', 'statementDay' => 15,
		]));
		$this->service->expects($this->once())->method('create')
			->willReturnCallback(function (...$args) {
				$this->assertSame(15, $args[19]); // 20th positional arg
				return $this->makeAccount();
			});

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
	}

	public function testCreateRejectsOutOfRangeStatementDay(): void {
		$this->mockInput(json_encode([
			'name' => 'Visa', 'type' => 'credit_card', 'statementDay' => 32,
		]));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	public function testUpdateAcceptsAndValidatesStatementDay(): void {
		$this->mockInput(json_encode(['statementDay' => 0]));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
	}

	// ===== closed accounts (#372) =====

	public function testUpdatePassesClosed(): void {
		$this->mockInput(json_encode(['closed' => true]));

		$this->service->expects($this->once())
			->method('update')
			->with(1, 'user1', $this->callback(fn ($updates) => ($updates['closed'] ?? null) === true))
			->willReturn($this->makeAccount());

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_OK, $response->getStatus());
	}

	/** The guard's reason must reach the form verbatim, not a generic failure. */
	public function testUpdateReportsARefusedClosure(): void {
		$this->mockInput(json_encode(['closed' => true]));
		$this->service->method('update')
			->willThrowException(new \InvalidArgumentException('This account still has a balance of 12.34.'));

		$response = $this->controller->update(1);

		$this->assertSame(Http::STATUS_BAD_REQUEST, $response->getStatus());
		$this->assertSame('This account still has a balance of 12.34.', $response->getData()['error']);
	}

	/** A brand-new account is never born closed, whatever the payload says. */
	public function testCreateIgnoresClosed(): void {
		$captured = null;
		$account = $this->makeAccount();
		$this->service->method('create')->willReturnCallback(function (...$args) use (&$captured, $account) {
			$captured = $args;
			return $account;
		});
		$this->mockInput(json_encode(['name' => 'New', 'type' => 'checking', 'closed' => true]));

		$response = $this->controller->create();

		$this->assertSame(Http::STATUS_CREATED, $response->getStatus());
		$this->assertNotContains('closed', array_keys($captured), 'create() takes no closed argument');
	}
}
