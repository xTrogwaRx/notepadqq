#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source_root="$PWD"
version=2.1.1-1local9
cmake -S . -B build/compare -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr -DNQQ_BUILD_TESTS=ON
cmake --build build/compare --parallel "${NQQ_BUILD_JOBS:-2}"
QT_QPA_PLATFORM=offscreen ctest --test-dir build/compare --output-on-failure
stage="$source_root/build/compare-package"
DESTDIR="$stage" cmake --install build/compare --strip
mkdir -p "$stage/DEBIAN" "$stage/usr/share/doc/notepadqq" build/package-metadata/debian
cp COPYING "$stage/usr/share/doc/notepadqq/copyright"
cp src/ui/Compare/vendor/COPYING "$stage/usr/share/doc/notepadqq/ComparePlus-COPYING"
cp src/ui/Compare/vendor/README.txt "$stage/usr/share/doc/notepadqq/ComparePlus-README.txt"
cp packaging/local/source-control build/package-metadata/debian/control
for script in preinst postinst postrm; do
    install -m 755 packaging/local/maintscript.sh "$stage/DEBIAN/$script"
done
cd build/package-metadata
deps=$(dpkg-shlibdeps -O -e"$stage/usr/bin/notepadqq" | sed 's/^shlibs:Depends=//')
size=$(du -sk "$stage/usr" | cut -f1)
cat > "$stage/DEBIAN/control" <<CONTROL
Package: notepadqq
Version: $version
Section: editors
Priority: optional
Architecture: $(dpkg --print-architecture)
Maintainer: Local Build <local@localhost>
Installed-Size: $size
Pre-Depends: dpkg (>= 1.17.14)
Depends: $deps, qt6-qpa-plugins
Homepage: https://github.com/notepadqq/notepadqq
Description: Notepadqq text editor with built-in file comparison
 Upstream 2.1.1 with Tools > Compare, line and inline highlights,
 visual block alignment, an interactive difference overview, precise inline
 highlights, bidirectional difference transfer with Undo, navigation
 and automatic recompare.
CONTROL
(cd "$stage" && find usr -type f -print0 | sort -z | xargs -0 md5sum > DEBIAN/md5sums)
mkdir -p "$source_root/dist"
dpkg-deb --root-owner-group --build "$stage" "$source_root/dist/notepadqq_${version}_$(dpkg --print-architecture).deb"
