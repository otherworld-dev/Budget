<?php

declare(strict_types=1);

namespace OCA\Budget\Service\Investment;

use OCA\Budget\Db\InvestmentPortfolio;
use OCA\Budget\Db\InvestmentPortfolioMapper;
use OCA\Budget\Db\InvestmentPrice;
use OCA\Budget\Db\InvestmentPriceMapper;
use OCA\Budget\Db\InvestmentSecurity;
use OCA\Budget\Db\InvestmentSecurityMapper;
use OCA\Budget\Db\InvestmentTransaction;
use OCA\Budget\Db\InvestmentTransactionMapper;
use OCA\Budget\Db\TransactionMapper;
use OCA\Budget\Enum\Currency;
use OCA\Budget\Service\CurrencyConversionService;
use OCA\Budget\Service\UserClock;
use OCP\AppFramework\Db\DoesNotExistException;
use OCP\IDBConnection;
use OCP\IL10N;

/**
 * Securities portfolios (#500): what is held in them, what it cost, what it
 * is worth. Private to their owner, as assets and pensions are.
 *
 * Every figure is worked out from the history by LotCalculator when asked
 * for. Prices and amounts are in the portfolio's currency; only the totals
 * over several portfolios are converted, at today's rate.
 *
 * Refusals the user can act on are InvalidArgumentExceptions whose message
 * is ready to show.
 */
class InvestmentService {
	/** The largest number a quantity, price or amount box takes */
	private const MAX_NUMBER = '999999999999';

	/** Points in the value chart; a longer history is thinned to this */
	private const MAX_POINTS = 400;

	public function __construct(
		private InvestmentPortfolioMapper $portfolioMapper,
		private InvestmentSecurityMapper $securityMapper,
		private InvestmentTransactionMapper $investmentMapper,
		private InvestmentPriceMapper $priceMapper,
		private InvestmentCashService $cashService,
		private TransactionMapper $transactionMapper,
		private CurrencyConversionService $conversionService,
		private UserClock $userClock,
		private IDBConnection $db,
		private IL10N $l,
	) {
	}

	// ==================== Portfolios ====================

	/**
	 * The user's portfolios with their totals, without lots or history.
	 *
	 * @return list<array<string, mixed>>
	 */
	public function findAll(string $userId): array {
		$portfolios = $this->portfolioMapper->findAll($userId);
		if ($portfolios === []) {
			return [];
		}
		$securities = self::groupBy($this->securityMapper->findAll($userId), 'getPortfolioId');
		$entries = self::groupBy($this->investmentMapper->findAll($userId), 'getPortfolioId');
		$prices = self::groupBy($this->priceMapper->findAll($userId), 'getSecurityId');
		$today = $this->userClock->today($userId);

		$list = [];
		foreach ($portfolios as $portfolio) {
			$id = $portfolio->getId();
			$view = $this->workOut($portfolio, $securities[$id] ?? [], $entries[$id] ?? [], $prices, $today);
			$list[] = $portfolio->jsonSerialize() + $view['totals'];
		}
		return $list;
	}

	/**
	 * One portfolio with everything its page shows.
	 *
	 * @return array<string, mixed>
	 * @throws DoesNotExistException
	 */
	public function get(int $id, string $userId): array {
		$portfolio = $this->portfolioMapper->find($id, $userId);
		$securities = $this->securityMapper->findByPortfolio($id, $userId);
		$entries = $this->investmentMapper->findByPortfolio($id, $userId);
		$prices = [];
		foreach ($securities as $security) {
			$prices[$security->getId()] = $this->priceMapper->findBySecurity($security->getId(), $userId);
		}
		$today = $this->userClock->today($userId);
		$view = $this->workOut($portfolio, $securities, $entries, $prices, $today);
		$decimals = Currency::decimalsFor($portfolio->getCurrency());

		return $portfolio->jsonSerialize() + $view['totals'] + [
			'holdings' => $view['holdings'],
			'transactions' => array_map(fn (InvestmentTransaction $entry) => $this->describeEntry($entry, $decimals), array_reverse($entries)),
			'history' => $this->history($view['results'], $prices, $entries, $today, $decimals),
		];
	}

