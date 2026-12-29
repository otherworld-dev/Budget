#!/bin/sh
# Take out of a release package what the app never loads, before it is signed.
# The app store refuses anything over 20 MiB, and TCPDF's fonts alone were
# 14 of the 19.7 MiB of 3.5.0.
#
#   sh trim-package.sh <package folder>
#
# Run it on a copy made for packaging, never on the working tree.
set -eu

DIR="${1:?usage: trim-package.sh <package folder>}"
FONTS="$DIR/vendor/tecnickcom/tcpdf/fonts"

if [ ! -f "$DIR/appinfo/info.xml" ] || [ ! -d "$FONTS" ]; then
	echo "trim-package: $DIR is not a package with its PHP dependencies installed" >&2
	exit 1
fi
if [ -d "$DIR/node_modules" ] || [ -d "$DIR/vendor/phpunit" ]; then
	echo "trim-package: $DIR looks like a working tree, not a package" >&2
	exit 1
fi

# The PDF exports are set in DejaVu Sans, regular and bold. TCPDF itself starts
# every document in Helvetica, which has no font file of its own, only widths.
# PackageFontsTest fails if an export starts using a font that isn't kept here.
KEEP='dejavusans dejavusansb helvetica helveticab helveticai helveticabi'
for file in "$FONTS"/*; do
	[ -f "$file" ] || continue
	name=$(basename "$file")
	case " $KEEP " in
		*" ${name%%.*} "*) ;;
		*) rm -f "$file" ;;
	esac
done
# Sources and notes of the fonts left out. DejaVu's own licence stays.
rm -rf "$FONTS"/freefont-* "$FONTS"/ae_fonts_* "$FONTS"/dejavu-fonts-ttf-2.33

# Source maps are for debugging, and the source itself is on GitHub
find "$DIR/js" "$DIR/css" -name '*.map' -type f -delete

rm -f "$DIR/trim-package.sh"
