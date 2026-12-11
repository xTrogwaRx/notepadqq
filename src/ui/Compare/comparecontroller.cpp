#include "comparecontroller.h"

#include "include/EditorNS/editor.h"
#include "include/editortabwidget.h"
#include "include/mainwindow.h"
#include "include/nqqsettings.h"
#include "include/topeditorcontainer.h"

#include <QAction>
#include <QCheckBox>
#include <QComboBox>
#include <QDialog>
#include <QDialogButtonBox>
#include <QFormLayout>
#include <QIcon>
#include <QLabel>
#include <QMenuBar>
#include <QMessageBox>
#include <QPushButton>
#include <QToolBar>
#include <QVBoxLayout>
#include <QtConcurrent/QtConcurrentRun>

#include <algorithm>
#include <cmath>

namespace Compare {
using EditorNS::Editor;
Controller::Controller(MainWindow* window, TopEditorContainer* container)
    : QObject(window)
    , m_window(window)
    , m_container(container)
{
    createActions();
    configureTimers();

    // Tab transfer briefly removes/reparents the editor. Inspect the final
    // topology after the operation, including transfers that keep currentIndex.
    const auto tabsChanged = [this] { QTimer::singleShot(0, this, &Controller::syncPresentation); };
    connect(container, &TopEditorContainer::currentEditorChanged, this, tabsChanged);
    connect(container, &TopEditorContainer::editorAdded, this, tabsChanged);
}

void Controller::createActions()
{
    auto tools = new QMenu(tr("&Tools"), m_window->menuBar());
    tools->setObjectName("menuTools");
    m_window->menuBar()->insertMenu(m_window->menuBar()->actions().last(), tools);
    auto compare = tools->addAction(tr("Compare..."), this, &Controller::choose);
    compare->setObjectName("actionCompareFiles");
    compare->setShortcut(QKeySequence("Ctrl+Alt+C"));
    tools->addSeparator();
    m_first = tools->addAction(tr("First Difference"), this, [this] { navigateTo(0); });
    m_first->setObjectName("actionCompareFirst");
    m_first->setShortcut(QKeySequence("Ctrl+Alt+Home"));
    m_previous = tools->addAction(tr("Previous Difference"), this, [this] { navigate(-1); });
    m_previous->setObjectName("actionComparePrevious");
    m_previous->setShortcut(QKeySequence("Alt+Up"));
    m_next = tools->addAction(tr("Next Difference"), this, [this] { navigate(1); });
    m_next->setObjectName("actionCompareNext");
    m_next->setShortcut(QKeySequence("Alt+Down"));
    m_last = tools->addAction(tr("Last Difference"), this, [this] { navigateTo(m_result.hunks.size() - 1); });
    m_last->setObjectName("actionCompareLast");
    m_last->setShortcut(QKeySequence("Ctrl+Alt+End"));
    tools->addSeparator();
    m_copyRight = tools->addAction(tr("Copy Difference Left to Right"), this, [this] { merge(true); });
    m_copyRight->setObjectName("actionCompareCopyRight");
    m_copyRight->setShortcut(QKeySequence("Alt+Shift+Right"));
    m_copyLeft = tools->addAction(tr("Copy Difference Right to Left"), this, [this] { merge(false); });
    m_copyLeft->setObjectName("actionCompareCopyLeft");
    m_copyLeft->setShortcut(QKeySequence("Alt+Shift+Left"));
    tools->addSeparator();
    m_refresh = tools->addAction(tr("Recompare"), this, &Controller::invalidate);
    m_refresh->setObjectName("actionCompareRefresh");
    m_clear = tools->addAction(tr("Clear Comparison"), this, &Controller::clear);
    m_clear->setObjectName("actionCompareClear");
    m_toolbar = new QToolBar(tr("Compare"), m_window);
    m_toolbar->setObjectName("toolbarCompare");
    m_toolbar->setMovable(false);
    m_first->setIcon(QIcon(":/icons/notepadqq/scalable/compare-first.svg"));
    m_previous->setIcon(QIcon(":/icons/notepadqq/scalable/compare-previous.svg"));
    m_next->setIcon(QIcon(":/icons/notepadqq/scalable/compare-next.svg"));
    m_copyRight->setIcon(QIcon(":/icons/notepadqq/scalable/compare-copy-right.svg"));
    m_copyLeft->setIcon(QIcon(":/icons/notepadqq/scalable/compare-copy-left.svg"));
    m_last->setIcon(QIcon(":/icons/notepadqq/scalable/compare-last.svg"));
    for (auto action : {m_first, m_previous, m_next, m_last, m_refresh, m_clear})
        m_toolbar->addAction(action);
    m_toolbar->addSeparator();
    m_toolbar->addAction(m_copyRight);
    m_toolbar->addAction(m_copyLeft);
    m_toolbar->addSeparator();
    m_summary = new QLabel(m_toolbar);
    m_summary->setObjectName("compareSummary");
    m_summary->setMargin(5);
    m_toolbar->addWidget(m_summary);
    m_window->addToolBar(Qt::BottomToolBarArea, m_toolbar);
    m_toolbar->hide();
    connect(m_toolbar, &QToolBar::visibilityChanged, this, [this](bool visible) {
        if (visible && (!m_active || !pairVisible()))
            m_toolbar->hide();
    });
    setNavigationEnabled(false);
    m_clear->setEnabled(false);
    m_refresh->setEnabled(false);
}

void Controller::configureTimers()
{
    m_debounce.setSingleShot(true);
    m_debounce.setInterval(350);
    m_layoutDebounce.setSingleShot(true);
    m_layoutDebounce.setInterval(80);
    connect(&m_layoutDebounce, &QTimer::timeout, this, &Controller::requestLayout);
    m_snapshotTimeout.setSingleShot(true);
    m_snapshotTimeout.setInterval(8000);
    connect(&m_debounce, &QTimer::timeout, this, &Controller::refresh);
    connect(&m_snapshotTimeout, &QTimer::timeout, this, [this] {
        ++m_revision; // Invalidate late page callbacks.
        m_summary->setText(tr("Editor is not ready. Try Recompare."));
    });
    connect(&m_worker, &QFutureWatcher<Result>::finished, this, &Controller::finish);
}

Controller::~Controller()
{
    if (m_cancel)
        m_cancel->store(true);
}
void Controller::setNavigationEnabled(bool enabled)
{
    enabled = enabled && m_presented && pairVisible();
    m_first->setEnabled(enabled);
    m_last->setEnabled(enabled);
    m_previous->setEnabled(enabled);
    m_next->setEnabled(enabled);
    updateMergeActions();
}
bool Controller::pairPresent() const
{
    if (!m_editors[0] || !m_editors[1])
        return false;
    const auto left = m_container->tabWidgetFromEditor(m_editors[0]);
    const auto right = m_container->tabWidgetFromEditor(m_editors[1]);
    return left && right && left != right;
}
bool Controller::pairVisible() const
{
    if (!pairPresent())
        return false;
    for (auto editor : m_editors)
        if (m_container->tabWidgetFromEditor(editor)->currentEditor() != editor)
            return false;
    return true;
}
void Controller::syncPresentation()
{
    if (!m_active)
        return;
    if (!pairPresent()) {
        clear();
        return;
    }
    const bool visible = pairVisible();
    m_toolbar->setVisible(visible);
    m_refresh->setEnabled(visible);
    if (!visible) {
        m_mergeBusy = false;
        m_layoutDebounce.stop();
        m_alignmentReady = false;
        ++m_layoutEpoch;
        if (m_presented)
            for (auto editor : m_editors)
                editor->compareCommand("clear", QVariant());
        m_presented = false;
    } else if (m_ready && !m_presented) {
        render();
        m_layoutDebounce.start(0);
    } else if (m_ready)
        m_layoutDebounce.start();
    setNavigationEnabled(m_ready && !m_result.hunks.isEmpty());
}
void Controller::choose()
{
    QList<QPointer<Editor>> editors;
    for (auto editor : m_container->getOpenEditors())
        editors.append(editor);
    if (editors.size() < 2) {
        QMessageBox::information(m_window, tr("Compare"), tr("Open at least two documents to compare."));
        return;
    }
    QDialog dialog(m_window);
    dialog.setWindowTitle(tr("Compare Open Documents"));
    dialog.setObjectName("compareChooseDialog");
    dialog.resize(610, 180);
    auto layout = new QVBoxLayout(&dialog);
    auto hint = new QLabel(tr("Compare the current text, including unsaved changes.\n"
                              "Left: original document. Right: changed document."),
        &dialog);
    layout->addWidget(hint);
    auto form = new QFormLayout;
    auto leftDocument = new QComboBox(&dialog);
    auto rightDocument = new QComboBox(&dialog);
    leftDocument->setObjectName("compareLeftDocument");
    rightDocument->setObjectName("compareRightDocument");
    int activeIndex = 0;
    for (int i = 0; i < int(editors.size()); ++i) {
        auto editor = editors[i];
        auto tabs = m_container->tabWidgetFromEditor(editor);
        QString label = tabs->tabText(editor.data());
        if (!editor->filePath().isEmpty())
            label += " — " + editor->filePath().toDisplayString(QUrl::PreferLocalFile);
        leftDocument->addItem(label);
        rightDocument->addItem(label);
        if (editor == m_window->currentEditor())
            activeIndex = i;
    }
    rightDocument->setCurrentIndex(activeIndex);
    leftDocument->setCurrentIndex(activeIndex == 0 ? 1 : activeIndex - 1);
    form->addRow(tr("Left document:"), leftDocument);
    form->addRow(tr("Right document:"), rightDocument);
    layout->addLayout(form);
    auto& settings = NqqSettings::getInstance().Comparison;
    auto whitespace = new QCheckBox(tr("Ignore spaces and tabs"), &dialog);
    auto letterCase = new QCheckBox(tr("Ignore letter case"), &dialog);
    auto emptyLines = new QCheckBox(tr("Ignore empty lines"), &dialog);
    whitespace->setObjectName("compareIgnoreWhitespace");
    letterCase->setObjectName("compareIgnoreCase");
    emptyLines->setObjectName("compareIgnoreEmptyLines");
    whitespace->setChecked(settings.getIgnoreWhitespace());
    letterCase->setChecked(settings.getIgnoreCase());
    emptyLines->setChecked(settings.getIgnoreEmptyLines());
    emptyLines->setToolTip(tr("Also ignore lines containing only whitespace."));
    layout->addWidget(whitespace);
    layout->addWidget(letterCase);
    layout->addWidget(emptyLines);
    auto buttons = new QDialogButtonBox(QDialogButtonBox::Ok | QDialogButtonBox::Cancel, &dialog);
    layout->addWidget(buttons);
    auto valid = [=] {
        buttons->button(QDialogButtonBox::Ok)
            ->setEnabled(leftDocument->currentIndex() != rightDocument->currentIndex());
    };
    connect(leftDocument, &QComboBox::currentIndexChanged, &dialog, valid);
    connect(rightDocument, &QComboBox::currentIndexChanged, &dialog, valid);
    connect(buttons, &QDialogButtonBox::accepted, &dialog, &QDialog::accept);
    connect(buttons, &QDialogButtonBox::rejected, &dialog, &QDialog::reject);
    leftDocument->setFocus();
    if (dialog.exec() == QDialog::Accepted) {
        // A document can close while the modal picker processes application events.
        auto leftEditor = editors[leftDocument->currentIndex()];
        auto rightEditor = editors[rightDocument->currentIndex()];
        if (leftEditor && rightEditor && m_container->tabWidgetFromEditor(leftEditor) &&
            m_container->tabWidgetFromEditor(rightEditor)) {
            m_options = {whitespace->isChecked(), letterCase->isChecked(), emptyLines->isChecked()};
            settings.setIgnoreWhitespace(m_options.ignoreWhitespace);
            settings.setIgnoreCase(m_options.ignoreCase);
            settings.setIgnoreEmptyLines(m_options.ignoreEmptyLines);
            start(leftEditor.data(), rightEditor.data());
        }
    }
}
void Controller::start(Editor* left, Editor* right)
{
    clear();
    auto leftTabs = m_container->tabWidgetFromEditor(left);
    auto rightTabs = m_container->tabWidgetFromEditor(right);
    if (leftTabs == rightTabs) {
        EditorTabWidget* other = nullptr;
        for (int i = 0; i < m_container->count(); ++i) {
            auto tabs = qobject_cast<EditorTabWidget*>(m_container->widget(i));
            if (tabs && tabs != leftTabs) {
                other = tabs;
                break;
            }
        }
        if (!other)
            other = m_container->addTabWidget();
        other->transferEditorTab(false, rightTabs, rightTabs->indexOf(right));
        rightTabs = other;
    }
    m_container->setOrientation(Qt::Horizontal);
    m_container->insertWidget(0, leftTabs);
    m_container->insertWidget(1, rightTabs);
    m_container->setSizes(QList<int>(m_container->count(), std::max(200, m_container->width() / m_container->count())));
    m_editors = {left, right};
    m_active = true;
    m_toolbar->show();
    m_clear->setEnabled(true);
    m_refresh->setEnabled(true);
    for (int side = 0; side < 2; ++side) {
        auto e = m_editors[side];
        m_connections.append(connect(e, &Editor::contentChanged, this, &Controller::invalidate));
        m_connections.append(connect(e, &QObject::destroyed, this, &Controller::clear));
        m_connections.append(
            connect(e, &Editor::messageReceived, this, [this, side](const QString& msg, const QVariant& value) {
                message(side, msg, value);
            }));
    }
    showPair();
    invalidate();
    m_debounce.start(0);
}
void Controller::showPair()
{
    if (!pairPresent())
        return;
    for (auto e : m_editors) {
        auto tabs = m_container->tabWidgetFromEditor(e);
        tabs->setCurrentIndex(tabs->indexOf(e));
    }
}
void Controller::clear()
{
    m_presented = false;
    m_mergeBusy = false;
    m_active = m_ready = m_refreshPending = false;
    ++m_revision;
    m_debounce.stop();
    m_snapshotTimeout.stop();
    m_layoutDebounce.stop();
    m_alignmentReady = false;
    ++m_layoutEpoch;
    if (m_cancel)
        m_cancel->store(true);
    for (const auto& c : m_connections)
        disconnect(c);
    m_connections.clear();
    for (auto e : m_editors)
        if (e)
            e->compareCommand("clear", QVariant());
    m_editors = {};
    m_result = {};
    m_alignment = {};
    m_current = -1;
    setNavigationEnabled(false);
    m_clear->setEnabled(false);
    m_refresh->setEnabled(false);
    m_toolbar->hide();
}
void Controller::invalidate()
{
    if (!m_active)
        return;
    if (!pairPresent()) {
        clear();
        return;
    }
    ++m_revision;
    m_presented = false;
    m_mergeBusy = false;
    m_ready = false;
    m_refreshPending = true;
    m_snapshotTimeout.stop();
    m_layoutDebounce.stop();
    m_alignmentReady = false;
    ++m_layoutEpoch;
    if (m_cancel)
        m_cancel->store(true);
    setNavigationEnabled(false);
    for (auto e : m_editors)
        if (e)
            e->compareCommand("clear", QVariant());
    m_summary->setText(tr("Comparing…"));
    m_debounce.start();
}
void Controller::refresh()
{
    if (!m_active || !pairPresent()) {
        clear();
        return;
    }
    if (m_workerBusy) {
        m_refreshPending = true;
        return;
    }
    m_refreshPending = false;
    m_received = {false, false};
    m_snapshotTimeout.start();
    const auto revision = m_revision;
    QPointer<Controller> guard(this);
    for (int side = 0; side < 2; ++side)
        m_editors[side]->compareSnapshot([guard, side, revision](QVariantMap snapshot) {
            if (guard)
                guard->acceptSnapshot(side, revision, snapshot);
        });
}
void Controller::acceptSnapshot(int side, quint64 revision, QVariantMap snapshot)
{
    if (!m_active || revision != m_revision)
        return;
    if (!snapshot.value("ready").toBool())
        return; // Timeout gives a useful, non-blocking error.
    m_snapshots[side] = snapshot;
    m_received[side] = true;
    if (!m_received[0] || !m_received[1])
        return;
    m_snapshotTimeout.stop();
    m_cancel = std::make_shared<std::atomic_bool>(false);
    m_workerRevision = revision;
    m_workerBusy = true;
    m_worker.setFuture(QtConcurrent::run(&calculate,
        m_snapshots[0].value("text").toString(),
        m_snapshots[1].value("text").toString(),
        m_cancel,
        m_options));
}
void Controller::finish()
{
    m_workerBusy = false;
    if (!m_active)
        return;
    if (m_workerRevision != m_revision || m_refreshPending) {
        if (!m_debounce.isActive())
            m_debounce.start(0);
        return;
    }
    if (!pairPresent()) {
        clear();
        return;
    }
    m_result = m_worker.result();
    if (m_result.cancelled)
        return;
    if (!m_result.error.isEmpty()) {
        m_summary->setText(m_result.error);
        return;
    }
    m_current = -1;
    m_ready = true;
    m_alignment = m_result.alignment;
    syncPresentation();
    updateSummary();
}
void Controller::render()
{
    if (!m_ready || !pairVisible())
        return;
    m_presented = true;
    const QVariantMap labels{{"added", tr("Added line")},
        {"removed", tr("Removed line")},
        {"changed", tr("Changed line")},
        {"gap", tr("Difference in the other document")},
        {"match",
            m_options.ignoreWhitespace || m_options.ignoreCase || m_options.ignoreEmptyLines
                ? tr("No differences with ignore options")
                : tr("Documents match")},
        {"difference", tr("Difference %1 of %2")},
        {"overview", tr("Difference overview. Use arrows or Home and End to navigate.")}};
    QVariantList changes;
    for (const auto& h : m_result.hunks)
        changes.append(QVariantMap{{"leftStart", h.leftStart},
            {"leftCount", h.leftCount},
            {"rightStart", h.rightStart},
            {"rightCount", h.rightCount}});
    QVariantList hunkRows;
    for (int row : m_alignment.hunkRows)
        hunkRows.append(row);
    std::array<QVariantList, 2> inlineDiffs;
    for (const auto& line : m_result.inlineDiffs) {
        for (int side = 0; side < 2; ++side) {
            QVariantList ranges;
            for (const auto& r : line.changes) {
                const int from = side ? r.rightFrom : r.leftFrom, to = side ? r.rightTo : r.leftTo;
                if (to > from)
                    ranges.append(QVariant(QVariantList{from, to}));
            }
            inlineDiffs[side].append(QVariantMap{{"line", side ? line.rightLine : line.leftLine}, {"ranges", ranges}});
        }
    }
    for (int side = 0; side < 2; ++side)
        if (m_editors[side]) {
            QVariantList lines;
            for (const auto& row : m_alignment.rows)
                lines.append(side ? row.right : row.left);
            m_editors[side]->compareCommand("apply",
                QVariantMap{{"hunks", changes},
                    {"side", side},
                    {"token", QString::number(m_revision)},
                    {"text", m_snapshots[side].value("text")},
                    {"lines", lines},
                    {"hunkRows", hunkRows},
                    {"inlineDiffs", inlineDiffs[side]},
                    {"labels", labels},
                    {"currentIndex", m_current}});
        }
}
void Controller::updateSummary()
{
    updateMergeActions();
    QStringList ignored;
    if (m_options.ignoreWhitespace)
        ignored.append(tr("spaces and tabs"));
    if (m_options.ignoreCase)
        ignored.append(tr("letter case"));
    if (m_options.ignoreEmptyLines)
        ignored.append(tr("empty lines"));
    m_summary->setToolTip(ignored.isEmpty() ? QString() : tr("Ignoring: %1").arg(ignored.join(", ")));
    if (m_result.hunks.isEmpty()) {
        m_summary->setText(
            ignored.isEmpty() ? tr("Compare: documents match") : tr("Compare: no differences with ignore options"));
        return;
    }
    int added = 0, removed = 0, changed = 0;
    for (const auto& h : m_result.hunks) {
        changed += std::min(h.leftCount, h.rightCount);
        added += std::max(0, h.rightCount - h.leftCount);
        removed += std::max(0, h.leftCount - h.rightCount);
    }
    m_summary->setText(tr("Difference %1/%2  |  +%3 added, −%4 removed, ≠%5 changed")
            .arg(m_current < 0 ? QStringLiteral("—") : QString::number(m_current + 1))
            .arg(m_result.hunks.size())
            .arg(added)
            .arg(removed)
            .arg(changed));
}
void Controller::updateMergeActions()
{
    const bool enabled =
        m_ready && !m_mergeBusy && m_current >= 0 && m_current < m_result.hunks.size() && m_presented && pairVisible();
    m_copyRight->setEnabled(enabled);
    m_copyLeft->setEnabled(enabled);
}
void Controller::merge(bool leftToRight)
{
    if (!m_ready || m_mergeBusy || m_current < 0 || m_current >= m_result.hunks.size() || !pairVisible())
        return;
    showPair();
    m_mergeBusy = true;
    updateMergeActions();
    const auto revision = m_revision;
    const auto hunk = m_result.hunks[m_current];
    const auto expected = m_snapshots;
    auto snapshots = std::make_shared<std::array<QVariantMap, 2>>();
    auto received = std::make_shared<std::array<bool, 2>>(std::array<bool, 2>{false, false});
    QPointer<Controller> guard(this);
    QTimer::singleShot(8000, this, [this, revision] {
        if (m_revision == revision && m_mergeBusy) {
            m_mergeBusy = false;
            updateMergeActions();
            m_summary->setText(tr("Editor is not ready. Try Recompare."));
        }
    });
    for (int side = 0; side < 2; ++side) {
        m_editors[side]->compareSnapshot(
            [guard, snapshots, received, expected, revision, side, hunk, leftToRight](QVariantMap snapshot) {
                if (!guard || guard->m_revision != revision || !guard->m_mergeBusy || !guard->pairPresent())
                    return;
                if (!guard->pairVisible()) {
                    guard->m_mergeBusy = false;
                    guard->updateMergeActions();
                    return;
                }
                (*snapshots)[side] = snapshot;
                (*received)[side] = true;
                if (!(*received)[0] || !(*received)[1])
                    return;
                for (int pane = 0; pane < 2; ++pane) {
                    if (!(*snapshots)[pane].value("ready").toBool() ||
                        (*snapshots)[pane].value("text") != expected[pane].value("text")) {
                        guard->invalidate();
                        return;
                    }
                }
                const int destination = leftToRight ? 1 : 0;
                if ((*snapshots)[destination].value("readOnly").toBool()) {
                    guard->m_mergeBusy = false;
                    guard->updateMergeActions();
                    guard->m_summary->setText(tr("The destination document is read-only."));
                    return;
                }
                const auto text = mergedText(
                    expected[0].value("text").toString(), expected[1].value("text").toString(), hunk, leftToRight);
                if (text == expected[destination].value("text").toString()) {
                    // An empty document still has one display line; removing that
                    // placeholder may leave the same text and must not lock actions.
                    guard->m_mergeBusy = false;
                    guard->updateMergeActions();
                    return;
                }
                guard->m_editors[destination]->compareCommand("merge",
                    QVariantMap{{"token", QString::number(revision)},
                        {"expected", expected[destination].value("text")},
                        {"text", text}});
            });
    }
}
void Controller::navigate(int direction)
{
    if (!m_ready || !m_presented || !pairVisible() || m_result.hunks.isEmpty())
        return;
    const int n = m_result.hunks.size();
    navigateTo(m_current < 0 ? (direction > 0 ? 0 : n - 1) : (m_current + direction + n) % n);
}
void Controller::navigateTo(int index)
{
    if (!m_ready || index < 0 || index >= m_result.hunks.size() || !m_presented || !pairVisible())
        return;
    m_current = index;
    showPair();
    const auto& h = m_result.hunks[m_current];
    for (int side = 0; side < 2; ++side)
        m_editors[side]->compareCommand("navigate",
            QVariantMap{{"line", side ? h.rightStart : h.leftStart},
                {"count", side ? h.rightCount : h.leftCount},
                {"token", QString::number(m_revision)},
                {"row", m_alignment.hunkRows[index]},
                {"index", index}});
    updateSummary();
}
void Controller::requestLayout()
{
    if (!m_ready || !m_presented || !pairVisible())
        return;
    ++m_layoutEpoch;
    m_alignmentReady = false;
    m_measured = {false, false};
    m_aligned = {false, false};
    for (auto e : m_editors)
        e->compareCommand(
            "measure", QVariantMap{{"token", QString::number(m_revision)}, {"epoch", QString::number(m_layoutEpoch)}});
}
void Controller::receiveMetrics(int side, const QVariantMap& data)
{
    if (data.value("epoch").toString() != QString::number(m_layoutEpoch))
        return;
    const auto heights = data.value("heights").toList();
    if (heights.size() != m_alignment.rows.size())
        return;
    for (const auto& h : heights)
        if (!std::isfinite(h.toDouble()) || h.toDouble() < 0)
            return;
    const double scale = data.value("scale").toDouble(), top = data.value("paddingTop").toDouble();
    if (!std::isfinite(scale) || scale <= 0 || !std::isfinite(top) || top < 0)
        return;
    m_scales[side] = scale;
    m_paddingTop[side] = top;
    m_heights[side] = heights;
    m_measured[side] = true;
    if (!m_measured[0] || !m_measured[1])
        return;
    std::array<QVariantList, 2> targets, padding;
    const double commonTop = std::max(m_paddingTop[0] * m_scales[0], m_paddingTop[1] * m_scales[1]);
    std::array<double, 2> leading, offset;
    for (int pane = 0; pane < 2; ++pane) {
        leading[pane] = std::round(std::max(0.0, commonTop / m_scales[pane] - m_paddingTop[pane]));
        offset[pane] = (m_paddingTop[pane] + leading[pane]) * m_scales[pane];
    }
    for (int i = 0; i < heights.size(); ++i) {
        std::array<double, 2> end;
        for (int pane = 0; pane < 2; ++pane)
            end[pane] = offset[pane] + m_heights[pane][i].toDouble() * m_scales[pane];
        const double target = std::max(end[0], end[1]);
        for (int pane = 0; pane < 2; ++pane) {
            // CodeMirror measures widget heights with integer offsetHeight. Quantize
            // the cumulative position, not each independent row, to prevent drift.
            const double pad = std::round(std::max(0.0, (target - end[pane]) / m_scales[pane]));
            padding[pane].append(pad);
            targets[pane].append(m_heights[pane][i].toDouble() + pad);
            offset[pane] = end[pane] + pad * m_scales[pane];
        }
    }
    for (int pane = 0; pane < 2; ++pane)
        m_editors[pane]->compareCommand("align",
            QVariantMap{{"token", QString::number(m_revision)},
                {"epoch", QString::number(m_layoutEpoch)},
                {"heights", targets[pane]},
                {"padding", padding[pane]},
                {"leading", leading[pane]}});
}
void Controller::message(int side, const QString& type, const QVariant& value)
{
    if (type == "J_EVT_COMPARE_MERGE") {
        const auto data = value.toMap();
        if (m_ready && data.value("token").toString() == QString::number(m_revision))
            merge(data.value("leftToRight").toBool());
        return;
    }
    if (type == "J_EVT_COMPARE_MERGE_REJECTED") {
        const auto data = value.toMap();
        if (m_ready && data.value("token").toString() == QString::number(m_revision)) {
            m_mergeBusy = false;
            updateMergeActions();
            if (data.value("readOnly").toBool())
                m_summary->setText(tr("The destination document is read-only."));
            else
                invalidate();
        }
        return;
    }
    if (type == "J_EVT_COMPARE_DIRTY") {
        invalidate();
        return;
    }
    if (type == "J_EVT_COMPARE_NAVIGATE") {
        const auto event = value.toMap();
        if (m_ready && event.value("token").toString() == QString::number(m_revision)) {
            if (event.contains("index"))
                navigateTo(event.value("index").toInt());
            else if (event.value("edge").toString() == "first")
                navigateTo(0);
            else if (event.value("edge").toString() == "last")
                navigateTo(m_result.hunks.size() - 1);
            else
                navigate(event.value("direction").toInt() < 0 ? -1 : 1);
        }
        return;
    }
    if (!m_ready || !m_presented || !pairVisible())
        return;
    const auto data = value.toMap();
    if (data.value("token").toString() != QString::number(m_revision))
        return;
    if (type == "J_EVT_COMPARE_LAYOUT_INVALIDATED") {
        m_layoutDebounce.start();
        return;
    }
    if (type == "J_EVT_COMPARE_METRICS") {
        receiveMetrics(side, data);
        return;
    }
    if (type == "J_EVT_COMPARE_ALIGNED") {
        if (data.value("epoch").toString() == QString::number(m_layoutEpoch)) {
            m_aligned[side] = true;
            m_alignmentReady = m_aligned[0] && m_aligned[1];
        }
        return;
    }
    if (type != "J_EVT_COMPARE_SCROLL")
        return;
    // Don't pull hidden tabs around while the user is working on another document.
    for (auto e : m_editors) {
        auto tabs = m_container->tabWidgetFromEditor(e);
        if (tabs->currentEditor() != e)
            return;
    }
    if (m_alignmentReady && data.value("epoch").toString() == QString::number(m_layoutEpoch)) {
        m_editors[1 - side]->compareCommand("scroll", data);
        return;
    }
    m_editors[1 - side]->compareCommand("scroll",
        QVariantMap{{"line", correspondingLine(m_alignment, data.value("line").toInt(), side == 0)},
            {"fraction", data.value("fraction")},
            {"left", data.value("left")},
            {"token", QString::number(m_revision)}});
}
} // namespace Compare
