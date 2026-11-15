#pragma once
#include "compareengine.h"
#include <QFutureWatcher>
#include <QPointer>
#include <QTimer>
#include <QVariantMap>
#include <array>
class MainWindow;
class TopEditorContainer;
class QAction;
class QLabel;
class QToolBar;
namespace EditorNS { class Editor; }

namespace Compare {
class Controller : public QObject {
    Q_OBJECT
public:
    Controller(MainWindow* window, TopEditorContainer* container);
    ~Controller() override;
private:
    MainWindow* m_window;
    TopEditorContainer* m_container;
    std::array<QPointer<EditorNS::Editor>, 2> m_editors;
    QList<QMetaObject::Connection> m_connections;
    QAction *m_first, *m_previous, *m_next, *m_last, *m_refresh, *m_clear, *m_copyRight, *m_copyLeft;
    QLabel* m_summary;
    QToolBar* m_toolbar;
    QTimer m_debounce, m_snapshotTimeout, m_layoutDebounce;
    QFutureWatcher<Result> m_worker;
    std::shared_ptr<std::atomic_bool> m_cancel;
    Options m_options;
    Result m_result;
    Alignment m_alignment;
    quint64 m_layoutEpoch = 0;
    bool m_alignmentReady = false;
    std::array<QVariantList, 2> m_heights;
    std::array<double, 2> m_scales {1, 1}, m_paddingTop {0, 0};
    std::array<bool, 2> m_measured {false, false}, m_aligned {false, false};
    quint64 m_revision = 0;
    quint64 m_workerRevision = 0;
    int m_current = -1;
    bool m_mergeBusy = false, m_presented = false;
    bool m_active = false, m_ready = false, m_refreshPending = false, m_workerBusy = false;
    std::array<QVariantMap, 2> m_snapshots;
    std::array<bool, 2> m_received {false, false};
    void choose();
    void start(EditorNS::Editor* left, EditorNS::Editor* right);
    void clear();
    void invalidate();
    void refresh();
    void acceptSnapshot(int side, quint64 revision, QVariantMap snapshot);
    void finish();
    bool pairPresent() const;
    bool pairVisible() const;
    void syncPresentation();
    void showPair();
    void merge(bool leftToRight);
    void updateMergeActions();
    void navigate(int direction);
    void navigateTo(int index);
    void requestLayout();
    void receiveMetrics(int side, const QVariantMap& data);
    void message(int side, const QString& type, const QVariant& value);
    void render();
    void updateSummary();
    void setNavigationEnabled(bool enabled);
};
}