	/**
	 * @param array<string, mixed> $data
	 */
	public function createPortfolio(string $userId, array $data): InvestmentPortfolio {
		$portfolio = new InvestmentPortfolio();
		$portfolio->setUserId($userId);
		$portfolio->setCreatedAt(date('Y-m-d H:i:s'));
		$portfolio->setCurrency($data['currency']);
		$portfolio->setInNetWorth(true);
		$this->applyPortfolio($portfolio, $userId, $data);
		return $this->portfolioMapper->insert($portfolio);
	}

	/**
	 * @param array<string, mixed> $data only the given keys change
	 * @throws DoesNotExistException
	 */
	public function updatePortfolio(int $id, string $userId, array $data): InvestmentPortfolio {
		$portfolio = $this->portfolioMapper->find($id, $userId);
		if (isset($data['currency']) && $data['currency'] !== $portfolio->getCurrency()) {
			// Its prices and trades are numbers in the old currency
			if ($this->investmentMapper->findByPortfolio($id, $userId) !== [] || $this->hasPrices($id, $userId)) {
				throw new \InvalidArgumentException($this->l->t('The currency cannot change once the portfolio has transactions or prices'));
			}
			$portfolio->setCurrency($data['currency']);
		}
		$this->applyPortfolio($portfolio, $userId, $data);
		return $this->portfolioMapper->update($portfolio);
	}

	/**
	 * @param array<string, mixed> $data
	 */
	private function applyPortfolio(InvestmentPortfolio $portfolio, string $userId, array $data): void {
		if (array_key_exists('name', $data)) {
			$portfolio->setName($data['name']);
		}
		if (array_key_exists('notes', $data)) {
			$portfolio->setNotes($data['notes']);
		}
		if (array_key_exists('inNetWorth', $data)) {
			$portfolio->setInNetWorth((bool)$data['inNetWorth']);
		}
		$accountId = array_key_exists('accountId', $data) ? $data['accountId'] : $portfolio->getAccountId();
		if ($accountId !== null && ($accountId !== $portfolio->getAccountId() || isset($data['currency']))) {
			$this->cashService->requireAccount($accountId, $userId, $portfolio->getCurrency());
		}
		$portfolio->setAccountId($accountId);
		$portfolio->setUpdatedAt(date('Y-m-d H:i:s'));
	}

