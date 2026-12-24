<?php

declare(strict_types=1);

namespace OCA\Budget\Service;

use OCA\Budget\AppInfo\Application;
use OCP\IConfig;

/**
 * Manages admin-level app settings via Nextcloud's IConfig (app values).
 * These are global settings that apply to all users, controlled by the admin.
 */
class AdminSettingService {
	public function __construct(
		private IConfig $config,
	) {
	}

	public function isBankSyncEnabled(): bool {
		return $this->config->getAppValue(Application::APP_ID, 'bank_sync_enabled', 'false') === 'true';
	}

	public function setBankSyncEnabled(bool $enabled): void {
		$this->config->setAppValue(Application::APP_ID, 'bank_sync_enabled', $enabled ? 'true' : 'false');
	}

	/**
	 * The hosts besides simplefin.org that SimpleFIN bank sync may talk to
	 * (#514). SimpleFIN is an open protocol other services speak too, but a
	 * setup token makes this server send requests to the address inside it,
	 * so which addresses those may be is the administrator's choice.
	 *
	 * @return string[] lower-case host names; each covers its subdomains
	 */
	public function getSimpleFinHosts(): array {
		$stored = json_decode($this->config->getAppValue(Application::APP_ID, 'simplefin_hosts', '[]'), true);
		return is_array($stored) ? array_values(array_filter($stored, 'is_string')) : [];
	}

	/**
	 * @param string $raw host names separated by commas, spaces or line breaks; a pasted URL counts as its host
	 * @throws \InvalidArgumentException carrying the entry that isn't a public host name
	 */
	public function setSimpleFinHosts(string $raw): void {
		$this->config->setAppValue(Application::APP_ID, 'simplefin_hosts', json_encode(self::parseHosts($raw)));
	}

	/**
	 * @return string[]
	 * @throws \InvalidArgumentException
	 */
	public static function parseHosts(string $raw): array {
		$hosts = [];
		foreach (preg_split('/[\s,;]+/', trim($raw), -1, PREG_SPLIT_NO_EMPTY) ?: [] as $entry) {
			$host = str_contains($entry, '://') ? (string)parse_url($entry, PHP_URL_HOST) : $entry;
			$host = strtolower(rtrim(preg_replace('/^\*\./', '', $host) ?? '', '.'));
			// At least two labels, the last one alphabetic: rules out
			// "localhost", a bare "com" and every IP address
			if (preg_match('/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/', $host) !== 1
				|| strlen($host) > 253
				|| preg_match('/\.(?:local|localhost|internal|lan|home|arpa)$/', $host) === 1) {
				throw new \InvalidArgumentException($entry);
			}
			$hosts[$host] = $host;
		}
		return array_values($hosts);
	}

	public function getAll(): array {
		return [
			'bankSyncEnabled' => $this->isBankSyncEnabled(),
			'simplefinHosts' => $this->getSimpleFinHosts(),
		];
	}
}
