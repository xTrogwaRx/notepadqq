=== MESSAGES ===

JS --> C++
----------

* J_EVT_READY()
  Notify when the editor is fully loaded.
* J_EVT_CONTENT_CHANGED()

Comparison (both editor engines)
-------------------------------

* C_FUN_COMPARE_SNAPSHOT(): returns `{ready, readOnly, text}` with LF-normalized text.
* C_CMD_COMPARE({command, data}): revision-checked presentation, layout, navigation or merge command.
* J_EVT_COMPARE_DIRTY(): discard presentation after an edit.
* J_EVT_COMPARE_NAVIGATE({token, index|direction|edge}): select a difference.
* J_EVT_COMPARE_MERGE({token, leftToRight}): request a checked transfer.
* J_EVT_COMPARE_MERGE_REJECTED({token, readOnly}): destination changed or became read-only.
* J_EVT_COMPARE_LAYOUT_INVALIDATED({token}): request fresh physical-line heights.
* J_EVT_COMPARE_METRICS({token, epoch, heights, scale, paddingTop}): measured row heights.
* J_EVT_COMPARE_ALIGNED({token, epoch}): alignment installed.
* J_EVT_COMPARE_SCROLL({token, epoch, row, rowFraction, atStart, line, fraction, left}): scroll anchor.

`compare.js` owns the shared presentation protocol. `compare-codemirror.js` exposes the
CodeMirror operations and `compare-monaco.js` implements those operations with Monaco
model decorations and view zones. Spacer zones never enter the document or Undo history.
