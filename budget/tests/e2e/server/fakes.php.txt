<?php

/**
 * Stand-ins for every outside service the app talks to. The test server maps
 * the real host names to itself, so nothing here ever reaches a real bank,
 * rate feed or receipt reader.
 *
 * Every request is appended to /tmp/fakes.log (one JSON object a line), which
 * the tests read to check what the app sent.
 *
 * Where a test needs a failure, the credential picks it: a SimpleFIN token,
 * GoCardless secret or receipt API key containing "fail" is refused.
 */

declare(strict_types=1);

$host = strtolower(explode(':', $_SERVER['HTTP_HOST'] ?? '')[0]);
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$method = $_SERVER['REQUEST_METHOD'];
$body = file_get_contents('php://input');
$auth = $_SERVER['HTTP_AUTHORIZATION'] ?? ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
$user = $_SERVER['PHP_AUTH_USER'] ?? '';

file_put_contents('/tmp/fakes.log', json_encode([
	'time' => time(), 'host' => $host, 'method' => $method, 'path' => $path,
	'query' => $_GET, 'auth' => $auth, 'user' => $user, 'body' => substr($body, 0, 4000),
]) . "\n", FILE_APPEND | LOCK_EX);

function reply(mixed $data, int $status = 200): never {
	http_response_code($status);
	header('Content-Type: application/json');
	echo json_encode($data);
	exit;
}
function text(string $data, string $type = 'text/plain'): never {
	header('Content-Type: ' . $type);
	echo $data;
	exit;
}
function day(int $ago): string {
	return date('Y-m-d', strtotime("-$ago days"));
}

// The bank's side of all three providers: one current account, one savings.
$rows = [
	['id' => 'tx-1', 'ago' => 3, 'amount' => '-12.50', 'text' => 'FAKE BANK COFFEE'],
	['id' => 'tx-2', 'ago' => 2, 'amount' => '-45.00', 'text' => 'FAKE BANK SUPERMARKET'],
	['id' => 'tx-3', 'ago' => 1, 'amount' => '1500.00', 'text' => 'FAKE BANK SALARY'],
];