	private function hasPrices(int $portfolioId, string $userId): bool {
		foreach ($this->securityMapper->findByPortfolio($portfolioId, $userId) as $security) {
			if ($this->priceMapper->findBySecurity($security->getId(), $userId) !== []) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Delete a portfolio with its securities, prices and history. The cash
	 * transactions stay in their accounts.
	 *
	 * @throws DoesNotExistException
	 */
	public function deletePortfolio(int $id, string $userId): void {
		$portfolio = $this->portfolioMapper->find($id, $userId);
		$this->atomically(function () use ($portfolio, $id, $userId): void {
			$this->cashService->detachAll($this->investmentMapper->findByPortfolio($id, $userId));
			foreach ($this->securityMapper->findByPortfolio($id, $userId) as $security) {
				$this->priceMapper->deleteBySecurity($security->getId(), $userId);
			}
			$this->investmentMapper->deleteByPortfolio($id, $userId);
			$this->securityMapper->deleteByPortfolio($id, $userId);
			$this->portfolioMapper->delete($portfolio);
		});
	}

	// ==================== Securities ====================

	/**
	 * @param array{name: string, isin: ?string, ticker: ?string, exchange: ?string} $data
	 * @throws DoesNotExistException
	 */
	public function createSecurity(int $portfolioId, string $userId, array $data): InvestmentSecurity {
		$this->portfolioMapper->find($portfolioId, $userId);
		$security = new InvestmentSecurity();
		$security->setUserId($userId);
		$security->setPortfolioId($portfolioId);
		$security->setCreatedAt(date('Y-m-d H:i:s'));
		$this->applySecurity($security, $userId, $data);
		return $this->securityMapper->insert($security);
	}

	/**
	 * @param array{name: string, isin: ?string, ticker: ?string, exchange: ?string} $data
	 * @throws DoesNotExistException
	 */
	public function updateSecurity(int $id, string $userId, array $data): InvestmentSecurity {
		$security = $this->securityMapper->find($id, $userId);
		$this->applySecurity($security, $userId, $data);
		return $this->securityMapper->update($security);
	}

	/**
	 * @param array{name: string, isin: ?string, ticker: ?string, exchange: ?string} $data
	 */
	private function applySecurity(InvestmentSecurity $security, string $userId, array $data): void {
		$isin = $data['isin'] !== null ? Isin::normalise($data['isin']) : '';
		if ($isin !== '') {
			if (!Isin::isValid($isin)) {
				throw new \InvalidArgumentException($this->l->t('%1$s is not a valid ISIN. Check it for a typing mistake', [$isin]));
			}
			foreach ($this->securityMapper->findByPortfolio($security->getPortfolioId(), $userId) as $other) {
				if ($other->getIsin() === $isin && $other->getId() !== $security->getId()) {
					throw new \InvalidArgumentException($this->l->t('This portfolio already has a security with that ISIN: %1$s', [$other->getName()]));
				}
			}
		}
		$security->setName($data['name']);
		$security->setIsin($isin !== '' ? $isin : null);
		$security->setTicker($data['ticker']);
		$security->setExchange($data['exchange']);
		$security->setUpdatedAt(date('Y-m-d H:i:s'));
	}

	/**
	 * Only a security nothing was ever recorded for can go; its prices go
	 * with it.
	 *
	 * @throws DoesNotExistException
	 */
	public function deleteSecurity(int $id, string $userId): void {
		$security = $this->securityMapper->find($id, $userId);
		foreach ($this->investmentMapper->findByPortfolio($security->getPortfolioId(), $userId) as $entry) {
			if ($entry->getSecurityId() === $id) {
				throw new \InvalidArgumentException($this->l->t('This security has transactions. Delete those first'));
			}
		}
		$this->atomically(function () use ($security, $id, $userId): void {
			$this->priceMapper->deleteBySecurity($id, $userId);
			$this->securityMapper->delete($security);
		});
	}

	// ==================== Prices ====================

	/**
	 * Record a price for a day. A second one for the same day replaces it.
	 *
	 * @throws DoesNotExistException
	 */
	public function savePrice(int $securityId, string $userId, string $date, mixed $price): InvestmentPrice {
		$this->securityMapper->find($securityId, $userId);
		$this->refuseFuture($date, $userId);
		$price = $this->number($price, $this->l->t('Price'), LotCalculator::UNIT_SCALE, true);
		foreach ($this->priceMapper->findBySecurity($securityId, $userId) as $existing) {
			if (substr((string)$existing->getDate(), 0, 10) === $date) {
				$existing->setPrice($price);
				return $this->priceMapper->update($existing);
			}
		}
		$entity = new InvestmentPrice();
		$entity->setUserId($userId);
		$entity->setSecurityId($securityId);
		$entity->setDate($date);
		$entity->setPrice($price);
		$entity->setCreatedAt(date('Y-m-d H:i:s'));
		return $this->priceMapper->insert($entity);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function deletePrice(int $id, string $userId): void {
		$this->priceMapper->delete($this->priceMapper->find($id, $userId));
	}

	// ==================== Transactions ====================

	/**
	 * Create ($id null) or change a portfolio transaction, and its cash side
	 * with it. Its type is fixed once created.
	 *
	 * @param array<string, mixed> $data type, date, securityId, quantity, price,
	 *                                   fees, tax, amount, ratioNew, ratioOld, notes; cash (a mode of
	 *                                   InvestmentCashService) and cashTransactionId
	 * @throws DoesNotExistException
	 * @throws \InvalidArgumentException when it can't be saved, a sale of more
	 *                                   than was held among the reasons
	 */
	public function saveTransaction(int $portfolioId, ?int $id, string $userId, array $data): InvestmentTransaction {
		$portfolio = $this->portfolioMapper->find($portfolioId, $userId);
		$history = $this->investmentMapper->findByPortfolio($portfolioId, $userId);
		if ($id === null) {
			$entry = new InvestmentTransaction();
			$entry->setUserId($userId);
			$entry->setPortfolioId($portfolioId);
			$entry->setType((string)($data['type'] ?? ''));
			$entry->setCreatedAt(date('Y-m-d H:i:s'));
			$oldSecurityId = null;
		} else {
			$entry = $this->investmentMapper->find($id, $userId);
			if ($entry->getPortfolioId() !== $portfolioId) {
				throw new DoesNotExistException("Transaction {$id} is not in portfolio {$portfolioId}");
			}
			$oldSecurityId = $entry->getSecurityId();
		}
		$security = $this->applyEntry($entry, $portfolio, $userId, $data);

		$cash = (string)($data['cash'] ?? ($id === null ? InvestmentCashService::NONE : InvestmentCashService::KEEP));
		if (!in_array($cash, InvestmentCashService::MODES, true)) {
			throw new \InvalidArgumentException($this->l->t('Unknown choice for the cash transaction'));
		}
		$cashRowId = isset($data['cashTransactionId']) && is_numeric($data['cashTransactionId']) ? (int)$data['cashTransactionId'] : null;

		// The whole history as it would be, before anything is written: a
		// changed buy can leave a later sale short. A new entry has no id
		// yet, and is the last one entered on its day.
		$after = array_values(array_filter($history, static fn (InvestmentTransaction $other) => $id === null || $other->getId() !== $id));
		$after[] = $entry;
		$this->refuseOversold($portfolio, $after, array_unique([$oldSecurityId, $entry->getSecurityId()]), $userId);

		$this->atomically(function () use ($portfolio, $entry, $security, $cash, $cashRowId, $id, $userId): void {
			if ($id === null) {
				$this->investmentMapper->insert($entry);
			} else {
				$this->investmentMapper->update($entry);
			}
			if ($id !== null || $cash !== InvestmentCashService::NONE) {
				$this->cashService->sync($portfolio, $entry, $security?->getName() ?? $portfolio->getName(), $cash, $cashRowId, $userId);
			}
		});
		return $entry;
	}

	/**
	 * @throws DoesNotExistException
	 * @throws \InvalidArgumentException when a sale needs the shares it bought
	 */
	public function deleteTransaction(int $id, string $userId): void {
		$entry = $this->investmentMapper->find($id, $userId);
		$portfolio = $this->portfolioMapper->find($entry->getPortfolioId(), $userId);
		$after = array_values(array_filter(
			$this->investmentMapper->findByPortfolio($portfolio->getId(), $userId),
			static fn (InvestmentTransaction $other) => $other->getId() !== $id
		));
		$this->refuseOversold($portfolio, $after, [$entry->getSecurityId()], $userId);

		$this->atomically(function () use ($entry, $userId): void {
			$this->cashService->remove($entry, $userId);
			$this->investmentMapper->delete($entry);
		});
	}

	/**
	 * Rows in the linked account that could be the cash side of a
	 * transaction as typed into the dialog.
	 *
	 * @param array<string, mixed> $data as in saveTransaction()
	 * @return list<array{id: int, date: string, description: string, vendor: ?string, amount: string}>
	 * @throws DoesNotExistException
	 */
	public function offerCashRows(int $portfolioId, string $userId, array $data): array {
		$portfolio = $this->portfolioMapper->find($portfolioId, $userId);
		$entry = new InvestmentTransaction();
		$entry->setType((string)($data['type'] ?? ''));
		// Which security it is doesn't matter, and it may not be added yet
		unset($data['securityId']);
		$this->applyEntry($entry, $portfolio, $userId, $data, false);
		$effect = LotCalculator::cashEffect($entry->jsonSerialize(), Currency::decimalsFor($portfolio->getCurrency()));
		return $this->cashService->offerRows($portfolio, $effect, $entry->getDate(), $userId);
	}

	/**
	 * Check what was typed and put it on the entry, clearing what its type
	 * doesn't use.
	 *
	 * @param array<string, mixed> $data
	 */
	private function applyEntry(InvestmentTransaction $entry, InvestmentPortfolio $portfolio, string $userId, array $data, bool $needsSecurity = true): ?InvestmentSecurity {
		$type = $entry->getType();
		if (!in_array($type, InvestmentTransaction::TYPES, true)) {
			throw new \InvalidArgumentException($this->l->t('Unknown type of transaction'));
		}
		$date = (string)($data['date'] ?? '');
		$this->refuseFuture($date, $userId);
		$entry->setDate($date);

		$securityId = isset($data['securityId']) && is_numeric($data['securityId']) ? (int)$data['securityId'] : null;
		$security = null;
		if ($securityId !== null) {
			$security = $this->securityMapper->find($securityId, $userId);
			if ($security->getPortfolioId() !== $portfolio->getId()) {
				throw new DoesNotExistException("Security {$securityId} is not in portfolio {$portfolio->getId()}");
			}
		} elseif ($needsSecurity && $type !== InvestmentTransaction::TYPE_FEE) {
			throw new \InvalidArgumentException($this->l->t('Choose a security'));
		}
		$entry->setSecurityId($securityId);

		$money = Currency::decimalsFor($portfolio->getCurrency());
		$units = LotCalculator::UNIT_SCALE;
		$isTrade = $entry->movesMoney();
		$isDividend = $type === InvestmentTransaction::TYPE_DIVIDEND;
		$isSplit = $type === InvestmentTransaction::TYPE_SPLIT;
		$hasAmount = $isDividend || $type === InvestmentTransaction::TYPE_FEE;

		$entry->setQuantity($isTrade ? $this->number($data['quantity'] ?? null, $this->l->t('Quantity'), $units, true) : null);
		$entry->setPrice($isTrade ? $this->number($data['price'] ?? null, $this->l->t('Price'), $units, false) : null);
		$entry->setFees($isTrade ? $this->number($data['fees'] ?? '0', $this->l->t('Fees'), $money, false) : null);
		$entry->setTax($isTrade || $isDividend ? $this->number($data['tax'] ?? '0', $this->l->t('Tax'), $money, false) : null);
		$entry->setAmount($hasAmount ? $this->number($data['amount'] ?? null, $this->l->t('Amount'), $money, true) : null);
		$entry->setRatioNew($isSplit ? $this->number($data['ratioNew'] ?? null, $this->l->t('Split ratio'), $units, true) : null);
		$entry->setRatioOld($isSplit ? $this->number($data['ratioOld'] ?? null, $this->l->t('Split ratio'), $units, true) : null);
		if ($isDividend && bccomp((string)$entry->getTax(), (string)$entry->getAmount(), $units) > 0) {
			throw new \InvalidArgumentException($this->l->t('The tax cannot be more than the dividend'));
		}

		$notes = trim((string)($data['notes'] ?? ''));
		$entry->setNotes($notes !== '' ? $notes : null);
		$entry->setUpdatedAt(date('Y-m-d H:i:s'));
		return $security;
	}

	/**
	 * A number from a request as a decimal string. JSON numbers are taken
	 * too, but the web UI sends what was typed, so no digit is lost.
	 */
	private function number(mixed $value, string $field, int $scale, bool $aboveZero): string {
		if (is_int($value) || is_float($value)) {
			$value = rtrim(rtrim(sprintf('%.10F', $value), '0'), '.');
		}
		$value = is_string($value) ? trim($value) : '';
		if ($value === '' && !$aboveZero) {
			$value = '0';
		}
		if (preg_match('/^(\d+(\.\d*)?|\.\d+)$/', $value) !== 1) {
			throw new \InvalidArgumentException($this->l->t('%1$s must be a number', [$field]));
		}
		$value = str_starts_with($value, '.') ? '0' . $value : rtrim($value, '.');
		$fraction = rtrim(substr((string)strstr($value, '.'), 1), '0');
		if (strlen($fraction) > $scale) {
			throw new \InvalidArgumentException($this->l->t('%1$s can have at most %2$s decimal places', [$field, (string)$scale]));
		}
		if ($aboveZero && bccomp($value, '0', LotCalculator::UNIT_SCALE) <= 0) {
			throw new \InvalidArgumentException($this->l->t('%1$s must be more than zero', [$field]));
		}
		if (bccomp($value, self::MAX_NUMBER, 0) > 0) {
			throw new \InvalidArgumentException($this->l->t('%1$s is too large', [$field]));
		}
		return LotCalculator::dec($value);
	}

	private function refuseFuture(string $date, string $userId): void {
		$parsed = \DateTimeImmutable::createFromFormat('!Y-m-d', $date);
		if ($parsed === false || $parsed->format('Y-m-d') !== $date) {
			throw new \InvalidArgumentException($this->l->t('%1$s must be in YYYY-MM-DD format', [$this->l->t('Date')]));
		}
		if ($this->userClock->isFutureDate($date, $userId)) {
			throw new \InvalidArgumentException($this->l->t('The date cannot be in the future'));
		}
	}

	/**
	 * Refuse a history in which a sale sells more than was held on its date.
	 *
	 * @param InvestmentTransaction[] $entries
	 * @param array<?int> $securityIds the securities whose history changes
	 */
	private function refuseOversold(InvestmentPortfolio $portfolio, array $entries, array $securityIds, string $userId): void {
		$decimals = Currency::decimalsFor($portfolio->getCurrency());
		foreach ($securityIds as $securityId) {
			if ($securityId === null) {
				continue;
			}
			$own = array_filter($entries, static fn (InvestmentTransaction $entry) => $entry->getSecurityId() === $securityId);
			try {
				LotCalculator::calculate(self::facts($own), $decimals);
			} catch (OversoldException $e) {
				$name = $this->securityMapper->find($securityId, $userId)->getName();
				// TRANSLATORS: %1$s a date, %2$s and %4$s numbers of shares, %3$s the security's name
				throw new \InvalidArgumentException($this->l->t('On %1$s you held %2$s of %3$s, so the sale of %4$s that day would not be covered', [
					$e->date, self::trimZeros($e->held), $name, self::trimZeros($e->wanted),
				]), 0, $e);
			}
		}
	}

	// ==================== Working it out ====================

	/**
	 * @param InvestmentSecurity[] $securities
	 * @param InvestmentTransaction[] $entries
	 * @param array<int, InvestmentPrice[]> $prices by security
	 * @return array{totals: array<string, mixed>, holdings: list<array<string, mixed>>, results: array<int, array<string, mixed>>}
	 */
	private function workOut(InvestmentPortfolio $portfolio, array $securities, array $entries, array $prices, string $today): array {
		$decimals = Currency::decimalsFor($portfolio->getCurrency());
		$zero = LotCalculator::dec('0', $decimals);
		$totals = array_fill_keys(['value', 'cost', 'unrealisedGain', 'realisedGain', 'dividends', 'fees', 'tax', 'totalReturn'], $zero);
		$unpriced = $held = 0;
		$holdings = $results = [];

		foreach ($entries as $entry) {
			// Fees on the whole portfolio belong to no security
			if ($entry->getSecurityId() === null && $entry->getType() === InvestmentTransaction::TYPE_FEE) {
				$totals['fees'] = bcadd($totals['fees'], LotCalculator::dec($entry->getAmount(), $decimals), $decimals);
			}
		}

		foreach ($securities as $security) {
			$own = array_filter($entries, static fn (InvestmentTransaction $entry) => $entry->getSecurityId() === $security->getId());
			$result = LotCalculator::calculate(self::facts($own), $decimals, false);
			$results[$security->getId()] = $result;
			$history = self::priceFacts($prices[$security->getId()] ?? []);
			$now = LotCalculator::valueOn($result, $history, [$today], $decimals)[$today];
			$isHeld = bccomp($result['quantity'], '0', LotCalculator::UNIT_SCALE) > 0;
			$held += $isHeld ? 1 : 0;
			$unpriced += $isHeld && !$now['priced'] ? 1 : 0;

			$holding = $security->jsonSerialize() + [
				'quantity' => $result['quantity'],
				'cost' => $result['cost'],
				'averagePrice' => $result['averagePrice'],
				'price' => $now['price'],
				'priceDate' => $now['priceDate'],
				'priced' => $now['priced'],
				'value' => $now['value'],
				'unrealisedGain' => bcsub($now['value'], $result['cost'], $decimals),
				'realisedGain' => $result['realisedGain'],
				'dividends' => $result['dividends'],
				'fees' => $result['fees'],
				'tax' => $result['tax'],
				'lots' => $result['lots'],
				'sales' => array_reverse($result['sales']),
				'prices' => array_map(static fn (InvestmentPrice $price) => [
					'id' => $price->getId(),
					'date' => substr((string)$price->getDate(), 0, 10),
					'price' => LotCalculator::dec($price->getPrice()),
				], array_reverse($prices[$security->getId()] ?? [])),
			];
			$holding['totalReturn'] = self::totalReturn($holding, $decimals);
			$holdings[] = $holding;
			foreach (['value', 'cost', 'unrealisedGain', 'realisedGain', 'dividends', 'fees', 'tax'] as $key) {
				$totals[$key] = bcadd($totals[$key], $holding[$key], $decimals);
			}
		}
		$totals['totalReturn'] = self::totalReturn($totals, $decimals);

		return [
			'totals' => $totals + ['securityCount' => $held, 'unpricedCount' => $unpriced],
			'holdings' => $holdings,
			'results' => $results,
		];
	}

	/**
	 * Everything the money has earned: gains on what is held and what was
	 * sold, plus dividends, less fees charged apart from a trade and tax
	 * withheld from sales and dividends. (Fees on trades are in the gains.)
	 *
	 * @param array<string, mixed> $figures
	 */
	private static function totalReturn(array $figures, int $decimals): string {
		$sum = bcadd(bcadd($figures['unrealisedGain'], $figures['realisedGain'], $decimals), $figures['dividends'], $decimals);
		return bcsub(bcsub($sum, $figures['fees'], $decimals), $figures['tax'], $decimals);
	}

	/**
	 * The portfolio's value and cost on every day something changed, and
	 * today.
	 *
	 * @param array<int, array<string, mixed>> $results by security
	 * @param array<int, InvestmentPrice[]> $prices by security
	 * @param InvestmentTransaction[] $entries
	 * @return list<array{date: string, value: string, cost: string}>
	 */
	private function history(array $results, array $prices, array $entries, string $today, int $decimals): array {
		$days = [$today => true];
		$first = null;
		foreach ($entries as $entry) {
			if ($entry->movesMoney() || $entry->getType() === InvestmentTransaction::TYPE_SPLIT) {
				$day = substr((string)$entry->getDate(), 0, 10);
				$days[$day] = true;
				$first = $first === null ? $day : min($first, $day);
			}
		}
		if ($first === null) {
			return [];
		}
		foreach ($results as $securityId => $_) {
			foreach ($prices[$securityId] ?? [] as $price) {
				$days[substr((string)$price->getDate(), 0, 10)] = true;
			}
		}
		$dates = array_values(array_filter(array_map('strval', array_keys($days)), static fn (string $day) => $day >= $first && $day <= $today));
		sort($dates);
		if (count($dates) > self::MAX_POINTS) {
			$step = (count($dates) - 1) / (self::MAX_POINTS - 1);
			$dates = array_values(array_unique(array_map(static fn (int $i) => $dates[(int)round($i * $step)], range(0, self::MAX_POINTS - 1))));
		}

		$zero = LotCalculator::dec('0', $decimals);
		$sums = array_fill_keys($dates, ['value' => $zero, 'cost' => $zero]);
		foreach ($results as $securityId => $result) {
			foreach (LotCalculator::valueOn($result, self::priceFacts($prices[$securityId] ?? []), $dates, $decimals) as $date => $point) {
				$sums[$date]['value'] = bcadd($sums[$date]['value'], $point['value'], $decimals);
				$sums[$date]['cost'] = bcadd($sums[$date]['cost'], $point['cost'], $decimals);
			}
		}
		return array_map(static fn (string $date) => ['date' => $date] + $sums[$date], $dates);
	}

	/**
	 * An entry for the portfolio's page, with what is known of its cash.
	 *
	 * @return array<string, mixed>
	 */
	private function describeEntry(InvestmentTransaction $entry, int $decimals): array {
		$fact = $entry->jsonSerialize();
		foreach (['quantity', 'price', 'ratioNew', 'ratioOld'] as $key) {
			$fact[$key] = $fact[$key] === null ? null : LotCalculator::dec($fact[$key]);
		}
		foreach (['fees', 'tax', 'amount'] as $key) {
			$fact[$key] = $fact[$key] === null ? null : LotCalculator::dec($fact[$key], $decimals);
		}
		$fact['date'] = substr((string)$fact['date'], 0, 10);
		$fact['cashEffect'] = LotCalculator::cashEffect($fact, $decimals);
		$row = $entry->getTransactionId() !== null ? $this->transactionMapper->findById($entry->getTransactionId()) : null;
		$fact['cashReconciled'] = $row !== null && (bool)$row->getReconciled();
		return $fact;
	}

	// ==================== Net worth and the dashboard ====================

	/**
	 * Totals over the user's portfolios in their base currency, at today's
	 * rate. totalInvestmentWorth is the net worth share: only portfolios
	 * marked to count there.
	 *
	 * @return array{totalInvestmentWorth: float, totalValue: float, totalCost: float, totalUnrealisedGain: float, totalReturn: float, portfolioCount: int, unpricedCount: int, baseCurrency: string, portfolios: list<array<string, mixed>>, unconvertedCurrencies: string[]}
	 */
	public function getSummary(string $userId): array {
		$baseCurrency = $this->conversionService->getBaseCurrency($userId);
		$sums = ['totalInvestmentWorth' => '0', 'totalValue' => '0', 'totalCost' => '0', 'totalUnrealisedGain' => '0', 'totalReturn' => '0'];
		$unconverted = [];
		$unpriced = 0;
		$brief = [];
		$portfolios = $this->findAll($userId);

		foreach ($portfolios as $portfolio) {
			$currency = (string)$portfolio['currency'];
			$unpriced += $portfolio['unpricedCount'];
			$brief[] = array_intersect_key($portfolio, array_flip(['id', 'name', 'currency', 'value', 'cost', 'unrealisedGain', 'totalReturn', 'unpricedCount', 'inNetWorth']));
			$foreign = strtoupper($currency) !== strtoupper($baseCurrency);
			// As for assets: a currency with no rate stays out of the total and is named
			if ($foreign && !$this->conversionService->canConvert($currency, $userId)) {
				$unconverted[$currency] = true;
				continue;
			}
			$inBase = fn (string $amount): string => $foreign
				? LotCalculator::dec($this->conversionService->convertToBaseFloat($amount, $currency, $userId))
				: $amount;
			$value = $inBase($portfolio['value']);
			$sums['totalValue'] = bcadd($sums['totalValue'], $value, 8);
			$sums['totalCost'] = bcadd($sums['totalCost'], $inBase($portfolio['cost']), 8);
			$sums['totalUnrealisedGain'] = bcadd($sums['totalUnrealisedGain'], $inBase($portfolio['unrealisedGain']), 8);
			$sums['totalReturn'] = bcadd($sums['totalReturn'], $inBase($portfolio['totalReturn']), 8);
			if ($portfolio['inNetWorth']) {
				$sums['totalInvestmentWorth'] = bcadd($sums['totalInvestmentWorth'], $value, 8);
			}
		}

		$decimals = Currency::decimalsFor($baseCurrency);
		return array_map(static fn (string $sum) => (float)LotCalculator::dec($sum, $decimals), $sums) + [
			'portfolioCount' => count($portfolios),
			'unpricedCount' => $unpriced,
			'baseCurrency' => $baseCurrency,
			'portfolios' => $brief,
			'unconvertedCurrencies' => array_map('strval', array_keys($unconverted)),
		];
	}

	// ==================== Helpers ====================

	private function atomically(callable $work): void {
		$this->db->beginTransaction();
		try {
			$work();
			$this->db->commit();
		} catch (\Throwable $e) {
			$this->db->rollBack();
			throw $e;
		}
	}

	/**
	 * Entries as LotCalculator reads them. One not saved yet has no id and
	 * sorts last on its day.
	 *
	 * @param InvestmentTransaction[] $entries
	 * @return list<array<string, mixed>>
	 */
	private static function facts(array $entries): array {
		return array_values(array_map(static fn (InvestmentTransaction $entry) => [
			'id' => $entry->getId() ?? PHP_INT_MAX,
			'date' => substr((string)$entry->getDate(), 0, 10),
		] + $entry->jsonSerialize(), $entries));
	}

	/**
	 * @param InvestmentPrice[] $prices
	 * @return list<array{date: string, price: string}>
	 */
	private static function priceFacts(array $prices): array {
		return array_values(array_map(static fn (InvestmentPrice $price) => [
			'date' => substr((string)$price->getDate(), 0, 10),
			'price' => $price->getPrice(),
		], $prices));
	}

	/**
	 * @template T
	 * @param T[] $rows
	 * @return array<int, list<T>>
	 */
	private static function groupBy(array $rows, string $getter): array {
		$groups = [];
		foreach ($rows as $row) {
			$groups[(int)$row->$getter()][] = $row;
		}
		return $groups;
	}

	private static function trimZeros(string $number): string {
		return str_contains($number, '.') ? rtrim(rtrim($number, '0'), '.') : $number;
	}
}
