#pragma once

#include <QString>
#include <QVector>
#include <atomic>
#include <memory>

namespace Compare {
struct Options {
    bool ignoreWhitespace = false, ignoreCase = false, ignoreEmptyLines = false;
};
struct Hunk {
    int leftStart = 0, leftCount = 0, rightStart = 0, rightCount = 0;
};
struct InlineChange {
    int leftFrom = 0, leftTo = 0, rightFrom = 0, rightTo = 0;
};
struct InlineDiff {
    int leftLine = 0, rightLine = 0;
    QVector<InlineChange> changes;
};
struct AlignedRow {
    int left = -1, right = -1; // -1 denotes a visual gap, never a document line.
};
struct Alignment {
    QVector<AlignedRow> rows;
    QVector<int> hunkRows;
};
struct Result {
    QVector<Hunk> hunks;
    QVector<InlineDiff> inlineDiffs;
    Alignment alignment;
    int leftLines = 0, rightLines = 0;
    QString error;
    bool cancelled = false;
};
Result calculate(const QString& left, const QString& right,
    const std::shared_ptr<std::atomic_bool>& cancelled, Options options = {});
QString mergedText(const QString& left, const QString& right, const Hunk& hunk, bool leftToRight);
Alignment alignmentRows(const QVector<Hunk>& hunks, int leftLines, int rightLines);
int correspondingLine(const Alignment& alignment, int line, bool fromLeft);
int correspondingLine(const QVector<Hunk>& hunks, int line, bool fromLeft);
}