switch ($host) {
	case 'beta-bridge.simplefin.org':
	case 'bridge.simplefin.org':
		if (str_starts_with($path, '/simplefin/claim/')) {
			$token = basename($path);
			if (str_contains($token, 'fail')) {
				reply(['error' => 'Forbidden'], 403);
			}
			text("https://$token:secret@$host/simplefin");
		}
		if ($path === '/simplefin/accounts') {
			$tx = array_map(fn ($r) => [
				'id' => $r['id'], 'posted' => strtotime(day($r['ago']) . ' 12:00'),
				'amount' => $r['amount'], 'description' => $r['text'],
			], $rows);
			if (!empty($_GET['pending'])) {
				$tx[] = ['id' => 'tx-p', 'posted' => 0, 'pending' => true, 'transacted_at' => time(),
					'amount' => '-7.77', 'description' => 'FAKE BANK PENDING'];
			}
			reply(['errors' => [], 'accounts' => [
				['id' => 'sf-current', 'name' => 'Fake Current', 'currency' => 'USD', 'balance' => '1442.50', 'transactions' => $tx],
				['id' => 'sf-savings', 'name' => 'Fake Savings', 'currency' => 'USD', 'balance' => '900.00', 'transactions' => []],
			]]);
		}
		break;

	case 'bankaccountdata.gocardless.com':
		$p = substr($path, strlen('/api/v2'));
		if ($p === '/token/new/') {
			if (str_contains($body, 'fail')) {
				reply(['summary' => 'Authentication failed'], 401);
			}
			reply(['access' => 'gc-access', 'access_expires' => 86400, 'refresh' => 'gc-refresh', 'refresh_expires' => 2592000]);
		}
		if ($p === '/institutions/') {
			$c = $_GET['country'] ?? 'GB';
			reply([
				['id' => "FAKE_BANK_$c", 'name' => "Fake Bank $c", 'logo' => '', 'countries' => [$c], 'transaction_total_days' => '90'],
				['id' => "OTHER_BANK_$c", 'name' => "Other Bank $c", 'logo' => '', 'countries' => [$c], 'transaction_total_days' => '90'],
			]);
		}
		if ($p === '/requisitions/' && $method === 'POST') {
			$in = json_decode($body, true) ?? [];
			reply(['id' => 'req-1', 'status' => 'CR', 'accounts' => [],
				'link' => 'https://bankaccountdata.gocardless.com/authorise?redirect=' . rawurlencode($in['redirect'] ?? '')], 201);
		}
		if (str_starts_with($p, '/requisitions/')) {
			reply($method === 'DELETE' ? ['summary' => 'Deleted'] : ['id' => 'req-1', 'status' => 'LN', 'accounts' => ['gc-current']]);
		}
		if (preg_match('#^/accounts/([^/]+)/(details|balances|transactions)/$#', $p, $m)) {
			reply(match ($m[2]) {
				'details' => ['account' => ['name' => 'GC Current', 'iban' => 'GB33BUKB20201555555555', 'currency' => 'GBP']],
				'balances' => ['balances' => [['balanceAmount' => ['amount' => '1442.50', 'currency' => 'GBP'], 'balanceType' => 'expected']]],
				'transactions' => ['transactions' => ['booked' => array_map(fn ($r) => [
					'transactionId' => 'gc-' . $r['id'], 'bookingDate' => day($r['ago']),
					'transactionAmount' => ['amount' => $r['amount'], 'currency' => 'GBP'],
					'remittanceInformationUnstructured' => $r['text'],
				], $rows), 'pending' => []]],
			});
		}
		if ($p === '/authorise' || $path === '/authorise') {
			text('<h1>Fake bank sign-in</h1><a id="approve" href="' . htmlspecialchars($_GET['redirect'] ?? '#') . '">Approve</a>', 'text/html');
		}
		break;

	case 'api.enablebanking.com':
		if ($path === '/authorise') {
			$to = $_GET['redirect'] ?? '#';
			$to .= (str_contains($to, '?') ? '&' : '?') . 'code=eb-code&state=' . rawurlencode($_GET['state'] ?? '');
			text('<h1>Fake bank sign-in</h1><a id="approve" href="' . htmlspecialchars($to) . '">Approve</a>', 'text/html');
		}
		if (!str_starts_with($auth, 'Bearer ')) {
			reply(['error' => 'unauthorized'], 401);
		}
		if ($path === '/aspsps') {
			$c = $_GET['country'] ?? 'DE';
			reply(['aspsps' => [['name' => "Fake Bank $c", 'country' => $c, 'maximum_consent_validity' => 7776000]]]);
		}
		if ($path === '/auth') {
			$in = json_decode($body, true) ?? [];
			reply(['authorization_id' => 'auth-1', 'url' => 'https://api.enablebanking.com/authorise?state='
				. rawurlencode($in['state'] ?? '') . '&redirect=' . rawurlencode($in['redirect_url'] ?? '')]);
		}
		if ($path === '/sessions' && $method === 'POST') {
			reply(['session_id' => 'eb-' . bin2hex(random_bytes(4)),
				'access' => ['valid_until' => gmdate('Y-m-d\TH:i:s\Z', time() + 7776000)],
				'accounts' => [['identification_hash' => 'eb-hash-1', 'uid' => 'eb-uid-1', 'name' => 'EB Current', 'currency' => 'EUR',
					'account_id' => ['iban' => 'DE89370400440532013000']]]]);
		}
		if (str_starts_with($path, '/sessions/')) {
			reply($method === 'DELETE' ? ['message' => 'OK'] : ['status' => 'AUTHORIZED']);
		}
		if (preg_match('#^/accounts/[^/]+/(details|balances|transactions)$#', $path, $m)) {
			reply(match ($m[1]) {
				'details' => ['name' => 'EB Current', 'currency' => 'EUR', 'account_id' => ['iban' => 'DE89370400440532013000']],
				'balances' => ['balances' => [['balance_type' => 'CLBD', 'reference_date' => day(0),
					'balance_amount' => ['amount' => '1442.50', 'currency' => 'EUR']]]],
				'transactions' => ['transactions' => array_map(fn ($r) => [
					'entry_reference' => 'eb-' . $r['id'], 'status' => 'BOOK', 'booking_date' => day($r['ago']),
					'credit_debit_indicator' => $r['amount'][0] === '-' ? 'DBIT' : 'CRDT',
					'transaction_amount' => ['amount' => ltrim($r['amount'], '-'), 'currency' => 'EUR'],
					'remittance_information' => [$r['text']],
				], $rows), 'continuation_key' => null],
			});
		}
		break;

	case 'www.floatrates.com':
		$rates = ['usd' => 1.25, 'gbp' => 0.8, 'sek' => 11.5, 'chf' => 0.95, 'jpy' => 160.0, 'aud' => 1.65, 'cad' => 1.5, 'pln' => 4.3];
		$out = [];
		foreach ($rates as $c => $r) {
			$out[$c] = ['code' => strtoupper($c), 'alphaCode' => strtoupper($c), 'numericCode' => '0', 'name' => strtoupper($c),
				'rate' => $r, 'date' => gmdate('D, d M Y H:i:s') . ' GMT', 'inverseRate' => 1 / $r];
		}
		reply($out);

	case 'www.ecb.europa.eu':
		$xml = '<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><Cube>';
		for ($i = 1; $i <= 90; $i++) {
			$xml .= '<Cube time="' . day($i) . '"><Cube currency="USD" rate="1.25"/><Cube currency="GBP" rate="0.8"/><Cube currency="SEK" rate="11.5"/></Cube>';
		}
		text($xml . '</Cube></gesmes:Envelope>', 'text/xml');

	case 'api.coingecko.com':
		if (str_ends_with($path, '/simple/price')) {
			reply(['bitcoin' => ['eur' => 50000], 'ethereum' => ['eur' => 2500], 'monero' => ['eur' => 160]]);
		}
		reply(['market_data' => ['current_price' => ['eur' => 50000]]]);

	case 'ocr.test':
	case 'api.otherworld.dev':
		if (str_ends_with($path, '/chat/completions')) {
			if (str_contains($auth, 'fail')) {
				reply(['error' => ['message' => 'refused']], 500);
			}
			if (str_contains($auth, 'quota')) {
				reply(['error' => ['message' => 'quota']], 429);
			}
			reply(['choices' => [['message' => ['content' => json_encode([
				'merchant' => 'Fake Grocer', 'date' => day(1), 'dateText' => null, 'currency' => 'GBP', 'total' => 7.5,
				'subtotal' => null, 'tax' => null, 'discount' => null,
				'lineItems' => [['description' => 'Milk', 'amount' => 2.5], ['description' => 'Bread', 'amount' => 5]],
			])]]]]);
		}
		reply(['status' => 'ok', 'url' => 'https://api.otherworld.dev/portal']);
}

reply(['error' => "No stand-in for $method $host$path"], 404);
