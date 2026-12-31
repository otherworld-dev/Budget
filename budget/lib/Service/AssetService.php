<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\Db\Asset;
use OCA\Budget\Db\AssetMapper;
use OCA\Budget\Db\AssetSnapshot;
use OCA\Budget\Db\AssetSnapshotMapper;
use OCP\AppFramework\Db\DoesNotExistException;

class AssetService {
	private AssetMapper $assetMapper;
	private AssetSnapshotMapper $snapshotMapper;
	private CurrencyConversionService $conversionService;

	public function __construct(
		AssetMapper $assetMapper,
		AssetSnapshotMapper $snapshotMapper,
		CurrencyConversionService $conversionService,
	) {
		$this->assetMapper = $assetMapper;
		$this->snapshotMapper = $snapshotMapper;
		$this->conversionService = $conversionService;
	}

	// =====================
	// Asset CRUD
	// =====================

	/**
	 * @return Asset[]
	 */
	public function findAll(string $userId): array {
		return $this->assetMapper->findAll($userId);
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function find(int $id, string $userId): Asset {
		return $this->assetMapper->find($id, $userId);
	}

	public function create(
		string $userId,
		string $name,
		string $type,
		?string $description = null,
		?string $currency = null,
		?float $currentValue = null,
		?float $purchasePrice = null,
		?string $purchaseDate = null,
		?float $annualChangeRate = null,
	): Asset {
		$asset = new Asset();
		$asset->setUserId($userId);
		$asset->setName($name);
		$asset->setType($type);
		$asset->setDescription($description);
		$asset->setCurrency($currency ?? 'USD');
		$asset->setCurrentValue($currentValue);
		$asset->setPurchasePrice($purchasePrice);
		$asset->setPurchaseDate($purchaseDate);
		$asset->setAnnualChangeRate($annualChangeRate);

		$now = date('Y-m-d H:i:s');
		$asset->setCreatedAt($now);
		$asset->setUpdatedAt($now);

		$asset = $this->assetMapper->insert($asset);

		// Create initial snapshot if value provided
		if ($currentValue !== null) {
			$this->createSnapshot($asset->getId(), $userId, $currentValue, date('Y-m-d'));
		}

		return $asset;
	}

	/**
	 * Null leaves a field as it is; a field named in $clear is emptied.
	 *
	 * @param string[] $clear description, currentValue, purchasePrice, purchaseDate, annualChangeRate
	 * @throws DoesNotExistException
	 */
	public function update(
		int $id,
		string $userId,
		?string $name = null,
		?string $type = null,
		?string $description = null,
		?string $currency = null,
		?float $currentValue = null,
		?float $purchasePrice = null,
		?string $purchaseDate = null,
		?float $annualChangeRate = null,
		array $clear = [],
	): Asset {
		$asset = $this->assetMapper->find($id, $userId);
		$oldValue = $asset->getCurrentValue();

		if ($name !== null) {
			$asset->setName($name);
		}
		if ($type !== null) {
			$asset->setType($type);
		}
		if ($description !== null) {
			$asset->setDescription($description);
		}
		if ($currency !== null) {
			$asset->setCurrency($currency);
		}
		if ($currentValue !== null) {
			$asset->setCurrentValue($currentValue);
		}
		if ($purchasePrice !== null) {
			$asset->setPurchasePrice($purchasePrice);
		}
		if ($purchaseDate !== null) {
			$asset->setPurchaseDate($purchaseDate);
		}
		if ($annualChangeRate !== null) {
			$asset->setAnnualChangeRate($annualChangeRate);
		}

		if (in_array('description', $clear, true)) {
			$asset->setDescription(null);
		}
		if (in_array('currentValue', $clear, true)) {
			$asset->setCurrentValue(null);
		}
		if (in_array('purchasePrice', $clear, true)) {
			$asset->setPurchasePrice(null);
		}
		if (in_array('purchaseDate', $clear, true)) {
			$asset->setPurchaseDate(null);
		}
		if (in_array('annualChangeRate', $clear, true)) {
			$asset->setAnnualChangeRate(null);
		}

		$asset->setUpdatedAt(date('Y-m-d H:i:s'));
		$asset = $this->assetMapper->update($asset);

		// A value typed here is today's, as one on create() is. Without it in
		// the history, one entered later for an earlier day would replace it
		if ($currentValue !== null && ($oldValue === null || MoneyCalculator::compare($oldValue, $currentValue, 8) !== 0)) {
			$this->insertSnapshot($id, $userId, $currentValue, date('Y-m-d'));
		}

		return $asset;
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function delete(int $id, string $userId): void {
		$asset = $this->assetMapper->find($id, $userId);

		// Delete related snapshots first
		$this->snapshotMapper->deleteByAsset($id, $userId);

		$this->assetMapper->delete($asset);
	}

	// =====================
	// Snapshot Operations
	// =====================

	/**
	 * @return AssetSnapshot[]
	 */
	public function getSnapshots(int $assetId, string $userId): array {
		// Verify asset exists and belongs to user
		$this->assetMapper->find($assetId, $userId);
		return $this->snapshotMapper->findByAsset($assetId, $userId);
	}

	public function createSnapshot(
		int $assetId,
		string $userId,
		float $value,
		string $date,
	): AssetSnapshot {
		// Verify asset exists and belongs to user
		$asset = $this->assetMapper->find($assetId, $userId);

		$snapshot = $this->insertSnapshot($assetId, $userId, $value, $date);

		// The newest value is what the asset is worth now. One entered for an
		// earlier day only fills in its history
		if ($this->isLatestSnapshot($snapshot, $userId)) {
			$asset->setCurrentValue($value);
			$asset->setUpdatedAt(date('Y-m-d H:i:s'));
			$this->assetMapper->update($asset);
		}

		return $snapshot;
	}

	/**
	 * @throws DoesNotExistException
	 */
	public function deleteSnapshot(int $snapshotId, string $userId): void {
		$snapshot = $this->snapshotMapper->find($snapshotId, $userId);
		$asset = $this->assetMapper->find($snapshot->getAssetId(), $userId);
		// A current value typed into the asset itself since stays
		$isCurrent = $this->isLatestSnapshot($snapshot, $userId)
			&& $asset->getCurrentValue() !== null
			&& MoneyCalculator::compare($asset->getCurrentValue(), $snapshot->getValue(), 8) === 0;
		$this->snapshotMapper->delete($snapshot);

		if (!$isCurrent) {
			return;
		}
		try {
			$asset->setCurrentValue($this->snapshotMapper->findLatest($asset->getId(), $userId)->getValue());
		} catch (DoesNotExistException $e) {
			$asset->setCurrentValue(null);
		}
		$asset->setUpdatedAt(date('Y-m-d H:i:s'));
		$this->assetMapper->update($asset);
	}

	private function insertSnapshot(int $assetId, string $userId, float $value, string $date): AssetSnapshot {
		$snapshot = new AssetSnapshot();
		$snapshot->setUserId($userId);
		$snapshot->setAssetId($assetId);
		$snapshot->setValue($value);
		$snapshot->setDate($date);
		$snapshot->setCreatedAt(date('Y-m-d H:i:s'));

		return $this->snapshotMapper->insert($snapshot);
	}

	private function isLatestSnapshot(AssetSnapshot $snapshot, string $userId): bool {
		return $this->snapshotMapper->findLatest($snapshot->getAssetId(), $userId)->getId() === $snapshot->getId();
	}

	// =====================
	// Summary & Aggregates
	// =====================

	/**
	 * Get summary of all assets for a user.
	 * Values are converted to the user's base currency.
	 */
	public function getSummary(string $userId): array {
		$assets = $this->assetMapper->findAll($userId);
		$baseCurrency = $this->conversionService->getBaseCurrency($userId);

		$totalAssetWorth = 0.0;
		$assetsByType = [];
		$unconvertedCurrencies = [];

		foreach (Asset::VALID_TYPES as $type) {
			$assetsByType[$type] = ['count' => 0, 'value' => 0.0];
		}

		foreach ($assets as $asset) {
			$assetCurrency = $asset->getCurrency() ?: $baseCurrency;
			$value = $asset->getCurrentValue() ?? 0;

			// Skip assets whose currency cannot be converted to base
			if ($value != 0
				&& strtoupper($assetCurrency) !== strtoupper($baseCurrency)
				&& !$this->conversionService->canConvert($assetCurrency, $userId)
			) {
				$unconvertedCurrencies[$assetCurrency] = true;
				$type = $asset->getType();
				if (isset($assetsByType[$type])) {
					$assetsByType[$type]['count']++;
				}
				continue;
			}

			$convertedValue = $this->convertAmount($value, $assetCurrency, $baseCurrency, $userId);
			$totalAssetWorth += $convertedValue;

			$type = $asset->getType();
			if (isset($assetsByType[$type])) {
				$assetsByType[$type]['count']++;
				$assetsByType[$type]['value'] += $convertedValue;
			}
		}

		$result = [
			'totalAssetWorth' => round($totalAssetWorth, 2),
			'assetsByType' => $assetsByType,
			'assetCount' => count($assets),
			'baseCurrency' => $baseCurrency,
		];

		if (!empty($unconvertedCurrencies)) {
			$result['unconvertedCurrencies'] = array_keys($unconvertedCurrencies);
		}

		return $result;
	}

	/**
	 * Get aggregated asset portfolio value history.
	 *
	 * For each date in the range, computes the combined value of all assets
	 * in the user's base currency. Uses carry-forward: if an asset has no
	 * snapshot on a given date, its last known value is used.
	 *
	 * @return array{history: array, baseCurrency: string, change: array}
	 */
	public function getValueHistory(string $userId, int $days = 30): array {
		$baseCurrency = $this->conversionService->getBaseCurrency($userId);
		$endDate = date('Y-m-d');
		$startDate = date('Y-m-d', strtotime("-{$days} days"));

		$assets = $this->assetMapper->findAll($userId);
		if (empty($assets)) {
			return [
				'history' => [],
				'baseCurrency' => $baseCurrency,
				'change' => ['amount' => 0, 'percentage' => 0],
			];
		}

		// Build asset lookup: id -> Asset
		$assetMap = [];
		foreach ($assets as $asset) {
			$assetMap[$asset->getId()] = $asset;
		}

		// Get seed snapshots (latest before range start) and range snapshots
		$seedSnapshots = $this->snapshotMapper->findLatestBeforeDate($userId, $startDate);
		$rangeSnapshots = $this->snapshotMapper->findAllByUserInRange($userId, $startDate, $endDate);

		// Deduplicate seeds: keep only first per assetId (ordered asset_id ASC, date DESC)
		$currentValues = [];
		foreach ($seedSnapshots as $snap) {
			$aid = $snap->getAssetId();
			if (!isset($currentValues[$aid])) {
				$currentValues[$aid] = (float)$snap->getValue();
			}
		}

		// Build per-asset snapshot timeline: assetId -> [date -> value]
		$assetTimelines = [];
		foreach ($rangeSnapshots as $snap) {
			$aid = $snap->getAssetId();
			$assetTimelines[$aid][$snap->getDate()] = (float)$snap->getValue();
		}

		// Generate daily time series
		$history = [];
		$dateCursor = new \DateTime($startDate);
		$end = new \DateTime($endDate);

		while ($dateCursor <= $end) {
			$dateStr = $dateCursor->format('Y-m-d');
			$dayTotal = 0.0;

			foreach ($assetMap as $assetId => $asset) {
				// Update carry-forward if snapshot exists on this date
				if (isset($assetTimelines[$assetId][$dateStr])) {
					$currentValues[$assetId] = $assetTimelines[$assetId][$dateStr];
				}

				$value = $currentValues[$assetId] ?? 0.0;
				if ($value == 0) {
					continue;
				}

				$assetCurrency = $asset->getCurrency() ?: $baseCurrency;
				$dayTotal += $this->convertAmount($value, $assetCurrency, $baseCurrency, $userId);
			}

			$history[] = [
				'date' => $dateStr,
				'totalValue' => round($dayTotal, 2),
			];

			$dateCursor->modify('+1 day');
		}

		// Calculate change (first vs last data point)
		$change = ['amount' => 0.0, 'percentage' => 0.0];
		if (count($history) >= 2) {
			$firstValue = $history[0]['totalValue'];
			$lastValue = $history[count($history) - 1]['totalValue'];
			$change['amount'] = round($lastValue - $firstValue, 2);
			$change['percentage'] = $firstValue > 0
				? round(($lastValue - $firstValue) / $firstValue * 100, 1)
				: 0.0;
		}

		return [
			'history' => $history,
			'baseCurrency' => $baseCurrency,
			'change' => $change,
		];
	}

	/**
	 * Convert an amount to the base currency if different.
	 */
	private function convertAmount(float $amount, string $fromCurrency, string $baseCurrency, string $userId): float {
		if ($amount == 0 || strtoupper($fromCurrency) === strtoupper($baseCurrency)) {
			return $amount;
		}
		return $this->conversionService->convertToBaseFloat($amount, $fromCurrency, $userId);
	}
}
