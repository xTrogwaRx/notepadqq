#include "compareengine.h"

#include <QHash>
#include <QCoreApplication>
#include <QStringList>
#include <algorithm>
#include <chrono>
#include <cstddef>
#include <stdexcept>
#include "vendor/diff.h"

namespace Compare {
namespace {
bool blankLine(const QString& line) { return line.trimmed().isEmpty(); }

// Build comparison keys without modifying editor text. Optional maps translate
// canonical UTF-16 spans back to physical editor offsets (including astral case).
QString comparisonKey(const QString& text, const Options& options, QVector<int>* starts = nullptr, QVector<int>* ends = nullptr, const std::function<void()>& check = {})
{
    QString result;
    for (int i = 0; i < text.size();) {
        if (check && (i & 1023) == 0) check();
        const int width = i + 1 < text.size() && text[i].isHighSurrogate() && text[i + 1].isLowSurrogate() ? 2 : 1;
        if (!options.ignoreWhitespace || !text[i].isSpace()) {
            const auto part = options.ignoreCase ? text.mid(i, width).toCaseFolded() : text.mid(i, width);
            result += part;
            if (starts) for (int k = 0; k < part.size(); ++k) { starts->append(i); ends->append(i + width); }
        }
        i += width;
    }
    return result;
}

struct LineProfile {
    QVector<quint32> grams;
    QString text;
};
LineProfile lineProfile(const QString& line)
{
    LineProfile out;
    out.text = line.trimmed().toCaseFolded();
    const int length = out.text.size();
    const int step = std::max(1, (length - 1 + 95) / 96);
    for (int i = 0; i + 1 < length; i += step)
        out.grams.append((quint32(out.text[i].unicode()) << 16) | out.text[i + 1].unicode());
    std::sort(out.grams.begin(), out.grams.end());
    return out;
}
double similarity(const LineProfile& a, const LineProfile& b)
{
    if (a.text == b.text) return 1;
    if (a.grams.isEmpty() || b.grams.isEmpty()) return 0;
    int i = 0, j = 0, common = 0;
    while (i < a.grams.size() && j < b.grams.size()) {
        if (a.grams[i] == b.grams[j]) { ++i; ++j; ++common; }
        else if (a.grams[i] < b.grams[j]) ++i;
        else ++j;
    }
    const double ratio = double(std::min(a.text.size(), b.text.size())) / std::max(a.text.size(), b.text.size());
    return (2.0 * common / (a.grams.size() + b.grams.size())) * std::min(1.0, ratio * 2);
}

// Match the shorter nonblank sequence to an ordered subsequence of the longer.
// This keeps translations paired even when the two languages share no words;
// similarity only decides where surplus nonblank records belong.
QVector<AlignedRow> recordPairs(const QStringList& a, const QStringList& b, const Hunk& h,
    const std::function<void()>& check, const std::chrono::steady_clock::time_point& budget)
{
    QVector<int> ai, bi;
    for (int i = h.leftStart; i < h.leftStart + h.leftCount; ++i) if (!blankLine(a[i])) ai.append(i);
    for (int i = h.rightStart; i < h.rightStart + h.rightCount; ++i) if (!blankLine(b[i])) bi.append(i);
    const bool leftShort = ai.size() <= bi.size();
    const auto& small = leftShort ? ai : bi;
    const auto& large = leftShort ? bi : ai;
    const auto& shortText = leftShort ? a : b;
    const auto& longText = leftShort ? b : a;
    const int n = small.size(), extra = large.size() - n;
    QVector<AlignedRow> out;
    auto append = [&](int si, int li) {
        const int shortLine = si < 0 ? -1 : small[si], longLine = li < 0 ? -1 : large[li];
        out.append(leftShort ? AlignedRow{shortLine, longLine} : AlignedRow{longLine, shortLine});
    };
    // Equal record counts need no textual resemblance or quadratic work.
    if (!n || !extra || int64_t(n + 1) * (extra + 1) > 2000000 || std::chrono::steady_clock::now() > budget) {
        for (int i = 0; i < large.size(); ++i) append(i < n ? i : -1, i);
        return out;
    }
    QVector<LineProfile> sp, lp;
    for (int i : small) sp.append(lineProfile(shortText[i]));
    for (int i : large) lp.append(lineProfile(longText[i]));
    const int width = extra + 1;
    std::vector<unsigned char> paired(size_t(n + 1) * width, 0);
    std::vector<double> previous(width, 0), current(width, 0);
    for (int i = 1; i <= n; ++i) {
        check();
        if (std::chrono::steady_clock::now() > budget) {
            for (int j = 0; j < large.size(); ++j) append(j < n ? j : -1, j);
            return out;
        }
        for (int k = 0; k <= extra; ++k) {
            if ((k & 255) == 0) check();
            const double pairCost = previous[k] + 1.0 - similarity(sp[i - 1], lp[i + k - 1]) + k * 0.000001;
            if (!k || pairCost <= current[k - 1]) {
                current[k] = pairCost;
                paired[size_t(i) * width + k] = 1;
            } else current[k] = current[k - 1];
        }
        previous.swap(current);
    }
    int i = n, k = extra;
    while (i || k) {
        if (i && paired[size_t(i) * width + k]) { append(i - 1, i + k - 1); --i; }
        else { append(-1, i + k - 1); --k; }
    }
    std::reverse(out.begin(), out.end());
    return out;
}

void refineLines(const QStringList& a, const QStringList& b, const Hunk& h, QVector<Hunk>& result,
    const std::function<void()>& check, const std::chrono::steady_clock::time_point& budget)
{
    const auto pairs = recordPairs(a, b, h, check, budget);
    int ai = h.leftStart, bi = h.rightStart;
    const int ae = ai + h.leftCount, be = bi + h.rightCount;
    auto blanks = [&](bool takeLeft, bool takeRight) {
        while ((takeLeft && ai < ae && blankLine(a[ai])) || (takeRight && bi < be && blankLine(b[bi]))) {
            check();
            const bool ab = ai < ae && blankLine(a[ai]), bb = bi < be && blankLine(b[bi]);
            if (ab && bb) {
                if (a[ai] != b[bi]) result.append({ai, 1, bi, 1});
                ++ai; ++bi;
            } else if (ab) result.append({ai++, 1, bi, 0});
            else result.append({ai, 0, bi++, 1});
        }
    };
    for (const auto& pair : pairs) {
        blanks(pair.left >= 0, pair.right >= 0);
        if (pair.left >= 0 && pair.right >= 0) {
            if (a[ai] != b[bi]) result.append({ai, 1, bi, 1});
            ++ai; ++bi;
        } else if (pair.left >= 0) result.append({ai++, 1, bi, 0});
        else result.append({ai, 0, bi++, 1});
    }
    blanks(true, true);
}

InlineDiff coarseInline(const QString& a, const QString& b, int leftLine, int rightLine)
{
    int start = 0, ae = a.size(), be = b.size();
    while (start < ae && start < be && a[start] == b[start]) ++start;
    if (start && start < a.size() && a[start].isLowSurrogate()) --start;
    while (ae > start && be > start && a[ae - 1] == b[be - 1]) { --ae; --be; }
    if (ae > start && ae < a.size() && a[ae].isLowSurrogate()) { ++ae; ++be; }
    return {leftLine, rightLine, {{start, ae, start, be}}};
}
InlineDiff compareInline(const QString& a, const QString& b, int leftLine, int rightLine,
    const std::function<void()>& check)
{
    // Bound optional character work independently of the document-level calculation.
    if (a.size() + b.size() > 8192) return coarseInline(a, b, leftLine, rightLine);
    check();
    using Char = hash_type<uint32_t>;
    auto encode = [](const QString& text, QVector<int>& offsets) {
        std::vector<Char> result;
        offsets.append(0);
        int utf16 = 0;
        for (auto point : text.toUcs4()) {
            result.emplace_back(point);
            utf16 += point > 0xffff ? 2 : 1;
            offsets.append(utf16);
        }
        return result;
    };
    QVector<int> aOffsets, bOffsets;
    const auto av = encode(a, aOffsets), bv = encode(b, bOffsets);
    DiffCalc<Char> diff(av, bv, check);
    const auto changes = diff(DiffAlg::MYERS);
    if (changes.size() > 512) return coarseInline(a, b, leftLine, rightLine);
    InlineDiff out {leftLine, rightLine, {}};
    for (const auto& h : changes)
        out.changes.append({aOffsets[h.a.s], aOffsets[h.a.e], bOffsets[h.b.s], bOffsets[h.b.e]});
    return out;
}
}
Result calculate(const QString& left, const QString& right,
    const std::shared_ptr<std::atomic_bool>& cancelled, Options options)
{
    Result out;
    // Bound memory and latency before constructing the line dictionaries.
    if (left.size() + right.size() > 16 * 1024 * 1024) {
        out.error = QCoreApplication::translate("Compare::Engine", "This comparison exceeds the current limit of 16 million characters.");
        return out;
    }
    const auto rawA = left.split('\n'), rawB = right.split('\n');
    out.leftLines = rawA.size();
    out.rightLines = rawB.size();
    if (rawA.size() > 100000 || rawB.size() > 100000) {
        out.error = QCoreApplication::translate("Compare::Engine", "This comparison exceeds the current limit of 100,000 lines per document.");
        return out;
    }
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
    const auto check = [&] {
        if (cancelled->load(std::memory_order_relaxed))
            throw std::runtime_error("cancelled");
        if (std::chrono::steady_clock::now() > deadline)
            throw std::runtime_error("timeout");
    };
    try {
        check();
        QStringList a, b;
        QVector<int> aLines, bLines;
        auto prepare = [&](const QStringList& raw, QStringList& keys, QVector<int>& lines) {
            for (int i = 0; i < raw.size(); ++i) {
                if ((i & 255) == 0) check();
                if (options.ignoreEmptyLines && blankLine(raw[i])) continue;
                lines.append(i);
                keys.append(options.ignoreWhitespace || options.ignoreCase ? comparisonKey(raw[i], options, nullptr, nullptr, check) : raw[i]);
            }
        };
        prepare(rawA, a, aLines);
        prepare(rawB, b, bLines);
        QHash<QString, uint64_t> ids;
        using Element = hash_type<uint64_t>;
        auto encode = [&](const QStringList& lines, bool rightSide) {
            std::vector<Element> result;
            result.reserve(lines.size());
            for (int i = 0; i < lines.size(); ++i) {
                if ((i & 1023) == 0) check();
                // Blank lines must not anchor unrelated translated paragraphs.
                // They are aligned explicitly, without ever pairing them with text.
                if (blankLine(lines[i])) { result.emplace_back(rightSide ? 2 : 1); continue; }
                auto it = ids.constFind(lines[i]);
                uint64_t id;
                if (it == ids.cend()) {
                    id = uint64_t(ids.size()) + 3;
                    ids.insert(lines[i], id);
                } else id = it.value();
                result.emplace_back(id);
            }
            return result;
        };
        const auto av = encode(a, false), bv = encode(b, true);
        DiffCalc<Element> diff(av, bv, check);
        // Keep the original edit script: the optional boundary compaction can
        // lose intervening ranges with repeated lines (covered by a regression test).
        const auto changes = diff(DiffAlg::MIXED, false, false);
        check();
        out.hunks.reserve(changes.size());
        const auto matchingBudget = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        for (const auto& h : changes) {
            check();
            refineLines(a, b, {int(h.a.s), int(h.a.len()), int(h.b.s), int(h.b.len())}, out.hunks, check, matchingBudget);
        }
        const auto logicalAlignment = alignmentRows(out.hunks, a.size(), b.size());
        const auto inlineDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        for (const auto& h : out.hunks) {
            check();
            if (!h.leftCount || !h.rightCount) continue;
            const int al = h.leftStart, bl = h.rightStart;
            InlineDiff spans;
            try {
                spans = compareInline(a[al], b[bl], aLines[al], bLines[bl], [&] {
                    check();
                    if (std::chrono::steady_clock::now() > inlineDeadline) throw std::runtime_error("inline budget");
                });
            } catch (const std::exception&) {
                check();
                spans = coarseInline(a[al], b[bl], aLines[al], bLines[bl]);
            }
            if (options.ignoreWhitespace || options.ignoreCase) {
                QVector<int> as, ae, bs, be;
                comparisonKey(rawA[aLines[al]], options, &as, &ae, check);
                comparisonKey(rawB[bLines[bl]], options, &bs, &be, check);
                auto map = [](int& from, int& to, const QVector<int>& starts, const QVector<int>& ends, int length) {
                    const int mappedFrom = from < starts.size() ? starts[from] : length;
                    to = to > from ? ends[to - 1] : mappedFrom;
                    from = mappedFrom;
                };
                for (auto& span : spans.changes) {
                    map(span.leftFrom, span.leftTo, as, ae, rawA[aLines[al]].size());
                    map(span.rightFrom, span.rightTo, bs, be, rawB[bLines[bl]].size());
                }
            }
            out.inlineDiffs.append(spans);
        }
        // Restore every physical row, including ignored blank runs, to the
        // layout without turning those gaps into selectable differences.
        QVector<int> logicalRows, leftBoundaries, rightBoundaries;
        int ai = 0, bi = 0;
        auto ignored = [&](int leftEnd, int rightEnd) {
            while (ai < leftEnd || bi < rightEnd) {
                check();
                out.alignment.rows.append({ai < leftEnd ? ai++ : -1, bi < rightEnd ? bi++ : -1});
            }
        };
        for (const auto& row : logicalAlignment.rows) {
            check();
            const int targetA = row.left < 0 ? -1 : aLines[row.left];
            const int targetB = row.right < 0 ? -1 : bLines[row.right];
            ignored(targetA < 0 ? ai : targetA, targetB < 0 ? bi : targetB);
            logicalRows.append(out.alignment.rows.size());
            leftBoundaries.append(ai); rightBoundaries.append(bi);
            out.alignment.rows.append({targetA, targetB});
            if (targetA >= 0) ++ai;
            if (targetB >= 0) ++bi;
        }
        ignored(rawA.size(), rawB.size());
        for (int i = 0; i < out.hunks.size(); ++i) {
            auto& h = out.hunks[i];
            const int row = logicalAlignment.hunkRows[i];
            h.leftStart = h.leftCount ? aLines[h.leftStart] : leftBoundaries[row];
            h.rightStart = h.rightCount ? bLines[h.rightStart] : rightBoundaries[row];
            out.alignment.hunkRows.append(logicalRows[row]);
        }
    } catch (const std::exception&) {
        out.hunks.clear();
        out.inlineDiffs.clear();
        out.alignment = {};
        out.cancelled = cancelled->load(std::memory_order_relaxed);
        if (!out.cancelled)
            out.error = QCoreApplication::translate("Compare::Engine", "The comparison took too long. Try smaller documents.");
    }
    return out;
}

QString mergedText(const QString& left, const QString& right, const Hunk& h, bool leftToRight)
{
    const auto source = (leftToRight ? left : right).split('\n');
    auto target = (leftToRight ? right : left).split('\n');
    const int sourceStart = leftToRight ? h.leftStart : h.rightStart;
    const int sourceCount = leftToRight ? h.leftCount : h.rightCount;
    const int targetStart = leftToRight ? h.rightStart : h.leftStart;
    const int targetCount = leftToRight ? h.rightCount : h.leftCount;
    if (sourceStart < 0 || sourceCount < 0 || sourceStart + sourceCount > source.size() ||
        targetStart < 0 || targetCount < 0 || targetStart + targetCount > target.size())
        throw std::invalid_argument("invalid merge range");
    for (int i = 0; i < targetCount; ++i) target.removeAt(targetStart);
    for (int i = 0; i < sourceCount; ++i) target.insert(targetStart + i, source[sourceStart + i]);
    return target.join('\n');
}

Alignment alignmentRows(const QVector<Hunk>& hunks, int leftLines, int rightLines)
{
    Alignment out;
    out.rows.reserve(leftLines + rightLines);
    int a = 0, b = 0;
    for (const auto& h : hunks) {
        while (a < h.leftStart && b < h.rightStart) out.rows.append({a++, b++});
        out.hunkRows.append(out.rows.size());
        for (int i = 0; i < std::max(h.leftCount, h.rightCount); ++i)
            out.rows.append({i < h.leftCount ? a + i : -1, i < h.rightCount ? b + i : -1});
        a += h.leftCount;
        b += h.rightCount;
    }
    while (a < leftLines || b < rightLines)
        out.rows.append({a < leftLines ? a++ : -1, b < rightLines ? b++ : -1});
    return out;
}

int correspondingLine(const Alignment& alignment, int line, bool fromLeft)
{
    int other = 0;
    for (const auto& row : alignment.rows) {
        const int own = fromLeft ? row.left : row.right, paired = fromLeft ? row.right : row.left;
        if (paired >= 0) other = paired;
        if (own == line) return other;
    }
    return other;
}

int correspondingLine(const QVector<Hunk>& hunks, int line, bool fromLeft)
{
    int offset = 0;
    for (const auto& h : hunks) {
        const int start = fromLeft ? h.leftStart : h.rightStart;
        const int count = fromLeft ? h.leftCount : h.rightCount;
        const int otherStart = fromLeft ? h.rightStart : h.leftStart;
        const int otherCount = fromLeft ? h.rightCount : h.leftCount;
        if (line < start) break;
        if (line < start + count)
            return otherStart + (otherCount ? std::min(otherCount - 1,
                int(int64_t(line - start) * otherCount / count)) : 0);
        offset = otherStart + otherCount - start - count;
    }
    return std::max(0, line + offset);
}
}
