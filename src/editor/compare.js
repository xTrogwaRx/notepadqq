/* Built-in comparison. Only the explicit merge command modifies document text. */
window.NqqCompare = (function () {
    "use strict";
    var state = null, marks = [], rows = [], currentRows = [], gutterLines = [], spacers = [];
    var gutter = "nqq-compare-gutter", mutedUntil = 0, scrollTimer = null, layoutTimer = null;
    var wired = false, internalRefresh = false, overview = null, canvas = null, overviewFrame = null;
    var style = document.createElement("style");
    style.textContent =
        ".nqq-compare-added{background:rgba(50,180,95,.24)!important}" +
        ".nqq-compare-removed{background:rgba(225,75,75,.23)!important}" +
        ".nqq-compare-changed{background:rgba(230,175,40,.25)!important}" +
        ".nqq-compare-inline{background:rgba(255,145,25,.48);border-bottom:1px solid #b66b00}" +
        ".nqq-compare-current{box-shadow:inset 3px 0 #3985dd,inset 0 1px #3985dd,inset 0 -1px #3985dd}" +
        ".nqq-compare-gutter{width:16px}" +
        ".nqq-compare-sign{display:block;text-align:center;font-weight:bold;color:#606060}" +
        ".CodeMirror.nqq-compare-mode{width:calc(100% - 18px)!important}" +
        ".nqq-compare-overview{position:absolute;right:0;top:0;bottom:0;width:16px;z-index:8;" +
            "background:rgba(125,125,125,.09);border-left:1px solid rgba(125,125,125,.35);cursor:pointer;outline:none}" +
        ".nqq-compare-overview:focus{box-shadow:inset 0 0 0 2px #3985dd}" +
        ".nqq-compare-overview canvas{display:block;width:100%;height:100%;pointer-events:none}" +
        ".nqq-compare-spacer{margin:-0.1px 0;min-width:1px;background:repeating-linear-gradient(135deg," +
            "rgba(125,125,125,.035) 0,rgba(125,125,125,.035) 3px,rgba(125,125,125,.11) 3px,rgba(125,125,125,.11) 4px)}";
    // CodeMirror 5 gives widget wrappers 0.1px padding on both edges. Our
    // margin cancels it, so actual spacer heights match the alignment plan.
    document.head.appendChild(style);
    function cm() { return typeof editor !== "undefined" && editor ? editor : null; }
    function differenceLabel(index) {
        return state.labels.difference.replace("%1", String(index + 1)).replace("%2", String(state.hunks.length));
    }
    function boundedLine(n) { return Math.max(0, Math.min(editor.lineCount() - 1, n)); }
    function sizeSignature() {
        var wrapper = editor.getWrapperElement(), scroll = editor.getScrollerElement();
        return [wrapper.clientWidth, wrapper.clientHeight, scroll.clientWidth, scroll.clientHeight,
            window.devicePixelRatio].join(":");
    }
    function clearCurrent() {
        currentRows.forEach(function (line) { editor.removeLineClass(line, "wrap", "nqq-compare-current"); });
        currentRows = [];
        spacers.forEach(function (gap) {
            gap.node.classList.remove("nqq-compare-current");
            gap.node.querySelectorAll(".nqq-compare-gap-focus").forEach(function (node) { node.remove(); });
        });
    }
    function clearSpacers() {
        spacers.forEach(function (gap) { gap.widget.clear(); });
        spacers = [];
    }
    function lineAnchor() {
        var info = editor.getScrollInfo(), line = editor.lineAtHeight(info.top, "local");
        var top = editor.heightAtLine(line, "local");
        return {line: line, offset: Math.max(0, info.top - top), left: info.left, atStart: info.top < 0.5};
    }
    function rowAt(top) {
        var offsets = state.offsets, lo = 0, hi = offsets.length - 2;
        while (lo < hi) {
            var mid = Math.ceil((lo + hi) / 2);
            if (offsets[mid] <= top) lo = mid; else hi = mid - 1;
        }
        return lo;
    }
    function captureAnchor() {
        var info = editor.getScrollInfo();
        if (state.offsets) {
            var row = rowAt(info.top), height = state.heights[row] || 1;
            return {row: row, fraction: Math.max(0, Math.min(1, (info.top - state.offsets[row]) / height)),
                left: info.left, atStart: info.top < 0.5};
        }
        var anchor = lineAnchor();
        return {row: state.lineRows[anchor.line] || 0,
            fraction: anchor.offset / Math.max(1, editor.getLineHandle(anchor.line).height),
            left: anchor.left, atStart: anchor.atStart};
    }
    function clear() {
        var anchor = cm() ? lineAnchor() : null;
        state = null;
        if (scrollTimer !== null) { clearTimeout(scrollTimer); scrollTimer = null; }
        if (layoutTimer !== null) { clearTimeout(layoutTimer); layoutTimer = null; }
        if (overviewFrame !== null) { cancelAnimationFrame(overviewFrame); overviewFrame = null; }
        if (!cm()) return;
        mutedUntil = performance.now() + 120;
        editor.operation(function () {
            clearSpacers();
            marks.forEach(function (mark) { mark.clear(); }); marks = [];
            rows.forEach(function (row) { editor.removeLineClass(row.line, "background", row.cls); }); rows = [];
            clearCurrent();
            gutterLines.forEach(function (line) { editor.setGutterMarker(line, gutter, null); }); gutterLines = [];
            var gutters = editor.getOption("gutters");
            if (gutters.indexOf(gutter) !== -1)
                editor.setOption("gutters", gutters.filter(function (item) { return item !== gutter; }));
            editor.getWrapperElement().classList.remove("nqq-compare-mode");
            if (overview) overview.remove();
            overview = canvas = null;
        });
        editor.refresh();
        if (anchor) editor.scrollTo(anchor.left, anchor.atStart ? 0 :
            Math.max(0, editor.heightAtLine(boundedLine(anchor.line), "local") + anchor.offset));
    }
    function sign(line, text, title, index) {
        line = boundedLine(line);
        var marker = document.createElement("span");
        marker.className = "nqq-compare-sign";
        marker.textContent = text; marker.title = title;
        marker.style.cursor = "pointer";
        marker.addEventListener("click", function () { navigate({index: index}); });
        editor.setGutterMarker(line, gutter, marker);
        gutterLines.push(editor.getLineHandle(line));
    }
    function requestLayout() {
        if (!state || state.layingOut || layoutTimer !== null) return;
        layoutTimer = setTimeout(function () {
            layoutTimer = null;
            if (state && !state.layingOut)
                UiDriver.sendMessage("J_EVT_COMPARE_LAYOUT_INVALIDATED", {token: state.token});
        }, 60);
    }
    function checkVisibleHeights() {
        if (!state || state.layingOut || !state.naturalHeights) return;
        if (sizeSignature() !== state.size) { requestLayout(); return; }
        // CodeMirror refines wrapping estimates as off-screen lines become visible.
        var viewport = editor.getViewport();
        for (var line = viewport.from; line < viewport.to; ++line) {
            var actual = editor.getLineHandle(line).height - (state.paddingByLine[line] || 0);
            if (Math.abs(actual - state.naturalHeights[line]) > 0.75) { requestLayout(); return; }
        }
    }
    function navigate(event) {
        if (!state) return CodeMirror.Pass;
        event.token = state.token;
        UiDriver.sendMessage("J_EVT_COMPARE_NAVIGATE", event);
    }
    function wire() {
        if (wired) return;
        wired = true;
        editor.addKeyMap({
            "Shift-Alt-Right": function () { if (!state) return CodeMirror.Pass; UiDriver.sendMessage("J_EVT_COMPARE_MERGE", {token: state.token, leftToRight: true}); },
            "Shift-Alt-Left": function () { if (!state) return CodeMirror.Pass; UiDriver.sendMessage("J_EVT_COMPARE_MERGE", {token: state.token, leftToRight: false}); },
            "Alt-Up": function () { return navigate({direction: -1}); },
            "Alt-Down": function () { return navigate({direction: 1}); },
            "Ctrl-Alt-Home": function () { return navigate({edge: "first"}); },
            "Ctrl-Alt-End": function () { return navigate({edge: "last"}); }
        });
        editor.on("change", function () {
            if (!state) return;
            clear();
            UiDriver.sendMessage("J_EVT_COMPARE_DIRTY", null);
        });
        editor.on("refresh", function () { if (!internalRefresh) requestLayout(); });
        editor.on("optionChange", function (_, option) {
            if (["lineWrapping", "tabSize", "lineNumbers", "gutters", "theme"].indexOf(option) !== -1) requestLayout();
        });
        editor.on("viewportChange", function () { queueOverview(); checkVisibleHeights(); });
        var observer = new ResizeObserver(function () { checkVisibleHeights(); queueOverview(); });
        observer.observe(editor.getWrapperElement());
        observer.observe(editor.getScrollerElement());
        editor.on("scroll", function () {
            queueOverview();
            if (!state || state.layingOut || performance.now() < mutedUntil || scrollTimer !== null) return;
            scrollTimer = setTimeout(function () {
                scrollTimer = null;
                if (!state || state.layingOut || performance.now() < mutedUntil) return;
                var info = editor.getScrollInfo(), anchor = captureAnchor();
                var line = editor.lineAtHeight(info.top, "local"), top = editor.heightAtLine(line, "local");
                var bottom = editor.heightAtLine(Math.min(line + 1, editor.lineCount()), "local");
                UiDriver.sendMessage("J_EVT_COMPARE_SCROLL", {token: state.token, epoch: state.epoch,
                    row: anchor.row, rowFraction: anchor.fraction, atStart: anchor.atStart,
                    line: line, fraction: Math.max(0, Math.min(1, (info.top - top) / Math.max(1, bottom - top))), left: info.left});
            }, 35);
        });
    }
    function queueOverview() {
        if (!state || !overview || overviewFrame !== null) return;
        overviewFrame = requestAnimationFrame(function () { overviewFrame = null; drawOverview(); });
    }
    function drawOverview() {
        if (!state || !overview || !canvas) return;
        var width = overview.clientWidth, height = overview.clientHeight;
        if (!width || !height) return;
        var scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
        var context = canvas.getContext("2d");
        context.setTransform(scale, 0, 0, scale, 0, 0);
        context.clearRect(0, 0, width, height);
        var offsets = state.offsets, total = offsets ? offsets[offsets.length - 1] : state.lines.length;
        total = Math.max(1, total);
        state.regions = [];
        state.hunks.forEach(function (h, index) {
            var row = state.hunkRows[index], end = row + Math.max(h.leftCount, h.rightCount);
            var startOffset = offsets ? offsets[row] : row, endOffset = offsets ? offsets[end] : end;
            var top = Math.min(height - 3, height * startOffset / total);
            var size = Math.max(3, height * (endOffset - startOffset) / total);
            context.fillStyle = !h.leftCount ? "#39a568" : !h.rightCount ? "#da6464" : "#ce9b20";
            context.fillRect(2, top, width - 4, size >= 5 ? size - 1 : size);
            if (state.activeHunk === index) {
                context.strokeStyle = "#246fd0"; context.lineWidth = 2;
                context.strokeRect(1, top - 1, width - 2, size + 2);
            }
            state.regions.push({top: top, size: size, index: index});
        });
        var info = editor.getScrollInfo();
        context.strokeStyle = "rgba(65,105,170,.8)"; context.lineWidth = 1;
        context.strokeRect(0.5, height * info.top / Math.max(1, info.height), width - 1,
            Math.max(4, height * info.clientHeight / Math.max(1, info.height)));
        overview.setAttribute("aria-valuemax", String(Math.max(1, state.hunks.length)));
        overview.setAttribute("aria-valuenow", String(Math.max(1, state.activeHunk + 1)));
        overview.setAttribute("aria-valuetext", state.hunks.length ?
            differenceLabel(state.activeHunk) : state.labels.match);
    }
    function overviewIndex(y) {
        var best = -1, distance = Infinity;
        (state.regions || []).forEach(function (region) {
            var delta = y < region.top ? region.top - y : y > region.top + region.size ? y - region.top - region.size : 0;
            if (delta < distance) { best = region.index; distance = delta; }
        });
        return best;
    }
    function createOverview() {
        overview = document.createElement("div"); overview.className = "nqq-compare-overview";
        overview.tabIndex = 0; overview.setAttribute("role", "slider");
        overview.setAttribute("aria-label", state.labels.overview);
        overview.setAttribute("aria-valuemin", "1");
        canvas = document.createElement("canvas"); overview.appendChild(canvas);
        editor.getWrapperElement().parentNode.appendChild(overview);
        overview.addEventListener("pointerdown", function (event) {
            if (!state) return;
            var index = overviewIndex(event.clientY - overview.getBoundingClientRect().top);
            if (index >= 0) navigate({index: index});
            event.preventDefault(); overview.focus();
        });
        overview.addEventListener("mousemove", function (event) {
            if (!state) return;
            var index = overviewIndex(event.clientY - overview.getBoundingClientRect().top);
            overview.title = index < 0 ? state.labels.match : differenceLabel(index);
        });
        overview.addEventListener("keydown", function (event) {
            if (!state || !state.hunks.length) return;
            var index = state.activeHunk;
            if (event.key === "Home") index = 0;
            else if (event.key === "End") index = state.hunks.length - 1;
            else if (event.key === "ArrowDown" || event.key === "ArrowRight") index = (index + 1) % state.hunks.length;
            else if (event.key === "ArrowUp" || event.key === "ArrowLeft") index = (index < 0 ? 0 : index) - 1;
            else return;
            navigate({index: (index + state.hunks.length) % state.hunks.length}); event.preventDefault();
        });
    }
    function apply(data) {
        clear();
        if (!cm()) return;
        wire();
        if (editor.getValue("\n") !== data.text) { UiDriver.sendMessage("J_EVT_COMPARE_DIRTY", null); return; }
        state = data; state.activeHunk = data.currentIndex === undefined ? -1 : data.currentIndex; state.layingOut = true; state.offsets = null;
        state.lineRows = []; state.rowHunks = new Array(state.lines.length).fill(-1);
        state.lines.forEach(function (line, row) { if (line >= 0) state.lineRows[line] = row; });
        state.hunks.forEach(function (h, index) {
            var start = state.hunkRows[index], count = Math.max(h.leftCount, h.rightCount);
            for (var i = start; i < start + count; ++i) state.rowHunks[i] = index;
        });
        mutedUntil = performance.now() + 150;
        editor.operation(function () {
            editor.getWrapperElement().classList.add("nqq-compare-mode");
            createOverview();
            var gutters = editor.getOption("gutters").slice();
            if (gutters.indexOf(gutter) === -1) gutters.push(gutter);
            editor.setOption("gutters", gutters);
            data.hunks.forEach(function (h, index) {
                var start = data.side ? h.rightStart : h.leftStart, count = data.side ? h.rightCount : h.leftCount;
                var oppositeCount = data.side ? h.leftCount : h.rightCount;
                var cls = oppositeCount ? "nqq-compare-changed" : (data.side ? "nqq-compare-added" : "nqq-compare-removed");
                if (!count) { sign(start, "▸", state.labels.gap, index); return; }
                for (var n = 0; n < count; ++n) {
                    rows.push({line: editor.addLineClass(start + n, "background", cls), cls: cls});
                    sign(start + n, oppositeCount ? "≠" : (data.side ? "+" : "−"),
                        oppositeCount ? state.labels.changed : data.side ? state.labels.added : state.labels.removed, index);
                }
            });
            data.inlineDiffs.forEach(function (line) {
                line.ranges.forEach(function (range) {
                    marks.push(editor.markText({line: line.line, ch: range[0]}, {line: line.line, ch: range[1]},
                        {className: "nqq-compare-inline"}));
                });
            });
        });
        highlightCurrent();
        queueOverview();
    }
    function measure(data) {
        state.anchor = captureAnchor();
        state.layingOut = true; state.epoch = data.epoch; state.offsets = null;
        editor.operation(clearSpacers);
        internalRefresh = true; editor.refresh(); internalRefresh = false;
        state.naturalHeights = [];
        for (var line = 0; line < editor.lineCount(); ++line) state.naturalHeights.push(editor.getLineHandle(line).height);
        state.paddingTop = editor.heightAtLine(0, "local", true);
        state.size = sizeSignature();
        var heights = state.lines.map(function (line) { return line < 0 ? 0 : state.naturalHeights[line]; });
        UiDriver.sendMessage("J_EVT_COMPARE_METRICS", {token: state.token, epoch: data.epoch, heights: heights,
            scale: window.devicePixelRatio || 1, paddingTop: state.paddingTop});
    }
    function align(data) {
        if (data.epoch !== state.epoch || data.padding.length !== state.lines.length) return;
        state.heights = data.heights; state.offsets = [state.paddingTop + data.leading]; state.paddingByLine = [];
        data.heights.forEach(function (height) { state.offsets.push(state.offsets[state.offsets.length - 1] + height); });
        // Find the following real line for each gap in linear time, including gaps at EOF.
        var nextLines = new Array(state.lines.length), next = -1;
        for (var j = state.lines.length - 1; j >= 0; --j) {
            if (state.lines[j] >= 0) next = state.lines[j];
            nextLines[j] = next;
        }
        editor.operation(function () {
            clearSpacers();
            if (data.leading > 0.05) {
                var leading = document.createElement("div"); leading.className = "nqq-compare-spacer";
                leading.style.height = data.leading + "px";
                var leadingWidget = editor.addLineWidget(0, leading, {height: data.leading, above: true, noHScroll: true});
                spacers.push({widget: leadingWidget, node: leading, from: -1, to: 0});
                state.paddingByLine[0] = data.leading;
            }
            for (var row = 0; row < state.lines.length; ++row) {
                var height = data.padding[row];
                if (height < 0.05) continue;
                var ownLine = state.lines[row], end = row + 1;
                if (ownLine < 0) {
                    while (end < state.lines.length && state.lines[end] < 0)
                        height += data.padding[end++];
                }
                var above = ownLine < 0 && nextLines[row] >= 0;
                var target = ownLine >= 0 ? ownLine : above ? nextLines[row] : editor.lastLine();
                var node = document.createElement("div"); node.className = "nqq-compare-spacer";
                node.style.height = height + "px";
                node.setAttribute("data-from-row", String(row)); node.setAttribute("data-to-row", String(end));
                var widget = editor.addLineWidget(target, node, {height: height, above: above,
                    noHScroll: true, handleMouseEvents: false});
                spacers.push({widget: widget, node: node, from: row, to: end});
                state.paddingByLine[target] = (state.paddingByLine[target] || 0) + height;
                row = end - 1;
            }
        });
        var anchor = state.anchor, row = Math.max(0, Math.min(state.lines.length - 1, anchor.row));
        mutedUntil = performance.now() + 150;
        editor.scrollTo(anchor.left, anchor.atStart ? 0 : state.offsets[row] + anchor.fraction * state.heights[row]);
        state.layingOut = false;
        highlightCurrent(); queueOverview();
        UiDriver.sendMessage("J_EVT_COMPARE_ALIGNED", {token: state.token, epoch: state.epoch});
        requestAnimationFrame(checkVisibleHeights);
    }
    function highlightCurrent() {
        clearCurrent();
        if (!state || state.activeHunk < 0) return;
        var h = state.hunks[state.activeHunk];
        var start = state.side ? h.rightStart : h.leftStart, count = state.side ? h.rightCount : h.leftCount;
        for (var i = 0; i < count; ++i)
            currentRows.push(editor.addLineClass(start + i, "wrap", "nqq-compare-current"));
        var firstRow = state.hunkRows[state.activeHunk], endRow = firstRow + Math.max(h.leftCount, h.rightCount);
        spacers.forEach(function (gap) {
            if (gap.from < endRow && gap.to > firstRow) {
                var focus = document.createElement("div");
                focus.className = "nqq-compare-gap-focus nqq-compare-current";
                focus.style.position = "absolute"; focus.style.left = "0"; focus.style.right = "0";
                focus.style.pointerEvents = "none";
                focus.style.top = (state.offsets[Math.max(firstRow, gap.from)] - state.offsets[gap.from]) + "px";
                focus.style.height = Math.max(1, state.offsets[Math.min(endRow, gap.to)] - state.offsets[Math.max(firstRow, gap.from)]) + "px";
                gap.node.style.position = "relative"; gap.node.appendChild(focus);
            }
        });
    }
    function command(name, data) {
        if (name === "clear") { clear(); return; }
        if (name === "apply") { apply(data); return; }
        if (!state || !data || data.token !== state.token) return;
        if (name === "merge") {
            var readOnly = !!editor.getOption("readOnly");
            if (readOnly || editor.getValue("\n") !== data.expected) {
                UiDriver.sendMessage("J_EVT_COMPARE_MERGE_REJECTED", {token: data.token, readOnly: readOnly});
                return;
            }
            var old = data.expected, text = data.text, from = 0, endOld = old.length, endNew = text.length;
            while (from < endOld && from < endNew && old[from] === text[from]) ++from;
            if (from && /[\uDC00-\uDFFF]/.test(old[from] || text[from] || "")) --from;
            while (endOld > from && endNew > from && old[endOld - 1] === text[endNew - 1]) { --endOld; --endNew; }
            if (endOld > from && /[\uDC00-\uDFFF]/.test(old[endOld] || "")) { ++endOld; ++endNew; }
            // Seal both history boundaries so each transfer is exactly one Undo step.
            editor.changeGeneration(true);
            editor.operation(function () {
                editor.replaceRange(text.slice(from, endNew), editor.posFromIndex(from), editor.posFromIndex(endOld), "compare-merge");
            });
            editor.changeGeneration(true);
            return;
        }
        if (name === "measure") { measure(data); return; }
        if (name === "align") { align(data); return; }
        var line = boundedLine(data.line || 0);
        mutedUntil = performance.now() + 120;
        if (name === "scroll") {
            if (state.layingOut) return;
            if (state.offsets && data.epoch === state.epoch && data.row !== undefined) {
                var row = Math.max(0, Math.min(state.lines.length - 1, data.row));
                editor.scrollTo(data.left, data.atStart ? 0 : state.offsets[row] + data.rowFraction * state.heights[row]);
            } else {
                var top = editor.heightAtLine(line, "local"), bottom = editor.heightAtLine(Math.min(line + 1, editor.lineCount()), "local");
                editor.scrollTo(data.left, Math.max(0, top + data.fraction * Math.max(1, bottom - top)));
            }
        } else if (name === "navigate") {
            state.activeHunk = data.index;
            editor.operation(function () { highlightCurrent(); editor.setCursor(line, 0, {scroll: false}); });
            var target = state.offsets ? state.offsets[data.row] : editor.heightAtLine(line, "local");
            editor.scrollTo(null, Math.max(0, target - editor.getScrollInfo().clientHeight / 3));
            queueOverview();
        }
    }
    return {command: command};
})();
