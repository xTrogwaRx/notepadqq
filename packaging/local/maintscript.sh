#!/bin/sh
set -e
dpkg-maintscript-helper symlink_to_dir /usr/share/notepadqq/editor/libs/jquery ../../../javascript/jquery 2.1.1-1local2 notepadqq -- "$@"
dpkg-maintscript-helper symlink_to_dir /usr/share/notepadqq/editor/libs/require.js ../../../javascript/requirejs 2.1.1-1local2 notepadqq -- "$@"
dpkg-maintscript-helper symlink_to_dir /usr/share/notepadqq/editor/libs/MathJax ../../../javascript/mathjax 2.1.1-1local2 notepadqq -- "$@"
