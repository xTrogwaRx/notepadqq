#include "Compare/compareengine.h"

#include <QCoreApplication>
#include <QStringList>

#include <iostream>
#include <random>
#include <stdexcept>
using namespace Compare;
/** Throws with a case-specific message when a regression invariant fails. */
static void require(bool ok, const char* what)
{
    if (!ok)
        throw std::runtime_error(what);
}
/** Runs an exact comparison and validates coverage, physical alignment and Unicode spans. */
static Result compare(const QString& a, const QString& b)
{
    auto r = calculate(a, b, std::make_shared<std::atomic_bool>(false));
    require(r.error.isEmpty() && !r.cancelled, "unexpected comparison failure");
    const auto av = a.split('\n'), bv = b.split('\n');
    int ai = 0, bi = 0;
    for (const auto& h : r.hunks) {
        require(h.leftStart >= ai && h.rightStart >= bi, "unordered hunks");
        require(h.leftCount >= 0 && h.rightCount >= 0 && h.leftCount + h.rightCount > 0, "invalid hunk");
        require(h.leftCount <= 1 && h.rightCount <= 1, "difference is not linewise");
        if (h.leftCount && h.rightCount)
            require(av[h.leftStart].trimmed().isEmpty() == bv[h.rightStart].trimmed().isEmpty(),
                "blank line paired with nonblank record");
        if (h.leftStart - ai != h.rightStart - bi) {
            std::cerr << "LEFT=" << a.toStdString() << "\nRIGHT=" << b.toStdString() << '\n';
            for (auto x : r.hunks)
                std::cerr << x.leftStart << "," << x.leftCount << " -> " << x.rightStart << "," << x.rightCount << '\n';
            require(false, "unequal unchanged gap");
        }
        while (ai < h.leftStart)
            require(av[ai++] == bv[bi++], "unchanged gap differs");
        ai += h.leftCount;
        bi += h.rightCount;
        require(ai <= av.size() && bi <= bv.size(), "hunk exceeds document");
    }
    require(av.size() - ai == bv.size() - bi, "unequal unchanged tail");
    while (ai < av.size())
        require(av[ai++] == bv[bi++], "unchanged tail differs");
    const auto aligned = alignmentRows(r.hunks, av.size(), bv.size());
    int nextA = 0, nextB = 0;
    require(aligned.hunkRows.size() == r.hunks.size(), "missing aligned hunk anchors");
    for (const auto& row : aligned.rows) {
        require(row.left >= 0 || row.right >= 0, "empty alignment row");
        if (row.left >= 0)
            require(row.left == nextA++, "alignment changed left line order");
        if (row.right >= 0)
            require(row.right == nextB++, "alignment changed right line order");
    }
    require(nextA == av.size() && nextB == bv.size(), "alignment dropped lines");
    for (const auto& line : r.inlineDiffs) {
        const auto& x = av[line.leftLine];
        const auto& y = bv[line.rightLine];
        int pa = 0, pb = 0;
        for (const auto& span : line.changes) {
            require(span.leftFrom >= pa && span.rightFrom >= pb && span.leftTo >= span.leftFrom &&
                        span.rightTo >= span.rightFrom,
                "invalid inline ranges");
            require(span.leftTo <= x.size() && span.rightTo <= y.size(), "inline range outside line");
            require(x.mid(pa, span.leftFrom - pa) == y.mid(pb, span.rightFrom - pb), "inline unchanged gap differs");
            for (int off : {span.leftFrom, span.leftTo})
                require(off == x.size() || !x[off].isLowSurrogate(), "split left surrogate");
            for (int off : {span.rightFrom, span.rightTo})
                require(off == y.size() || !y[off].isLowSurrogate(), "split right surrogate");
            pa = span.leftTo;
            pb = span.rightTo;
        }
        require(x.mid(pa) == y.mid(pb), "inline unchanged tail differs");
    }
    return r;
}
/** Runs the comparison and transfer regressions; returns nonzero on the first failure. */
int main(int argc, char** argv)
{
    QCoreApplication app(argc, argv);
    try {
        require(compare("", "").hunks.isEmpty(), "empty text mismatch");
        require(compare("a\nb", "a\nb").hunks.isEmpty(), "identical text mismatch");
        auto added = compare("a\nz", "a\ninsert\nz");
        require(
            added.hunks.size() == 1 && added.hunks[0].leftCount == 0 && added.hunks[0].rightCount == 1, "insertion");
        require(correspondingLine(added.hunks, 1, true) == 2, "scroll mapping past insertion");
        require(correspondingLine(added.hunks, 1, false) == 1, "scroll mapping inside insertion");
        auto removed = compare("a\ndelete\nz", "a\nz");
        require(removed.hunks.size() == 1 && removed.hunks[0].leftCount == 1 && removed.hunks[0].rightCount == 0,
            "deletion");
        require(compare("日本語 😀\nКириллица", "日本語 😃\nКириллица").hunks.size() == 1, "Unicode replacement");
        compare("a\n", "a");
        compare("", "x\ny");
        compare("x\ny", "");
        compare("x\nx\nx", "x\ny\nx\nx");
        // Repeated-line regression: optional upstream diff compaction can lose ranges.
        compare("11\n11\n6\n1\n7\n7\n8\n9\n10\n10\n6\n3\n5\n3\n9\n10\n0\n10\n8\n1\n8", "3\n9\n8");
        auto inlineMultiple = compare("alpha OLD middle RED end 123", "alpha NEW middle BLUE end 456");
        require(inlineMultiple.inlineDiffs.size() == 1 && inlineMultiple.inlineDiffs[0].changes.size() >= 3,
            "separate inline differences were merged");
        compare("a😀b 🐱 c", "a😃b 🐶 c");
        compare(QString(10000, 'a') + "😀", QString(10000, 'a') + "😃");
        auto begin = compare("tail", "insert1\ninsert2\ntail");
        const auto beginning = alignmentRows(begin.hunks, begin.leftLines, begin.rightLines);
        require(beginning.rows[0].left == -1 && beginning.rows[0].right == 0, "leading visual gap");
        auto end = compare("head\nextra", "head");
        const auto ending = alignmentRows(end.hunks, end.leftLines, end.rightLines);
        require(ending.rows.last().right == -1, "trailing visual gap");
        // Translations need positional record pairing, with physical blank lines separate.
        const QString japanese =
            "2,こんにちは<NEWLINE>お元気ですか\n2,これは二番です\n2,これは三番です\n2,これは四番です\n\n2,"
            "これは五番です\n0,最後の文章です\n";
        const QString english =
            "2,Hello<NEWLINE>how are you\n2,This is the second record\n2,This is the third record\n2,This is the "
            "fourth record\n2,This is the fifth record\n0,This is the last record\n";
        auto translated = compare(japanese, english);
        int addedCount = 0, removedCount = 0, changedCount = 0;
        for (const auto& h : translated.hunks) {
            addedCount += h.leftCount == 0;
            removedCount += h.rightCount == 0;
            changedCount += h.leftCount && h.rightCount;
            if (!h.rightCount)
                require(h.leftStart == 4, "translated blank deletion moved");
        }
        require(addedCount == 0 && removedCount == 1 && changedCount == 6, "translation blank deletion classification");
        auto insertedBlank = compare(japanese,
            english.left(english.indexOf("2,This is the fifth")) + "\n" +
                english.mid(english.indexOf("2,This is the fifth")));
        require(insertedBlank.hunks.size() == 6, "matching physical blank line should remain unchanged");
        auto addedTranslationBlank = compare(QString(japanese).replace("\n\n", "\n"),
            english.left(english.indexOf("2,This is the fifth")) + "\n" +
                english.mid(english.indexOf("2,This is the fifth")));
        int newBlanks = 0;
        for (const auto& h : addedTranslationBlank.hunks)
            if (!h.leftCount) {
                ++newBlanks;
                require(h.rightStart == 4, "translated blank insertion moved");
            }
        require(
            newBlanks == 1 && addedTranslationBlank.hunks.size() == 7, "translation blank insertion classification");
        auto beforeBlank = compare("head\n\ntail", "head\ninsert\n\ntail");
        require(
            beforeBlank.hunks.size() == 1 && !beforeBlank.hunks[0].leftCount && beforeBlank.hunks[0].rightStart == 1,
            "insertion before a blank line disturbed the blank anchor");
        auto emptyWithNewline = compare("", "x\ny\n");
        require(emptyWithNewline.hunks.size() == 2, "empty document's final blank was not preserved");
        compare(QString(japanese).replace("\n", "\r\n"), QString(english).replace("\n", "\r\n"));
        const QString oldRecords = "head\nitem_1 = old red\nitem_2 = old green\nitem_3 = old blue\ntail";
        const QString newRecords =
            "head\nitem_1 = new red\nEXTRA INSERTED RECORD\nitem_2 = new green\nitem_3 = new blue\ntail";
        auto extraRecord = compare(oldRecords, newRecords);
        int inserts = 0, replacements = 0;
        for (const auto& h : extraRecord.hunks) {
            if (!h.leftCount) {
                ++inserts;
                require(h.rightStart == 2, "record insertion moved to block end");
            }
            replacements += h.leftCount && h.rightCount;
        }
        require(inserts == 1 && replacements == 3, "inserted record classified as replacement");
        auto reverseRecords = compare(newRecords, oldRecords);
        int deletes = 0;
        for (const auto& h : reverseRecords.hunks)
            if (!h.rightCount) {
                ++deletes;
                require(h.leftStart == 2, "record deletion moved");
            }
        require(deletes == 1, "record deletion lost");
        auto many = compare("a\nb\nc", "x\ny\nz");
        require(many.hunks.size() == 3, "consecutive changed rows grouped in navigation");
        compare("top\n\n\nbottom", "top\n\nINSERT\n\nbottom");
        std::mt19937 random(4782);
        for (int test = 0; test < 400; ++test) {
            QStringList a, b;
            int na = random() % 80, nb = random() % 80;
            for (int i = 0; i < na; ++i)
                a << QString::number(random() % 12);
            for (int i = 0; i < nb; ++i)
                b << QString::number(random() % 12);
            compare(a.join('\n'), b.join('\n'));
        }
        auto normalized = [](const QString& text, Options options) {
            QStringList out;
            for (auto line : text.split('\n')) {
                if (options.ignoreEmptyLines && line.trimmed().isEmpty())
                    continue;
                if (options.ignoreWhitespace) {
                    QString compact;
                    for (auto ch : line)
                        if (!ch.isSpace())
                            compact += ch;
                    line = compact;
                }
                out.append(options.ignoreCase ? line.toCaseFolded() : line);
            }
            return out;
        };
        auto withOptions = [&](const QString& left, const QString& right, Options options) {
            auto r = calculate(left, right, std::make_shared<std::atomic_bool>(false), options);
            require(r.error.isEmpty() && !r.cancelled, "ignore comparison failed");
            const auto a = left.split('\n'), b = right.split('\n');
            require(r.hunks.isEmpty() == (normalized(left, options) == normalized(right, options)),
                "ignore matching differs from canonical text");
            require(r.alignment.hunkRows.size() == r.hunks.size(), "ignore missing hunk row");
            int ai = 0, bi = 0;
            for (const auto& row : r.alignment.rows) {
                if (row.left >= 0)
                    require(row.left == ai++, "ignored layout dropped/reordered left line");
                if (row.right >= 0)
                    require(row.right == bi++, "ignored layout dropped/reordered right line");
                require(row.left >= 0 || row.right >= 0, "ignore empty visual row");
            }
            require(ai == a.size() && bi == b.size(), "ignore lost physical lines");
            for (int i = 0; i < r.hunks.size(); ++i) {
                const auto& h = r.hunks[i];
                const auto& row = r.alignment.rows[r.alignment.hunkRows[i]];
                require(h.leftCount <= 1 && h.rightCount <= 1, "ignored comparison merged differences");
                require(row.left == (h.leftCount ? h.leftStart : -1) && row.right == (h.rightCount ? h.rightStart : -1),
                    "ignored hunk physical anchor");
                if (h.leftCount && h.rightCount)
                    require(normalized(a[h.leftStart], options) != normalized(b[h.rightStart], options),
                        "ignored-only changed hunk");
                if (options.ignoreEmptyLines) {
                    if (h.leftCount)
                        require(!a[h.leftStart].trimmed().isEmpty(), "ignored left blank is a difference");
                    if (h.rightCount)
                        require(!b[h.rightStart].trimmed().isEmpty(), "ignored right blank is a difference");
                }
            }
            for (const auto& line : r.inlineDiffs) {
                for (const auto& span : line.changes) {
                    require(span.leftFrom >= 0 && span.leftTo <= a[line.leftLine].size() && span.rightFrom >= 0 &&
                                span.rightTo <= b[line.rightLine].size(),
                        "ignore inline offset outside source");
                    for (int off : {span.leftFrom, span.leftTo})
                        require(off == a[line.leftLine].size() || !a[line.leftLine][off].isLowSurrogate(),
                            "ignored inline split left surrogate");
                    for (int off : {span.rightFrom, span.rightTo})
                        require(off == b[line.rightLine].size() || !b[line.rightLine][off].isLowSurrogate(),
                            "ignored inline split right surrogate");
                }
            }
            return r;
        };
        require(withOptions(" A\t B ", "AB", {true, false, false}).hunks.isEmpty(), "ignore whitespace");
        require(withOptions("ΑΒΓ𐐀", "αβγ𐐨", {false, true, false}).hunks.isEmpty(), "Unicode/astral case fold");
        require(withOptions("a\n\n\t \nb\n", "a\nb", {false, false, true}).hunks.isEmpty(),
            "ignore blank runs and final newline");
        require(withOptions("\n \n\t", "", {true, true, true}).hunks.isEmpty(), "all blank documents");
        auto filtered = withOptions(" A \n\n OLD X \n", "a\nnewY\n", {true, true, true});
        require(filtered.hunks.size() == 1 && filtered.hunks[0].leftStart == 2 && filtered.hunks[0].rightStart == 1,
            "ignored blanks shifted actual change");
        require(mergedText(" A \n\n OLD X \n", "a\nnewY\n", filtered.hunks[0], true) == "a\n OLD X \n",
            "merge copies original row with ignored whitespace intact");
        auto inlineIgnored = withOptions(" aa X bb ", "AA Y BB", {true, true, false});
        require(inlineIgnored.inlineDiffs.size() == 1 && inlineIgnored.inlineDiffs[0].changes.size() == 1,
            "ignored inline fragmentation");
        auto span = inlineIgnored.inlineDiffs[0].changes[0];
        require(span.leftFrom == 4 && span.leftTo == 5 && span.rightFrom == 3 && span.rightTo == 4,
            "ignored inline mapping highlights spaces or case-only changes");
        std::mt19937 optionsRandom(9174);
        const QStringList optionPool{"", " ", "\t", "A", "a", " A\t", "B", "b ", "😀X", "😀x", "日本"};
        for (int sample = 0; sample < 120; ++sample) {
            QStringList a, b;
            for (int i = 0, n = optionsRandom() % 9; i < n; ++i)
                a.append(optionPool[optionsRandom() % optionPool.size()]);
            for (int i = 0, n = optionsRandom() % 9; i < n; ++i)
                b.append(optionPool[optionsRandom() % optionPool.size()]);
            for (int mask = 0; mask < 8; ++mask)
                withOptions(a.join('\n'), b.join('\n'), {bool(mask & 1), bool(mask & 2), bool(mask & 4)});
        }
        struct MergeCase {
            QString left, right;
            Hunk h;
            QString toRight, toLeft;
        };
        const QVector<MergeCase> merges{{"a\nold\nz", "a\nnew\nz", {1, 1, 1, 1}, "a\nold\nz", "a\nnew\nz"},
            {"a\nz", "a\ninsert\nz", {1, 0, 1, 1}, "a\nz", "a\ninsert\nz"},
            {"a\nremoved\nz", "a\nz", {1, 1, 1, 0}, "a\nremoved\nz", "a\nz"},
            {"a\n\nz", "a\nz", {1, 1, 1, 0}, "a\n\nz", "a\nz"},
            {"a\nz", "a\n\nz", {1, 0, 1, 1}, "a\nz", "a\n\nz"},
            {"old\nbody", "body", {0, 1, 0, 0}, "old\nbody", "body"},
            {"body\nold", "body", {1, 1, 1, 0}, "body\nold", "body"},
            {"body\n", "body", {1, 1, 1, 0}, "body\n", "body"},
            {"", "x", {0, 1, 0, 1}, "", "x"},
            {"日本😀\n", "English😃\n", {0, 1, 0, 1}, "日本😀\n", "English😃\n"},
            {"a\nb\nc\nz", "a\nx\ny\nz", {1, 2, 1, 2}, "a\nb\nc\nz", "a\nx\ny\nz"}};
        for (const auto& c : merges) {
            require(mergedText(c.left, c.right, c.h, true) == c.toRight, "merge left to right");
            require(mergedText(c.left, c.right, c.h, false) == c.toLeft, "merge right to left");
        }
        bool rejectedRange = false;
        try {
            mergedText("a", "b", {-1, 1, 0, 1}, true);
        } catch (const std::invalid_argument&) {
            rejectedRange = true;
        }
        require(rejectedRange, "invalid merge range accepted");
        auto cancel = calculate("a", "b", std::make_shared<std::atomic_bool>(true));
        require(cancel.cancelled && cancel.hunks.isEmpty(), "cancelled result published");
        auto large = calculate(QString(16 * 1024 * 1024 + 1, 'x'), "", std::make_shared<std::atomic_bool>(false));
        require(!large.error.isEmpty(), "size limit ignored");
        std::cout << "PASS: diff boundaries, insert/delete/replace, Unicode, EOF, linewise translations, blank lines, "
                     "inserted/deleted records, 400 randomized diff/alignment/inline invariants, multiple inline "
                     "spans, surrogate boundaries, 960 ignore-options invariants, physical anchors, Unicode "
                     "normalization spans, bidirectional merge (blank/EOF/Unicode), cancellation and limits\n";
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
