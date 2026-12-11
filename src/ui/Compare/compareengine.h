#pragma once

#include <QString>
#include <QVector>

#include <atomic>
#include <memory>

namespace Compare {
struct Options {
    bool ignoreWhitespace = false;
    bool ignoreCase = false;
    bool ignoreEmptyLines = false;
};
/** A single physical-line difference. A zero count represents an insertion boundary. */
struct Hunk {
    int leftStart = 0;
    int leftCount = 0;
    int rightStart = 0;
    int rightCount = 0;
};
/** Half-open UTF-16 ranges in the original, unnormalized editor lines. */
struct InlineChange {
    int leftFrom = 0;
    int leftTo = 0;
    int rightFrom = 0;
    int rightTo = 0;
};
struct InlineDiff {
    int leftLine = 0;
    int rightLine = 0;
    QVector<InlineChange> changes;
};
struct AlignedRow {
    int left = -1;
    int right = -1; // -1 denotes a visual gap, never a document line.
};
/** Physical rows from both editors, with spacer rows and navigation anchors. */
struct Alignment {
    QVector<AlignedRow> rows;
    QVector<int> hunkRows;
};
struct Result {
    QVector<Hunk> hunks;
    QVector<InlineDiff> inlineDiffs;
    Alignment alignment;
    int leftLines = 0;
    int rightLines = 0;
    QString error;
    bool cancelled = false;
};
/**
 * @brief Compares decoded editor text and maps differences back to physical lines.
 * @param left Original text, with LF line separators.
 * @param right Changed text, with LF line separators.
 * @param cancelled Shared cancellation flag, checked during bounded diff work.
 * @param options Normalization rules used only for matching, never for editing.
 * @return Differences, inline ranges and layout rows, or an error/cancelled result.
 */
Result calculate(const QString& left,
    const QString& right,
    const std::shared_ptr<std::atomic_bool>& cancelled,
    Options options = {});
/**
 * @brief Builds the destination text after transferring one difference.
 * @param left Original editor text.
 * @param right Changed editor text.
 * @param hunk Physical source/destination ranges from calculate().
 * @param leftToRight True to transfer left to right; false for the reverse direction.
 * @return Destination text with the original source row copied verbatim.
 * @throws std::invalid_argument If a range lies outside its document.
 */
QString mergedText(const QString& left, const QString& right, const Hunk& hunk, bool leftToRight);
/**
 * @brief Builds layout rows for an unfiltered, ordered line-diff script.
 * @param hunks Ordered differences in documents whose unchanged gaps have equal lengths.
 * @param leftLines Number of physical rows on the left.
 * @param rightLines Number of physical rows on the right.
 * @return Paired rows and the layout row at which each difference begins.
 * Use Result::alignment for comparisons that ignore empty lines.
 */
Alignment alignmentRows(const QVector<Hunk>& hunks, int leftLines, int rightLines);
/**
 * @brief Maps a physical line through the computed layout before height measurements arrive.
 * @param alignment Layout returned by calculate(), including ignored blank rows.
 * @param line Zero-based source line.
 * @param fromLeft True when mapping left to right.
 * @return The paired line, or the preceding destination line at a visual gap.
 */
int correspondingLine(const Alignment& alignment, int line, bool fromLeft);
/**
 * @brief Maps a line through an unfiltered line-diff script.
 * @param hunks Ordered differences with equal-length unchanged gaps.
 * @param line Zero-based source line.
 * @param fromLeft True when mapping left to right.
 * @return Corresponding destination line, clamped to a nonnegative index.
 */
int correspondingLine(const QVector<Hunk>& hunks, int line, bool fromLeft);
} // namespace Compare
