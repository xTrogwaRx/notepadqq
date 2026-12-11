/* Shared comparison presentation. Only an explicit merge modifies document text. */
window.NqqCompare = (function () {
    "use strict";
    var comparisonEditor = null;
    var state = null,
        marks = [],
        decoratedLines = [],
        currentRows = [],
        gutterLines = [],
        spacers = [];
    var gutter = "nqq-compare-gutter",
        mutedUntil = 0,
        scrollTimer = null,
        layoutTimer = null;
    var wired = false,
        internalRefresh = false,
        overview = null,
        canvas = null,
        overviewFrame = null;
    var style = document.createElement("style");
    style.textContent =
        ".nqq-compare-added{background:rgba(50,180,95,.24)!important}" +
        ".nqq-compare-removed{background:rgba(225,75,75,.23)!important}" +
        ".nqq-compare-changed{background:rgba(230,175,40,.25)!important}" +
        ".nqq-compare-inline{background:rgba(255,145,25,.48);border-bottom:1px solid #b66b00}" +
        ".nqq-compare-current{box-shadow:inset 3px 0 #3985dd,inset 0 1px #3985dd,inset 0 -1px #3985dd}" +
        ".nqq-compare-gutter{width:16px}" +
        ".nqq-compare-sign{display:block;text-align:center;font-weight:bold;color:#606060}" +
        ".nqq-compare-mode{width:calc(100% - 18px)!important}" +
        ".nqq-compare-overview{position:absolute;right:0;top:0;bottom:0;width:16px;z-index:8;" +
        "background:rgba(125,125,125,.09);border-left:1px solid rgba(125,125,125,.35);cursor:pointer;outline:none}" +
        ".nqq-compare-overview:focus{box-shadow:inset 0 0 0 2px #3985dd}" +
        ".nqq-compare-overview canvas{display:block;width:100%;height:100%;pointer-events:none}" +
        ".nqq-compare-spacer{margin:-0.1px 0;min-width:1px;background:repeating-linear-gradient(135deg," +
        "rgba(125,125,125,.035) 0,rgba(125,125,125,.035) 3px,rgba(125,125,125,.11) 3px,rgba(125,125,125,.11) 4px)}";
    // CodeMirror 5 gives widget wrappers 0.1px padding on both edges. Our
    // margin cancels it, so actual spacer heights match the alignment plan.
    document.head.appendChild(style);
    /**
     * Returns the editor instance once the page has finished initializing.
     * @returns {Object|null} The page editor, or null before initialization.
     */
    function currentEditor() {
        comparisonEditor = window.NqqCompareBackend.getEditor();
        return comparisonEditor;
    }
    /**
     * Formats a translated label for one difference.
     * @param {number} index Zero-based difference index.
     * @returns {string} Label using the current comparison count.
     */
    function differenceLabel(index) {
        return state.labels.difference.replace("%1", String(index + 1)).replace("%2", String(state.hunks.length));
    }
    /**
     * Clamps an editor line index to the current document.
     * @param {number} n Requested physical line.
     * @returns {number} A valid physical line index.
     */
    function boundedLine(n) {
        return Math.max(0, Math.min(comparisonEditor.lineCount() - 1, n));
    }
    /**
     * Captures the dimensions that require a new line-height measurement.
     * @returns {string} Editor/scroller sizes and device scale.
     */
    function sizeSignature() {
        var wrapper = comparisonEditor.getWrapperElement(),
            scroll = comparisonEditor.getScrollerElement();
        return [
            wrapper.clientWidth,
            wrapper.clientHeight,
            scroll.clientWidth,
            scroll.clientHeight,
            window.devicePixelRatio
        ].join(":");
    }
    /**
     * Removes the selected-difference outline from lines and spacer widgets.
     */
    function clearCurrent() {
        currentRows.forEach(function (line) {
            comparisonEditor.removeLineClass(line, "wrap", "nqq-compare-current");
        });
        currentRows = [];
        spacers.forEach(function (gap) {
            gap.node.classList.remove("nqq-compare-current");
            gap.node.querySelectorAll(".nqq-compare-gap-focus").forEach(function (node) {
                node.remove();
            });
        });
    }
    /**
     * Removes layout widgets without changing document text or Undo history.
     */
    function clearSpacers() {
        spacers.forEach(function (gap) {
            gap.widget.clear();
        });
        spacers = [];
    }
    /**
     * Captures scrolling relative to an actual comparisonEditor line.
     * @returns {Object} Physical line, pixel offset and horizontal scroll.
     */
    function captureLineAnchor() {
        var info = comparisonEditor.getScrollInfo(),
            line = comparisonEditor.lineAtHeight(info.top, "local");
        var top = comparisonEditor.heightAtLine(line, "local");
        return { line: line, offset: Math.max(0, info.top - top), left: info.left, atStart: info.top < 0.5 };
    }
    /**
     * Finds the aligned row containing a vertical scroll offset.
     * @param {number} top Vertical offset in editor CSS pixels.
     * @returns {number} Index in the measured alignment rows.
     */
    function rowAtHeight(top) {
        var offsets = state.offsets,
            lo = 0,
            hi = offsets.length - 2;
        while (lo < hi) {
            var mid = Math.ceil((lo + hi) / 2);
            if (offsets[mid] <= top) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }
    /**
     * Captures scroll position before rebuilding spacer widgets.
     * @returns {Object} Aligned row and fractional position within that row.
     */
    function captureAlignedAnchor() {
        var info = comparisonEditor.getScrollInfo();
        if (state.offsets) {
            var row = rowAtHeight(info.top),
                height = state.heights[row] || 1;
            return {
                row: row,
                fraction: Math.max(0, Math.min(1, (info.top - state.offsets[row]) / height)),
                left: info.left,
                atStart: info.top < 0.5
            };
        }
        var anchor = captureLineAnchor();
        return {
            row: state.lineRows[anchor.line] || 0,
            fraction: anchor.offset / Math.max(1, comparisonEditor.getLineHandle(anchor.line).height),
            left: anchor.left,
            atStart: anchor.atStart
        };
    }
    /**
     * Removes this comparison and restores the document scroll anchor.
     */
    function clear() {
        var anchor = currentEditor() ? captureLineAnchor() : null;
        state = null;
        if (scrollTimer !== null) {
            clearTimeout(scrollTimer);
            scrollTimer = null;
        }
        if (layoutTimer !== null) {
            clearTimeout(layoutTimer);
            layoutTimer = null;
        }
        if (overviewFrame !== null) {
            cancelAnimationFrame(overviewFrame);
            overviewFrame = null;
        }
        if (!currentEditor()) return;
        mutedUntil = performance.now() + 120;
        comparisonEditor.operation(function () {
            clearSpacers();
            marks.forEach(function (mark) {
                mark.clear();
            });
            marks = [];
            decoratedLines.forEach(function (row) {
                comparisonEditor.removeLineClass(row.line, "background", row.cls);
            });
            decoratedLines = [];
            clearCurrent();
            gutterLines.forEach(function (line) {
                comparisonEditor.setGutterMarker(line, gutter, null);
            });
            gutterLines = [];
            var gutters = comparisonEditor.getOption("gutters");
            if (gutters.indexOf(gutter) !== -1)
                comparisonEditor.setOption(
                    "gutters",
                    gutters.filter(function (item) {
                        return item !== gutter;
                    })
                );
            comparisonEditor.getWrapperElement().classList.remove("nqq-compare-mode");
            if (overview) overview.remove();
            overview = canvas = null;
        });
        comparisonEditor.refresh();
        if (anchor)
            comparisonEditor.scrollTo(
                anchor.left,
                anchor.atStart
                    ? 0
                    : Math.max(0, comparisonEditor.heightAtLine(boundedLine(anchor.line), "local") + anchor.offset)
            );
    }
    /**
     * Adds a gutter marker that selects its difference when clicked.
     * @param {number} line Physical line, or a gap boundary at EOF.
     * @param {string} text Marker symbol.
     * @param {string} title Translated tooltip.
     * @param {number} index Zero-based difference index.
     */
    function setDifferenceMarker(line, text, title, index) {
        line = boundedLine(line);
        var marker = document.createElement("span");
        marker.className = "nqq-compare-sign";
        marker.textContent = text;
        marker.title = title;
        marker.style.cursor = "pointer";
        marker.addEventListener("click", function () {
            navigate({ index: index });
        });
        comparisonEditor.setGutterMarker(line, gutter, marker);
        gutterLines.push(comparisonEditor.getLineHandle(line));
    }
    /**
     * Coalesces comparisonEditor size changes into one height-measurement request.
     */
    function requestLayout() {
        if (!state || state.layingOut || layoutTimer !== null) return;
        layoutTimer = setTimeout(function () {
            layoutTimer = null;
            if (state && !state.layingOut)
                UiDriver.sendMessage("J_EVT_COMPARE_LAYOUT_INVALIDATED", { token: state.token });
        }, 60);
    }
    /**
     * Requests layout when wrapping refines a visible line height or the pane size changes.
     */
    function checkVisibleHeights() {
        if (!state || state.layingOut || !state.naturalHeights) return;
        if (sizeSignature() !== state.size) {
            requestLayout();
            return;
        }
        // CodeMirror refines wrapping estimates as off-screen lines become visible.
        var viewport = comparisonEditor.getViewport();
        for (var line = viewport.from; line < viewport.to; ++line) {
            var actual = comparisonEditor.getLineHandle(line).height - (state.paddingByLine[line] || 0);
            if (Math.abs(actual - state.naturalHeights[line]) > 0.75) {
                requestLayout();
                return;
            }
        }
    }
    /**
     * Sends a navigation request for the active comparison.
     * @param {Object} event Difference index, edge or navigation direction.
     * @returns {*} window.NqqCompareBackend.pass when no comparison is active.
     */
    function navigate(event) {
        if (!state) return window.NqqCompareBackend.pass;
        event.token = state.token;
        UiDriver.sendMessage("J_EVT_COMPARE_NAVIGATE", event);
    }
    /**
     * Registers comparisonEditor callbacks and keyboard bindings once for the lifetime of the page.
     */
    function connectEditorEvents() {
        if (wired) return;
        wired = true;
        comparisonEditor.addKeyMap({
            "Shift-Alt-Right": function () {
                if (!state) return window.NqqCompareBackend.pass;
                UiDriver.sendMessage("J_EVT_COMPARE_MERGE", { token: state.token, leftToRight: true });
            },
            "Shift-Alt-Left": function () {
                if (!state) return window.NqqCompareBackend.pass;
                UiDriver.sendMessage("J_EVT_COMPARE_MERGE", { token: state.token, leftToRight: false });
            },
            "Alt-Up": function () {
                return navigate({ direction: -1 });
            },
            "Alt-Down": function () {
                return navigate({ direction: 1 });
            },
            "Ctrl-Alt-Home": function () {
                return navigate({ edge: "first" });
            },
            "Ctrl-Alt-End": function () {
                return navigate({ edge: "last" });
            }
        });
        comparisonEditor.on("change", function () {
            if (!state) return;
            clear();
            UiDriver.sendMessage("J_EVT_COMPARE_DIRTY", null);
        });
        comparisonEditor.on("refresh", function () {
            if (!internalRefresh) requestLayout();
        });
        comparisonEditor.on("optionChange", function (_, option) {
            if (["lineWrapping", "tabSize", "lineNumbers", "gutters", "theme"].indexOf(option) !== -1) requestLayout();
        });
        comparisonEditor.on("viewportChange", function () {
            queueOverview();
            checkVisibleHeights();
        });
        var observer = new ResizeObserver(function () {
            checkVisibleHeights();
            queueOverview();
        });
        observer.observe(comparisonEditor.getWrapperElement());
        observer.observe(comparisonEditor.getScrollerElement());
        comparisonEditor.on("scroll", function () {
            queueOverview();
            if (!state || state.layingOut || performance.now() < mutedUntil || scrollTimer !== null) return;
            scrollTimer = setTimeout(function () {
                scrollTimer = null;
                if (!state || state.layingOut || performance.now() < mutedUntil) return;
                var info = comparisonEditor.getScrollInfo(),
                    anchor = captureAlignedAnchor();
                var line = comparisonEditor.lineAtHeight(info.top, "local"),
                    top = comparisonEditor.heightAtLine(line, "local");
                var bottom = comparisonEditor.heightAtLine(Math.min(line + 1, comparisonEditor.lineCount()), "local");
                UiDriver.sendMessage("J_EVT_COMPARE_SCROLL", {
                    token: state.token,
                    epoch: state.epoch,
                    row: anchor.row,
                    rowFraction: anchor.fraction,
                    atStart: anchor.atStart,
                    line: line,
                    fraction: Math.max(0, Math.min(1, (info.top - top) / Math.max(1, bottom - top))),
                    left: info.left
                });
            }, 35);
        });
    }
    /**
     * Schedules at most one overview redraw per animation frame.
     */
    function queueOverview() {
        if (!state || !overview || overviewFrame !== null) return;
        overviewFrame = requestAnimationFrame(function () {
            overviewFrame = null;
            drawOverview();
        });
    }
    /**
     * Draws differences and the viewport, then updates the overview accessibility labels.
     */
    function drawOverview() {
        if (!state || !overview || !canvas) return;
        var width = overview.clientWidth,
            height = overview.clientHeight;
        if (!width || !height) return;
        var scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        var context = canvas.getContext("2d");
        context.setTransform(scale, 0, 0, scale, 0, 0);
        context.clearRect(0, 0, width, height);
        var offsets = state.offsets,
            total = offsets ? offsets[offsets.length - 1] : state.lines.length;
        total = Math.max(1, total);
        state.regions = [];
        state.hunks.forEach(function (h, index) {
            var row = state.hunkRows[index],
                end = row + Math.max(h.leftCount, h.rightCount);
            var startOffset = offsets ? offsets[row] : row,
                endOffset = offsets ? offsets[end] : end;
            var top = Math.min(height - 3, (height * startOffset) / total);
            var size = Math.max(3, (height * (endOffset - startOffset)) / total);
            context.fillStyle = !h.leftCount ? "#39a568" : !h.rightCount ? "#da6464" : "#ce9b20";
            context.fillRect(2, top, width - 4, size >= 5 ? size - 1 : size);
            if (state.activeHunk === index) {
                context.strokeStyle = "#246fd0";
                context.lineWidth = 2;
                context.strokeRect(1, top - 1, width - 2, size + 2);
            }
            state.regions.push({ top: top, size: size, index: index });
        });
        var info = comparisonEditor.getScrollInfo();
        context.strokeStyle = "rgba(65,105,170,.8)";
        context.lineWidth = 1;
        context.strokeRect(
            0.5,
            (height * info.top) / Math.max(1, info.height),
            width - 1,
            Math.max(4, (height * info.clientHeight) / Math.max(1, info.height))
        );
        overview.setAttribute("aria-valuemax", String(Math.max(1, state.hunks.length)));
        overview.setAttribute("aria-valuenow", String(Math.max(1, state.activeHunk + 1)));
        overview.setAttribute(
            "aria-valuetext",
            state.hunks.length ? differenceLabel(state.activeHunk) : state.labels.match
        );
    }
    /**
     * Locates the closest difference marker in the overview.
     * @param {number} y Pointer position relative to the overview top.
     * @returns {number} Difference index, or -1 when no differences exist.
     */
    function overviewIndex(y) {
        var best = -1,
            distance = Infinity;
        (state.regions || []).forEach(function (region) {
            var delta =
                y < region.top ? region.top - y : y > region.top + region.size ? y - region.top - region.size : 0;
            if (delta < distance) {
                best = region.index;
                distance = delta;
            }
        });
        return best;
    }
    /**
     * Creates the overview rail and connects pointer/keyboard navigation.
     */
    function createOverview() {
        overview = document.createElement("div");
        overview.className = "nqq-compare-overview";
        overview.tabIndex = 0;
        overview.setAttribute("role", "slider");
        overview.setAttribute("aria-label", state.labels.overview);
        overview.setAttribute("aria-valuemin", "1");
        canvas = document.createElement("canvas");
        overview.appendChild(canvas);
        comparisonEditor.getWrapperElement().parentNode.appendChild(overview);
        overview.addEventListener("pointerdown", function (event) {
            if (!state) return;
            var index = overviewIndex(event.clientY - overview.getBoundingClientRect().top);
            if (index >= 0) navigate({ index: index });
            event.preventDefault();
            overview.focus();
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
            navigate({ index: (index + state.hunks.length) % state.hunks.length });
            event.preventDefault();
        });
    }
    /**
     * Applies a new presentation only if its snapshot still matches the editor text.
     * @param {Object} data Diff, physical row mapping, revision and translated labels.
     */
    function apply(data) {
        clear();
        if (!currentEditor()) return;
        connectEditorEvents();
        if (comparisonEditor.getValue("\n") !== data.text) {
            UiDriver.sendMessage("J_EVT_COMPARE_DIRTY", null);
            return;
        }
        state = data;
        state.activeHunk = data.currentIndex === undefined ? -1 : data.currentIndex;
        state.layingOut = true;
        state.offsets = null;
        state.lineRows = [];
        state.rowHunks = new Array(state.lines.length).fill(-1);
        state.lines.forEach(function (line, row) {
            if (line >= 0) state.lineRows[line] = row;
        });
        state.hunks.forEach(function (h, index) {
            var start = state.hunkRows[index],
                count = Math.max(h.leftCount, h.rightCount);
            for (var i = start; i < start + count; ++i) state.rowHunks[i] = index;
        });
        mutedUntil = performance.now() + 150;
        comparisonEditor.operation(function () {
            comparisonEditor.getWrapperElement().classList.add("nqq-compare-mode");
            createOverview();
            var gutters = comparisonEditor.getOption("gutters").slice();
            if (gutters.indexOf(gutter) === -1) gutters.push(gutter);
            comparisonEditor.setOption("gutters", gutters);
            data.hunks.forEach(function (h, index) {
                var start = data.side ? h.rightStart : h.leftStart,
                    count = data.side ? h.rightCount : h.leftCount;
                var oppositeCount = data.side ? h.leftCount : h.rightCount;
                var cls = oppositeCount
                    ? "nqq-compare-changed"
                    : data.side
                      ? "nqq-compare-added"
                      : "nqq-compare-removed";
                if (!count) {
                    setDifferenceMarker(start, "▸", state.labels.gap, index);
                    return;
                }
                for (var n = 0; n < count; ++n) {
                    decoratedLines.push({
                        line: comparisonEditor.addLineClass(start + n, "background", cls),
                        cls: cls
                    });
                    setDifferenceMarker(
                        start + n,
                        oppositeCount ? "≠" : data.side ? "+" : "−",
                        oppositeCount ? state.labels.changed : data.side ? state.labels.added : state.labels.removed,
                        index
                    );
                }
            });
            data.inlineDiffs.forEach(function (line) {
                line.ranges.forEach(function (range) {
                    marks.push(
                        comparisonEditor.markText(
                            { line: line.line, ch: range[0] },
                            { line: line.line, ch: range[1] },
                            { className: "nqq-compare-inline" }
                        )
                    );
                });
            });
        });
        highlightCurrent();
        queueOverview();
    }
    /**
     * Reports natural physical-line heights with previous spacer widgets removed.
     * @param {Object} data Comparison revision and requested layout epoch.
     */
    function measure(data) {
        state.anchor = captureAlignedAnchor();
        state.layingOut = true;
        state.epoch = data.epoch;
        state.offsets = null;
        comparisonEditor.operation(clearSpacers);
        internalRefresh = true;
        comparisonEditor.refresh();
        internalRefresh = false;
        state.naturalHeights = [];
        for (var line = 0; line < comparisonEditor.lineCount(); ++line)
            state.naturalHeights.push(comparisonEditor.getLineHandle(line).height);
        state.paddingTop = comparisonEditor.heightAtLine(0, "local", true);
        state.size = sizeSignature();
        var heights = state.lines.map(function (line) {
            return line < 0 ? 0 : state.naturalHeights[line];
        });
        UiDriver.sendMessage("J_EVT_COMPARE_METRICS", {
            token: state.token,
            epoch: data.epoch,
            heights: heights,
            scale: window.devicePixelRatio || 1,
            paddingTop: state.paddingTop
        });
    }
    /**
     * Installs spacer widgets for a measured layout and restores the scroll anchor.
     * @param {Object} data Target row heights, padding, revision and layout epoch.
     */
    function align(data) {
        if (data.epoch !== state.epoch || data.padding.length !== state.lines.length) return;
        state.heights = data.heights;
        state.offsets = [state.paddingTop + data.leading];
        state.paddingByLine = [];
        data.heights.forEach(function (height) {
            state.offsets.push(state.offsets[state.offsets.length - 1] + height);
        });
        // Find the following real line for each gap in linear time, including gaps at EOF.
        var nextLines = new Array(state.lines.length),
            next = -1;
        for (var j = state.lines.length - 1; j >= 0; --j) {
            if (state.lines[j] >= 0) next = state.lines[j];
            nextLines[j] = next;
        }
        comparisonEditor.operation(function () {
            clearSpacers();
            if (data.leading > 0.05) {
                var leading = document.createElement("div");
                leading.className = "nqq-compare-spacer";
                leading.style.height = data.leading + "px";
                var leadingWidget = comparisonEditor.addLineWidget(0, leading, {
                    height: data.leading,
                    above: true,
                    noHScroll: true
                });
                spacers.push({ widget: leadingWidget, node: leading, from: -1, to: 0 });
                state.paddingByLine[0] = data.leading;
            }
            for (var row = 0; row < state.lines.length; ++row) {
                var height = data.padding[row];
                if (height < 0.05) continue;
                var ownLine = state.lines[row],
                    end = row + 1;
                if (ownLine < 0) {
                    while (end < state.lines.length && state.lines[end] < 0) height += data.padding[end++];
                }
                var above = ownLine < 0 && nextLines[row] >= 0;
                var target = ownLine >= 0 ? ownLine : above ? nextLines[row] : comparisonEditor.lastLine();
                var node = document.createElement("div");
                node.className = "nqq-compare-spacer";
                node.style.height = height + "px";
                node.setAttribute("data-from-row", String(row));
                node.setAttribute("data-to-row", String(end));
                var widget = comparisonEditor.addLineWidget(target, node, {
                    height: height,
                    above: above,
                    noHScroll: true,
                    handleMouseEvents: false
                });
                spacers.push({ widget: widget, node: node, from: row, to: end });
                state.paddingByLine[target] = (state.paddingByLine[target] || 0) + height;
                row = end - 1;
            }
        });
        var anchor = state.anchor,
            row = Math.max(0, Math.min(state.lines.length - 1, anchor.row));
        mutedUntil = performance.now() + 150;
        comparisonEditor.scrollTo(
            anchor.left,
            anchor.atStart ? 0 : state.offsets[row] + anchor.fraction * state.heights[row]
        );
        state.layingOut = false;
        highlightCurrent();
        queueOverview();
        UiDriver.sendMessage("J_EVT_COMPARE_ALIGNED", { token: state.token, epoch: state.epoch });
        requestAnimationFrame(checkVisibleHeights);
    }
    /**
     * Outlines the selected physical line or its portion of a merged spacer widget.
     */
    function highlightCurrent() {
        clearCurrent();
        if (!state || state.activeHunk < 0) return;
        var h = state.hunks[state.activeHunk];
        var start = state.side ? h.rightStart : h.leftStart,
            count = state.side ? h.rightCount : h.leftCount;
        for (var i = 0; i < count; ++i)
            currentRows.push(comparisonEditor.addLineClass(start + i, "wrap", "nqq-compare-current"));
        var firstRow = state.hunkRows[state.activeHunk],
            endRow = firstRow + Math.max(h.leftCount, h.rightCount);
        spacers.forEach(function (gap) {
            if (gap.from < endRow && gap.to > firstRow) {
                var focus = document.createElement("div");
                focus.className = "nqq-compare-gap-focus nqq-compare-current";
                focus.style.position = "absolute";
                focus.style.left = "0";
                focus.style.right = "0";
                focus.style.pointerEvents = "none";
                focus.style.top = state.offsets[Math.max(firstRow, gap.from)] - state.offsets[gap.from] + "px";
                focus.style.height =
                    Math.max(1, state.offsets[Math.min(endRow, gap.to)] - state.offsets[Math.max(firstRow, gap.from)]) +
                    "px";
                gap.node.style.position = "relative";
                gap.node.appendChild(focus);
            }
        });
    }
    /**
     * Applies a checked text transfer as one independent Undo step.
     * @param {Object} data Expected original text and replacement destination text.
     */
    function mergeDifference(data) {
        var readOnly = !!comparisonEditor.getOption("readOnly");
        if (readOnly || comparisonEditor.getValue("\n") !== data.expected) {
            UiDriver.sendMessage("J_EVT_COMPARE_MERGE_REJECTED", { token: data.token, readOnly: readOnly });
            return;
        }
        var originalText = data.expected,
            updatedText = data.text,
            start = 0,
            originalEnd = originalText.length,
            updatedEnd = updatedText.length;
        while (start < originalEnd && start < updatedEnd && originalText[start] === updatedText[start]) ++start;
        if (start && /[\uDC00-\uDFFF]/.test(originalText[start] || updatedText[start] || "")) --start;
        while (
            originalEnd > start &&
            updatedEnd > start &&
            originalText[originalEnd - 1] === updatedText[updatedEnd - 1]
        ) {
            --originalEnd;
            --updatedEnd;
        }
        if (originalEnd > start && /[\uDC00-\uDFFF]/.test(originalText[originalEnd] || "")) {
            ++originalEnd;
            ++updatedEnd;
        }
        // Seal both history boundaries so each transfer is exactly one Undo step.
        comparisonEditor.changeGeneration(true);
        comparisonEditor.operation(function () {
            comparisonEditor.replaceRange(
                updatedText.slice(start, updatedEnd),
                comparisonEditor.posFromIndex(start),
                comparisonEditor.posFromIndex(originalEnd),
                "compare-merge"
            );
        });
        comparisonEditor.changeGeneration(true);
    }
    /**
     * Dispatches a controller command after checking the active comparison revision.
     * @param {string} name Bridge command name.
     * @param {Object} data Command-specific payload.
     */
    function command(name, data) {
        if (name === "clear") {
            clear();
            return;
        }
        if (name === "apply") {
            apply(data);
            return;
        }
        if (!state || !data || data.token !== state.token) return;
        if (name === "merge") {
            mergeDifference(data);
            return;
        }
        if (name === "measure") {
            measure(data);
            return;
        }
        if (name === "align") {
            align(data);
            return;
        }
        var line = boundedLine(data.line || 0);
        mutedUntil = performance.now() + 120;
        if (name === "scroll") {
            if (state.layingOut) return;
            if (state.offsets && data.epoch === state.epoch && data.row !== undefined) {
                var row = Math.max(0, Math.min(state.lines.length - 1, data.row));
                comparisonEditor.scrollTo(
                    data.left,
                    data.atStart ? 0 : state.offsets[row] + data.rowFraction * state.heights[row]
                );
            } else {
                var top = comparisonEditor.heightAtLine(line, "local"),
                    bottom = comparisonEditor.heightAtLine(Math.min(line + 1, comparisonEditor.lineCount()), "local");
                comparisonEditor.scrollTo(data.left, Math.max(0, top + data.fraction * Math.max(1, bottom - top)));
            }
        } else if (name === "navigate") {
            state.activeHunk = data.index;
            comparisonEditor.operation(function () {
                highlightCurrent();
                comparisonEditor.setCursor(line, 0, { scroll: false });
            });
            var target = state.offsets ? state.offsets[data.row] : comparisonEditor.heightAtLine(line, "local");
            comparisonEditor.scrollTo(null, Math.max(0, target - comparisonEditor.getScrollInfo().clientHeight / 3));
            queueOverview();
        }
    }
    UiDriver.registerEventHandler("C_FUN_COMPARE_SNAPSHOT", function () {
        var instance = currentEditor();
        return instance
            ? { ready: true, readOnly: !!instance.getOption("readOnly"), text: instance.getValue("\n") }
            : { ready: false };
    });
    UiDriver.registerEventHandler("C_CMD_COMPARE", function (_, payload) {
        window.NqqCompare.command(payload.command, payload.data);
    });
    return { command: command };
})();
