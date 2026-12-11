/* CodeMirror backend for the shared comparison presentation. */
window.NqqCompareBackend = {
    pass: CodeMirror.Pass,
    /** Returns the page editor after CodeMirror initialization. */
    getEditor: function () {
        return typeof editor !== "undefined" && editor ? editor : null;
    }
};
