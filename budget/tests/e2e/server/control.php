<?php

/**
 * Runs a command inside the test server, as the web server's user. The tests
 * need many occ calls and `docker exec` can take seconds each. It exists only
 * in the throwaway container, on a port bound to this machine.
 */

declare(strict_types=1);

set_time_limit(0);
$in = json_decode(file_get_contents('php://input'), true);
$process = proc_open($in['args'], [['pipe', 'r'], ['file', $out = tempnam('/tmp', 'out'), 'w'], ['file', $err = tempnam('/tmp', 'err'), 'w']],
	$pipes, '/var/www/html', ($in['env'] ?? []) + getenv());
fwrite($pipes[0], (string)base64_decode($in['input'] ?? ''));
fclose($pipes[0]);
$code = proc_close($process);
header('Content-Type: application/json');
echo json_encode(['code' => $code, 'out' => base64_encode(file_get_contents($out)), 'err' => base64_encode(file_get_contents($err))]);
unlink($out);
unlink($err);
