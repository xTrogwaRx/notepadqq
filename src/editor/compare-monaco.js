/* Monaco implementation of the comparison presentation's editor operations.
 * Physical lines are zero based here; Monaco positions are converted at this boundary.
 */
window.NqqCompareBackend = (function () {
    "use strict";
    var instance = null;
    /**
     * Creates a presentation adapter without replacing the editor's model or history.
     * @param {monaco.editor.IStandaloneCodeEditor} native Initialized page editor.
     * @returns {Object} Operations used by the shared comparison presentation.
     */
    function createAdapter(native) {
        var zones = [],
            lineClasses = new Map(),
            markers = new Map(),
            gutters = [];
        var wrapper = native.getDomNode();
        var initialGlyphMargin = native.getOption(monaco.editor.EditorOption.glyphMargin);
        var css = document.createElement("style");
        css.textContent =
            ".nqq-compare-sign-changed::before{content:'≠'}" +
            ".nqq-compare-sign-added::before{content:'+'}" +
            ".nqq-compare-sign-removed::before{content:'−'}" +
            ".nqq-compare-sign-gap::before{content:'▸'}";
        document.head.appendChild(css);
        /** Returns the current model, which remains owned by Notepadqq. */
        function model() {
            return native.getModel();
        }
        /**
         * Clamps a zero-based line and converts it to a Monaco line number.
         * @param {number} line Zero-based physical line, possibly outside the model.
         * @returns {number} Clamped one-based Monaco line number.
         */
        function number(line) {
            return Math.max(1, Math.min(model().getLineCount(), line + 1));
        }
        /**
         * Converts a presentation position to a Monaco model position.
         * @param {Object} pos Zero-based line and UTF-16 ch offset.
         * @returns {Object} Monaco lineNumber and one-based column.
         */
        function position(pos) {
            return { lineNumber: number(pos.line), column: pos.ch + 1 };
        }
        /**
         * Creates one removable Monaco decoration.
         * @param {monaco.Range} range Model range to decorate.
         * @param {Object} options Monaco decoration options.
         * @returns {Object} Handle whose clear method removes only this decoration.
         */
        function decorate(range, options) {
            var collection = native.createDecorationsCollection([{ range: range, options: options }]);
            return {
                clear: function () {
                    collection.clear();
                }
            };
        }
        /**
         * Returns a whole-line range for decorations.
         * @param {number} line Zero-based physical line.
         * @returns {monaco.Range} Range used for a whole-line decoration.
         */
        function lineRange(line) {
            var n = number(line);
            return new monaco.Range(n, 1, n, 1);
        }
        /**
         * Computes a line's rendered height, excluding comparison zones.
         * @param {number} line Zero-based physical line.
         * @returns {number} Rendered height in CSS pixels, excluding comparison zones.
         */
        function naturalHeight(line) {
            var n = number(line);
            return Math.max(1, native.getBottomForLineNumber(n) - native.getTopForLineNumber(n));
        }
        native.onMouseDown(function (event) {
            if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !event.target.position)
                return;
            var marker = markers.get(event.target.position.lineNumber - 1);
            if (marker) marker.node.click();
        });
        return {
            /** Returns LF-normalized text, matching the native diff engine snapshot contract. */
            getValue: function () {
                return model().getValue(monaco.editor.EndOfLinePreference.LF);
            },
            /**
             * Reads the read-only flag or the comparison gutter list.
             * @param {string} name Supported option: readOnly or gutters.
             * @returns {*} Current option value, or undefined for unsupported options.
             */
            getOption: function (name) {
                if (name === "readOnly") return native.getOption(monaco.editor.EditorOption.readOnly);
                if (name === "gutters") return gutters.slice();
            },
            /**
             * Shows the comparison glyph margin and restores its previous visibility on clear.
             * @param {string} name Only gutters is supported.
             * @param {string[]} value Active comparison gutter identifiers.
             */
            setOption: function (name, value) {
                if (name !== "gutters") return;
                gutters = value.slice();
                native.updateOptions({ glyphMargin: gutters.length ? true : initialGlyphMargin });
            },
            /** Returns the number of physical model lines, including a final empty line. */
            lineCount: function () {
                return model().getLineCount();
            },
            /** Returns the last zero-based physical line. */
            lastLine: function () {
                return model().getLineCount() - 1;
            },
            /** Returns the pane element used for presentation styles and resize observation. */
            getWrapperElement: function () {
                return wrapper;
            },
            /** Returns the pane used to detect layout-size changes. */
            getScrollerElement: function () {
                return wrapper;
            },
            /** Returns pixel scroll coordinates and viewport/document heights. */
            getScrollInfo: function () {
                var layout = native.getLayoutInfo();
                return {
                    top: native.getScrollTop(),
                    left: native.getScrollLeft(),
                    height: native.getScrollHeight(),
                    clientHeight: layout.height - layout.horizontalScrollbarHeight
                };
            },
            /**
             * Moves immediately, retaining an axis when its coordinate is null.
             * @param {?number} left Horizontal CSS pixel offset, or null to retain it.
             * @param {?number} top Vertical CSS pixel offset, or null to retain it.
             */
            scrollTo: function (left, top) {
                var scroll = {};
                if (left !== null && left !== undefined) scroll.scrollLeft = left;
                if (top !== null && top !== undefined) scroll.scrollTop = top;
                native.setScrollPosition(scroll, monaco.editor.ScrollType.Immediate);
            },
            /**
             * Returns a physical line top including preceding zones, or the document end.
             * @param {number} line Zero-based line or the line count for EOF.
             * @returns {number} Vertical position in document CSS pixels.
             */
            heightAtLine: function (line) {
                if (line >= model().getLineCount()) {
                    var last = model().getLineCount();
                    return (
                        native.getBottomForLineNumber(last) +
                        zones.filter(z => z.after === last).reduce((a, z) => a + z.height, 0)
                    );
                }
                return native.getTopForLineNumber(number(line));
            },
            /**
             * Finds the physical line at a vertical pixel offset using ordered line tops.
             * @param {number} height Vertical position in document CSS pixels.
             * @returns {number} Zero-based physical line at or preceding the offset.
             */
            lineAtHeight: function (height) {
                var lo = 0,
                    hi = model().getLineCount() - 1;
                while (lo < hi) {
                    var mid = Math.ceil((lo + hi) / 2);
                    if (native.getTopForLineNumber(mid + 1) <= height) lo = mid;
                    else hi = mid - 1;
                }
                return lo;
            },
            /**
             * Returns the physical line and its rendered height including attached zones.
             * @param {number} line Zero-based physical line.
             * @returns {Object} Physical line and height including its attached zones.
             */
            getLineHandle: function (line) {
                return {
                    line: line,
                    height: naturalHeight(line) + zones.filter(z => z.line === line).reduce((a, z) => a + z.height, 0)
                };
            },
            /** Returns a half-open range of visible physical lines. */
            getViewport: function () {
                var visible = native.getVisibleRanges();
                return visible.length
                    ? { from: visible[0].startLineNumber - 1, to: visible[visible.length - 1].endLineNumber }
                    : { from: 0, to: 0 };
            },
            /**
             * Runs a presentation operation; Monaco batches its own rendering.
             * @param {Function} callback Presentation work to execute synchronously.
             */
            operation: function (callback) {
                callback();
            },
            /** Recomputes the native layout after a presentation width change. */
            refresh: function () {
                native.layout();
            },
            /**
             * Adds a removable whole-line decoration and returns its physical line.
             * @param {number} line Zero-based physical line.
             * @param {string} where Decoration layer identifier used when removing it.
             * @param {string} cls CSS class to apply.
             * @returns {number} Line identifier accepted by removeLineClass.
             */
            addLineClass: function (line, where, cls) {
                var key = line + ":" + where + ":" + cls;
                if (!lineClasses.has(key))
                    lineClasses.set(key, decorate(lineRange(line), { isWholeLine: true, className: cls }));
                return line;
            },
            /**
             * Removes only the requested comparison decoration.
             * @param {number|Object} line Line identifier returned by the adapter.
             * @param {string} where Decoration layer supplied when adding it.
             * @param {string} cls CSS class to remove.
             */
            removeLineClass: function (line, where, cls) {
                if (typeof line === "object") line = line.line;
                var key = line + ":" + where + ":" + cls,
                    mark = lineClasses.get(key);
                if (mark) mark.clear();
                lineClasses.delete(key);
            },
            /**
             * Adds a removable UTF-16 inline decoration between half-open positions.
             * @param {Object} from Inclusive zero-based line/ch position.
             * @param {Object} to Exclusive zero-based line/ch position.
             * @param {Object} options Inline className.
             * @returns {Object} Removable decoration handle.
             */
            markText: function (from, to, options) {
                var a = position(from),
                    b = position(to);
                return decorate(new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), {
                    inlineClassName: options.className
                });
            },
            /**
             * Replaces a clickable glyph and its translated tooltip at a physical line.
             * @param {number|Object} line Physical line or its handle.
             * @param {string} gutter Shared gutter identifier; Monaco uses its glyph margin.
             * @param {?HTMLElement} node Marker symbol, tooltip and click handler, or null to remove it.
             */
            setGutterMarker: function (line, gutter, node) {
                if (typeof line === "object") line = line.line;
                var old = markers.get(line);
                if (old) old.decoration.clear();
                markers.delete(line);
                if (!node) return;
                var kind =
                    node.textContent === "≠"
                        ? "changed"
                        : node.textContent === "+"
                          ? "added"
                          : node.textContent === "−"
                            ? "removed"
                            : "gap";
                markers.set(line, {
                    node: node,
                    decoration: decorate(lineRange(line), {
                        glyphMarginClassName: "nqq-compare-sign nqq-compare-sign-" + kind,
                        glyphMarginHoverMessage: { value: node.title }
                    })
                });
            },
            /**
             * Adds a text-free spacer before or after a line and returns a removal handle.
             * @param {number} line Physical line to attach the spacer to.
             * @param {HTMLElement} node Text-free spacer element.
             * @param {Object} options Height in pixels, above placement and mouse handling.
             * @returns {Object} Handle whose clear method removes the view zone.
             */
            addLineWidget: function (line, node, options) {
                var zone = { line: line, after: options.above ? line : line + 1, height: options.height };
                native.changeViewZones(function (accessor) {
                    zone.id = accessor.addZone({
                        afterLineNumber: zone.after,
                        heightInPx: zone.height,
                        domNode: node,
                        suppressMouseDown: !options.handleMouseEvents,
                        showInHiddenAreas: true
                    });
                });
                zones.push(zone);
                return {
                    clear: function () {
                        native.changeViewZones(function (accessor) {
                            accessor.removeZone(zone.id);
                        });
                        zones = zones.filter(item => item !== zone);
                    }
                };
            },
            /**
             * Places the cursor without revealing or scrolling the line.
             * @param {number} line Zero-based physical line.
             * @param {number} column Zero-based UTF-16 column.
             */
            setCursor: function (line, column) {
                native.setPosition({ lineNumber: number(line), column: column + 1 });
            },
            /**
             * Converts an LF-normalized UTF-16 offset even when the model uses CRLF.
             * @param {number} offset UTF-16 offset in the LF-normalized snapshot.
             * @returns {Object} Zero-based line/ch position, independent of model EOL.
             */
            posFromIndex: function (offset) {
                var prefix = model().getValue(monaco.editor.EndOfLinePreference.LF).slice(0, offset).split("\n");
                return { line: prefix.length - 1, ch: prefix[prefix.length - 1].length };
            },
            /** Seals an Undo boundary before or after a transferred difference. */
            changeGeneration: function () {
                native.pushUndoStop();
            },
            /**
             * Applies a minimal model edit while retaining native EOL and Undo history.
             * @param {string} text Replacement text.
             * @param {Object} from Inclusive zero-based line/ch position.
             * @param {Object} to Exclusive zero-based line/ch position.
             */
            replaceRange: function (text, from, to) {
                var a = position(from),
                    b = position(to);
                native.executeEdits("compare-merge", [
                    { range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: text }
                ]);
            },
            /**
             * Installs comparison keys while leaving inactive-session keys to Monaco.
             * @param {Object} bindings Key names mapped to conditional handlers.
             * A handler returns the backend pass sentinel when the key is unhandled.
             */
            addKeyMap: function (bindings) {
                // DOM capture keeps comparison shortcuts conditional on an active session.
                wrapper.addEventListener(
                    "keydown",
                    function (event) {
                        var parts = [];
                        if (event.shiftKey) parts.push("Shift");
                        if (event.ctrlKey) parts.push("Ctrl");
                        if (event.altKey) parts.push("Alt");
                        parts.push(event.key.replace("Arrow", ""));
                        var handler = bindings[parts.join("-")];
                        if (handler && handler() !== window.NqqCompareBackend.pass) {
                            event.preventDefault();
                            event.stopImmediatePropagation();
                        }
                    },
                    true
                );
            },
            /**
             * Connects native content, configuration, layout and scrolling notifications.
             * @param {string} event Shared presentation event name.
             * @param {Function} callback Listener retained for the lifetime of the editor page.
             */
            on: function (event, callback) {
                if (event === "change") native.onDidChangeModelContent(callback);
                else if (event === "scroll") native.onDidScrollChange(callback);
                else if (event === "viewportChange") native.onDidScrollChange(callback);
                else if (event === "refresh") native.onDidLayoutChange(callback);
                else if (event === "optionChange")
                    native.onDidChangeConfiguration(function () {
                        callback(null, "lineWrapping");
                    });
            }
        };
    }
    return {
        pass: {},
        /** Lazily attaches to the initialized Monaco editor, never to a replacement model. */
        getEditor: function () {
            if (typeof editor === "undefined" || !editor || !editor.getModel()) return null;
            if (!instance) instance = createAdapter(editor);
            return instance;
        }
    };
})();
