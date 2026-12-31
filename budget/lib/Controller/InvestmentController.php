<?php

declare(strict_types=1);

namespace OCA\Budget\Controller;

use OCA\Budget\AppInfo\Application;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Service\Investment\InvestmentService;
use OCA\Budget\Service\ValidationService;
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
 * Investments (#500): portfolios, the securities in them, their prices and
 * transactions. Always the user's own; portfolios aren't shared.
 */
class InvestmentController extends Controller {
	use ApiErrorHandlerTrait;

	private const MAX_TICKER = 32;
	private const MAX_EXCHANGE = 64;

	public function __construct(
		IRequest $request,
		private InvestmentService $service,
		private ValidationService $validationService,
		private IL10N $l,
		private ?string $userId,
		LoggerInterface $logger,
	) {
		parent::__construct(Application::APP_ID, $request);
		$this->setLogger($logger);
	}

	// ==================== Portfolios ====================

	/**
	 * @NoAdminRequired
	 */
	public function index(): DataResponse {
		return $this->answer(
			fn () => $this->service->findAll($this->user()),
			$this->l->t('Failed to load investments')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	public function summary(): DataResponse {
		return $this->answer(
			fn () => $this->service->getSummary($this->user()),
			$this->l->t('Failed to load investments')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	public function show(int $id): DataResponse {
		return $this->answer(
			fn () => $this->service->get($id, $this->user()),
			$this->l->t('Failed to load investments')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 20, period: 60)]
	public function create(): DataResponse {
		return $this->answer(
			fn () => $this->service->createPortfolio($this->user(), $this->portfolioInput(true)),
			$this->l->t('Failed to save the portfolio'), Http::STATUS_CREATED
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 30, period: 60)]
	public function update(int $id): DataResponse {
		return $this->answer(
			fn () => $this->service->updatePortfolio($id, $this->user(), $this->portfolioInput(false)),
			$this->l->t('Failed to save the portfolio')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 20, period: 60)]
	public function destroy(int $id): DataResponse {
		return $this->answer(function () use ($id): array {
			$this->service->deletePortfolio($id, $this->user());
			return ['status' => 'success'];
		}, $this->l->t('Failed to delete the portfolio'));
	}

	// ==================== Securities and prices ====================

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function createSecurity(int $id): DataResponse {
		return $this->answer(
			fn () => $this->service->createSecurity($id, $this->user(), $this->securityInput()),
			$this->l->t('Failed to save the security'), Http::STATUS_CREATED
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function updateSecurity(int $securityId): DataResponse {
		return $this->answer(
			fn () => $this->service->updateSecurity($securityId, $this->user(), $this->securityInput()),
			$this->l->t('Failed to save the security')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function destroySecurity(int $securityId): DataResponse {
		return $this->answer(function () use ($securityId): array {
			$this->service->deleteSecurity($securityId, $this->user());
			return ['status' => 'success'];
		}, $this->l->t('Failed to delete the security'));
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 120, period: 60)]
	public function savePrice(int $securityId): DataResponse {
		return $this->answer(fn () => $this->service->savePrice(
			$securityId, $this->user(), $this->text('date') ?? '', $this->request->getParam('price')
		), $this->l->t('Failed to save the price'));
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 120, period: 60)]
	public function destroyPrice(int $priceId): DataResponse {
		return $this->answer(function () use ($priceId): array {
			$this->service->deletePrice($priceId, $this->user());
			return ['status' => 'success'];
		}, $this->l->t('Failed to delete the price'));
	}

	// ==================== Transactions ====================

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function createTransaction(int $id): DataResponse {
		return $this->answer(
			fn () => $this->service->saveTransaction($id, null, $this->user(), $this->transactionInput()),
			$this->l->t('Failed to save the transaction'), Http::STATUS_CREATED
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function updateTransaction(int $id, int $entryId): DataResponse {
		return $this->answer(
			fn () => $this->service->saveTransaction($id, $entryId, $this->user(), $this->transactionInput()),
			$this->l->t('Failed to save the transaction')
		);
	}

	/**
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 60, period: 60)]
	public function destroyTransaction(int $entryId): DataResponse {
		return $this->answer(function () use ($entryId): array {
			$this->service->deleteTransaction($entryId, $this->user());
			return ['status' => 'success'];
		}, $this->l->t('Failed to delete the transaction'));
	}

	/**
	 * Rows in the cash account that could be the cash side of the
	 * transaction being typed in. A POST for its fields; it changes nothing.
	 *
	 * @NoAdminRequired
	 */
	#[UserRateLimit(limit: 120, period: 60)]
	public function cashCandidates(int $id): DataResponse {
		return $this->answer(
			fn () => $this->service->offerCashRows($id, $this->user(), $this->transactionInput()),
			$this->l->t('Failed to load the account\'s transactions')
		);
	}

	// ==================== Input and answers ====================

	private function user(): string {
		if ($this->userId === null || $this->userId === '') {
			throw new \RuntimeException('User not authenticated');
		}
		return $this->userId;
	}

	/**
	 * Run $work and turn what it throws into an answer: a refusal the user
	 * can act on keeps its message, anything else gets $failure.
	 */
	private function answer(callable $work, string $failure, int $status = Http::STATUS_OK): DataResponse {
		try {
			return new DataResponse($work(), $status);
		} catch (\InvalidArgumentException $e) {
			return $this->handleValidationError($e);
		} catch (DoesNotExistException $e) {
			return $this->handleError($e, $this->l->t('This no longer exists. Reload the page'), Http::STATUS_NOT_FOUND);
		} catch (\Exception $e) {
			return $this->handleError($e, $failure);
		}
	}

	/** A text parameter, trimmed; null when empty or missing */
	private function text(string $key): ?string {
		$value = $this->request->getParam($key);
		$value = is_scalar($value) ? trim((string)$value) : '';
		return $value !== '' ? $value : null;
	}

	private function name(): string {
		$check = $this->validationService->validateName($this->text('name'), true);
		if (!$check['valid']) {
			throw new \InvalidArgumentException($check['error']);
		}
		return $check['sanitized'];
	}

	private function notes(): ?string {
		$check = $this->validationService->validateNotes($this->text('notes'));
		if (!$check['valid']) {
			throw new \InvalidArgumentException($check['error']);
		}
		return $check['sanitized'];
	}

	/**
	 * @return array<string, mixed> for InvestmentService::createPortfolio()
	 */
	private function portfolioInput(bool $new): array {
		$sent = $this->request->getParams();
		$data = [];
		if ($new || array_key_exists('name', $sent)) {
			$data['name'] = $this->name();
		}
		if ($new || array_key_exists('currency', $sent)) {
			$currency = Currency::tryFromString((string)$this->text('currency'));
			if ($currency === null) {
				throw new \InvalidArgumentException($this->l->t('Choose a currency'));
			}
			$data['currency'] = $currency->value;
		}
		if (array_key_exists('notes', $sent)) {
			$data['notes'] = $this->notes();
		}
		if (array_key_exists('inNetWorth', $sent)) {
			$data['inNetWorth'] = filter_var($sent['inNetWorth'], FILTER_VALIDATE_BOOLEAN);
		}
		if (array_key_exists('accountId', $sent)) {
			$account = $this->text('accountId');
			$data['accountId'] = $account !== null && ctype_digit($account) ? (int)$account : null;
		}
		return $data;
	}

	/**
	 * @return array{name: string, isin: ?string, ticker: ?string, exchange: ?string}
	 */
	private function securityInput(): array {
		$data = ['name' => $this->name(), 'isin' => $this->text('isin'), 'ticker' => $this->text('ticker'), 'exchange' => $this->text('exchange')];
		foreach (['ticker' => [$this->l->t('Ticker'), self::MAX_TICKER], 'exchange' => [$this->l->t('Exchange'), self::MAX_EXCHANGE]] as $key => [$label, $max]) {
			$check = $this->validationService->validateStringLength($data[$key], $label, $max, 0, false);
			if (!$check['valid']) {
				throw new \InvalidArgumentException($check['error']);
			}
			$data[$key] = $check['sanitized'];
		}
		return $data;
	}

	/**
	 * @return array<string, mixed> for InvestmentService::saveTransaction()
	 */
	private function transactionInput(): array {
		$keys = ['type', 'date', 'securityId', 'quantity', 'price', 'fees', 'tax', 'amount', 'ratioNew', 'ratioOld', 'cash', 'cashTransactionId'];
		$data = ['notes' => $this->notes()];
		foreach ($keys as $key) {
			$value = $this->request->getParam($key);
			if (is_scalar($value)) {
				$data[$key] = $value;
			}
		}
		return $data;
	}
}
