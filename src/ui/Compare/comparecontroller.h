#pragma once
#include "compareengine.h"

#include <QFutureWatcher>
#include <QList>
#include <QPointer>
#include <QTimer>
#include <QVariantMap>

#include <array>
class MainWindow;
class TopEditorContainer;
class QAction;
class QLabel;
class QToolBar;
namespace EditorNS {
class Editor;
}

namespace Compare {
/** Owns one comparison session and coordinates the Qt UI, worker and editor pages. */
class Controller : public QObject {
    Q_OBJECT
public:
    /**
     * @brief Creates comparison actions and connects tab/lifecycle notifications.
     * @param window Parent window that owns the actions and toolbar.
     * @param container Container used to find and display the compared editors.
     */
    Controller(MainWindow* window, TopEditorContainer* container);
    /** Cancels background work before the controller is destroyed. */
    ~Controller() override;

private:
    MainWindow* m_window;
    TopEditorContainer* m_container;
    std::array<QPointer<EditorNS::Editor>, 2> m_editors;
    QList<QMetaObject::Connection> m_connections;
    QAction* m_first;
    QAction* m_previous;
    QAction* m_next;
    QAction* m_last;
    QAction* m_refresh;
    QAction* m_clear;
    QAction* m_copyRight;
    QAction* m_copyLeft;
    QLabel* m_summary;
    QToolBar* m_toolbar;
    QTimer m_debounce;
    QTimer m_snapshotTimeout;
    QTimer m_layoutDebounce;
    QFutureWatcher<Result> m_worker;
    std::shared_ptr<std::atomic_bool> m_cancel;
    Options m_options;
    Result m_result;
    Alignment m_alignment;
    // Layout epochs reject geometry replies from an earlier resize or presentation.
    quint64 m_layoutEpoch = 0;
    bool m_alignmentReady = false;
    std::array<QVariantList, 2> m_heights;
    std::array<double, 2> m_scales{1, 1};
    std::array<double, 2> m_paddingTop{0, 0};
    std::array<bool, 2> m_measured{false, false};
    std::array<bool, 2> m_aligned{false, false};
    // Revisions reject snapshots and diff results from earlier document contents.
    quint64 m_revision = 0;
    quint64 m_workerRevision = 0;
    int m_current = -1;
    bool m_mergeBusy = false;
    bool m_presented = false;
    bool m_active = false;
    bool m_ready = false;
    bool m_refreshPending = false;
    // Remains true after clear() until the existing watcher reports completion.
    bool m_workerBusy = false;
    std::array<QVariantMap, 2> m_snapshots;
    std::array<bool, 2> m_received{false, false};
    /**
     * @brief Creates the Tools actions, toolbar and summary label owned by the parent window.
     */
    void createActions();
    /**
     * @brief Configures edit/layout debouncing, snapshot timeouts and worker completion handling.
     */
    void configureTimers();
    /**
     * @brief Opens the document/options picker; accepted options are saved before starting a new pair.
     */
    void choose();
    /**
     * @brief Starts a pair, moving the right editor to a second pane when necessary.
     * @param left Original editor, already open in the container.
     * @param right Changed editor, distinct from left and open in the container.
     */
    void start(EditorNS::Editor* left, EditorNS::Editor* right);
    /**
     * @brief Ends the session, removes its presentation and invalidates pending callbacks.
     */
    void clear();
    /**
     * @brief Discards results for changed text and schedules a debounced comparison.
     */
    void invalidate();
    /**
     * @brief Requests both editor snapshots, waiting for an existing worker to finish first.
     */
    void refresh();
    /**
     * @brief Accepts one asynchronous snapshot if it still belongs to this revision.
     * @param side Editor index: 0 for left, 1 for right.
     * @param revision Document revision captured when the snapshot was requested.
     * @param snapshot Readiness and original text returned by the editor page.
     */
    void acceptSnapshot(int side, quint64 revision, QVariantMap snapshot);
    /**
     * @brief Consumes a completed diff, discarding stale results or presenting the current result.
     */
    void finish();
    /**
     * @brief Checks that both editors remain open in distinct panes.
     * @return True when the session can still be displayed side by side.
     */
    bool pairPresent() const;
    /**
     * @brief Checks that both compared tabs are selected in their panes.
     * @return True when comparison commands may operate on the visible pair.
     */
    bool pairVisible() const;
    /**
     * @brief Suspends or restores decorations on tab changes, or clears an invalid pair.
     */
    void syncPresentation();
    /**
     * @brief Selects the original comparison tabs in their respective panes.
     */
    void showPair();
    /**
     * @brief Transfers the selected difference after checking fresh snapshots of both documents.
     * @param leftToRight True to copy into the right editor; false into the left.
     */
    void merge(bool leftToRight);
    /**
     * @brief Enables transfer actions only for a selected difference in the visible, ready pair.
     */
    void updateMergeActions();
    /**
     * @brief Selects the adjacent difference, wrapping at document boundaries.
     * @param direction Negative for previous, positive for next.
     */
    void navigate(int direction);
    /**
     * @brief Selects a difference and scrolls both editors to its physical row.
     * @param index Zero-based difference index in the current result.
     */
    void navigateTo(int index);
    /**
     * @brief Requests natural line heights from both visible editors for a new layout epoch.
     */
    void requestLayout();
    /**
     * @brief Builds spacer plans after both editors report heights for the current epoch.
     * @param side Reporting editor index: 0 for left, 1 for right.
     * @param data Editor heights, device scale and padding in editor CSS pixels.
     */
    void receiveMetrics(int side, const QVariantMap& data);
    /**
     * @brief Handles navigation, edit, layout and scroll events from an editor page.
     * @param side Originating editor index: 0 for left, 1 for right.
     * @param type Editor bridge event name.
     * @param value Event payload, including revision and epoch where required.
     */
    void message(int side, const QString& type, const QVariant& value);
    /**
     * @brief Sends the current diff and translated labels to both editor pages.
     */
    void render();
    /**
     * @brief Updates difference counts, ignore-option hints and transfer availability.
     */
    void updateSummary();
    /**
     * @brief Updates navigation actions without enabling commands on suspended tabs.
     * @param enabled Whether the current comparison has navigable differences.
     */
    void setNavigationEnabled(bool enabled);
};
} // namespace Compare
