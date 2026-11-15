#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export NQQ_QA_DIR="$PWD/build/compare-integration-$(date +%s)-$$"
export DISPLAY="${NQQ_QA_DISPLAY:-:230}"
export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json
export LIBGL_ALWAYS_SOFTWARE=1
# Only this isolated test browser disables the Chromium sandbox.
export QTWEBENGINE_DISABLE_SANDBOX=1 QTWEBENGINE_CHROMIUM_FLAGS=--disable-gpu
export QTWEBENGINE_REMOTE_DEBUGGING=9357
export XDG_CONFIG_HOME="$NQQ_QA_DIR/config" XDG_CACHE_HOME="$NQQ_QA_DIR/cache"
export XDG_DATA_HOME="$NQQ_QA_DIR/data" XDG_RUNTIME_DIR="$NQQ_QA_DIR/runtime"
export TMPDIR="$NQQ_QA_DIR/tmp"
mkdir -p "$XDG_CONFIG_HOME/Notepadqq" "$XDG_RUNTIME_DIR" "$TMPDIR"
chmod 700 "$XDG_RUNTIME_DIR"
cp tests/compare/{left,right}.txt "$NQQ_QA_DIR/"
printf '[General]\nLocalization=%s\nStatisticsDialogShown=1\nCollectStatistics=false\nRememberTabsOnExit=true\nAutosaveInterval=2\n' "${NQQ_QA_LOCALE:-en}" > "$XDG_CONFIG_HOME/Notepadqq/Notepadqq.ini"
Xvfb "$DISPLAY" -screen 0 1400x900x24 > "$NQQ_QA_DIR/xvfb.log" 2>&1 &
xpid=$!; npid=''
trap 'kill ${npid:-} "$xpid" 2>/dev/null || true' EXIT
sleep 1
compare_binary="${NQQ_COMPARE_BINARY:-$PWD/build/compare/notepadqq}"
"$compare_binary" --allow-root "$NQQ_QA_DIR/left.txt" "$NQQ_QA_DIR/right.txt" > "$NQQ_QA_DIR/app.log" 2>&1 &
npid=$!
# Wait for the actual editor window; WebEngine cold starts can exceed 5s.
NQQ_QA_WINDOW=''
for attempt in $(seq 1 80); do
    NQQ_QA_WINDOW=$(xdotool search --onlyvisible --name '(left|right).txt.*Notepadqq' 2>/dev/null | head -1) || true
    [ -n "$NQQ_QA_WINDOW" ] && break
    sleep 0.25
done
export NQQ_QA_WINDOW
export NQQ_QA_ROOT=$(xwininfo -root | awk '/Window id:/{print $4;exit}')
[ -n "$NQQ_QA_WINDOW" ]
xdotool windowsize "$NQQ_QA_WINDOW" 1350 820
xdotool windowfocus "$NQQ_QA_WINDOW"
node "${NQQ_QA_SCRIPT:-tests/compare/verify.cjs}" | tee "$NQQ_QA_DIR/result.log"
