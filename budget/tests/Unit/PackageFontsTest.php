<?php

declare(strict_types=1);

namespace OCA\Budget\Tests\Unit;

use PHPUnit\Framework\TestCase;

/**
 * trim-package.sh leaves most of TCPDF's fonts out of a release. A PDF set in
 * one of those would work here and fail for everybody who installs the app.
 */
class PackageFontsTest extends TestCase {
	private const APP = __DIR__ . '/../..';

	public function testEveryFontThePdfExportsUseIsInThePackage(): void {
		$this->assertSame(1, preg_match("/^KEEP='([^']+)'$/m", (string)file_get_contents(self::APP . '/trim-package.sh'), $match));
		$kept = explode(' ', $match[1]);

		$used = [];
		$files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(self::APP . '/lib', \FilesystemIterator::SKIP_DOTS));
		foreach ($files as $file) {
			$code = (string)file_get_contents($file->getPathname());
			preg_match_all('/->(?:SetFont|setFont|AddFont|setHeaderFont|setFooterFont)\(([^;]*)\);/i', $code, $calls);
			foreach ($calls[1] as $arguments) {
				[$family, $style] = array_pad(explode(',', $arguments, 3), 2, '');
				if (preg_match('/^self::(\w+)$/', $family, $constant)) {
					preg_match('/const ' . $constant[1] . " = ('\w+')/", $code, $value);
					$family = $value[1] ?? '';
				}
				// The style can be a choice between two, so take every one named
				$known = preg_match("/^'(\w+)'$/", $family, $name) && preg_match_all("/'([BI]*)'/", $style, $styles);
				$this->assertTrue((bool)$known, $file->getFilename() . ": can't tell which font this is: $arguments");
				foreach ($styles[1] as $letters) {
					$used[strtolower($name[1] . $letters)] = true;
				}
			}
		}

		$this->assertNotEmpty($used);
		$this->assertSame([], array_diff(array_keys($used), $kept), 'add these to KEEP in trim-package.sh');
	}
}
