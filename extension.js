import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';


import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';


export default class EditableWindowTitlesExtension extends Extension {
    enable() {
        this._customTitles = new Map();
        this._previewSignals = new Map();
        this._wsSignals = new Map();
        this._activeEditor = null;
        this._overviewSignals = [];
        this._displaySignals = [];
        this._syncTimeout = null;

        this._overviewSignals.push([
            Main.overview,
            Main.overview.connect('showing', () => {
                this._syncPreviews();
            }),
        ]);

        this._overviewSignals.push([
            Main.overview,
            Main.overview.connect('hidden', () => {
                this._cancelEditor();
                this._disconnectAllPreviews();
            }),
        ]);

        const wsManager = global.workspace_manager;

        this._displaySignals.push([
            wsManager,
            wsManager.connect('workspace-added', () => this._connectWorkspaceSignals()),
        ]);

        this._displaySignals.push([
            wsManager,
            wsManager.connect('workspace-removed', () => this._connectWorkspaceSignals()),
        ]);

        const display = global.display;
        this._displaySignals.push([
            display,
            display.connect('window-entered-monitor', (_dpy, _monitorIndex, _metaWindow) => {
                // sync once the actor is likely ready (150ms), then again after 400ms as a fallback
                this._scheduleSync(150, 400);
            }),
        ]);

        this._connectWorkspaceSignals();
        this._syncPreviews();
    }

    disable() {
        this._cancelEditor();
        this._disconnectAllPreviews();

        // if the extension is disabled while a sync is pending, cancel it
        if (this._syncTimeout) {
            GLib.source_remove(this._syncTimeout);
            this._syncTimeout = null;
        }

        this._disconnectSignals(this._overviewSignals);
        this._disconnectSignals(this._displaySignals);
        this._disconnectSignals(this._wsSignals);

        this._overviewSignals = [];
        this._displaySignals = [];
        this._wsSignals = null;
        this._previewSignals = null;
        this._activeEditor = null;
        this._customTitles = null;
    }

    // #region Signal Management

    _scheduleSync(delay, next = null) {
        // if a sync is already pending, cancel it
        if (this._syncTimeout) {
            GLib.source_remove(this._syncTimeout);
            this._syncTimeout = null;
        }

        this._syncTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._syncTimeout = null;
            this._syncPreviews();

            if (next !== null)
                this._scheduleSync(next);

            return GLib.SOURCE_REMOVE;
        });
    }

    _safeDisconnect(obj, id) {
        try {
            obj.disconnect(id);
        } catch {
            // actor may already be finalized
        }
    }

    _disconnectSignals(signals) {
        for (const [obj, id] of signals ?? [])
            this._safeDisconnect(obj, id);
    }

    _connectWorkspaceSignals() {
        const wsManager = global.workspace_manager;
        const n = wsManager.get_n_workspaces();

        const current = new Set();
        for (let i = 0; i < n; i++)
            current.add(wsManager.get_workspace_by_index(i));

        // disconnect signals for workspaces that no longer exist
        for (const [ws, id] of this._wsSignals) {
            if (!current.has(ws)) {
                this._safeDisconnect(ws, id);
                this._wsSignals.delete(ws);
            }
        }

        for (const ws of current) {
            if (!ws || this._wsSignals.has(ws))
                continue;

            const id = ws.connect('window-added', (_ws, metaWindow) => {
                const seq = metaWindow.get_stable_sequence();
                if (!this._customTitles.has(seq))
                    return;

                this._scheduleSync(150);
            });

            this._wsSignals.set(ws, id);
        }
    }

    // #endregion

    // #region Discover Previews

    _getWorkspaces(display) {
        const workspaces = [];

        const views =
            display?._workspacesViews ??
            display?._workspaceViews;

        if (!Array.isArray(views))
            return workspaces;

        for (const view of views) {
            if (!view)
                continue;

            // primary screen, array of workspaces
            if (Array.isArray(view._workspaces)) {
                workspaces.push(...view._workspaces.filter(Boolean));
                continue;
            }

            // secondary screen, single workspace
            const singleWs = view._workspace ?? view._workspaceActor;
            if (singleWs) {
                workspaces.push(singleWs);
                continue;
            }

            // fallback: search children for workspace-like actors
            this._findWorkspacesInActor(view, workspaces);
        }

        return workspaces;
    }

    _findWorkspacesInActor(actor, workspaces, depth = 0) {
        if (!actor || depth > 3)
            return;

        // if this actor has _windows array, treat it as a workspace
        if (Array.isArray(actor._windows) && !workspaces.includes(actor)) {
            workspaces.push(actor);
            return;
        }

        // check children
        const children = actor.get_children?.() ?? [];
        for (const child of children) {
            this._findWorkspacesInActor(child, workspaces, depth + 1);
        }
    }

    _getPreviews() {
        const controls = Main.overview?._overview?._controls;
        const display =
            controls?._workspacesDisplay ??
            controls?._workspaceDisplay;

        const previews = [];

        const workspaces = this._getWorkspaces(display);

        for (const ws of workspaces) {
            const windows = ws?._windows;

            if (!Array.isArray(windows))
                continue;

            for (const preview of windows) {
                if (preview?.metaWindow)
                    previews.push(preview);
            }
        }

        return previews;
    }

    _getTitleLabel(preview) {
        return preview?._title ?? preview?._titleLabel ?? null;
    }

    _isAlive(actor) {
        try {
            return !!(actor && !actor.is_finalized?.() && actor.get_stage());
        } catch {
            return false;
        }
    }

    // #endregion

    // #region Store Custom Titles

    _applyCustomTitle(preview) {
        const metaWindow = preview?.metaWindow;
        const label = this._getTitleLabel(preview);

        if (!metaWindow || !label)
            return;

        const key = metaWindow.get_stable_sequence();
        const custom = this._customTitles.get(key);

        if (typeof custom === 'string' && custom.length > 0)
            label.text = custom;
    }

    _saveCustomTitle(metaWindow, text) {
        const trimmed = String(text ?? '').trim();
        const key = metaWindow.get_stable_sequence();

        if (trimmed)
            this._customTitles.set(key, trimmed);
        else
            this._customTitles.delete(key);
    }

    // #endregion

    // #region Preview Sync

    _syncPreviews() {
        this._connectWorkspaceSignals();

        const previews = this._getPreviews();
        const alive = new Set(previews);

        // remove stale previews
        for (const preview of this._previewSignals.keys()) {
            if (!alive.has(preview))
                this._disconnectPreview(preview);
        }

        for (const preview of previews) {
            if (!this._isAlive(preview))
                continue;

            const label = this._getTitleLabel(preview);
            if (!label || !this._isAlive(label))
                continue;

            // re-apply in case the title changed while hidden
            this._applyCustomTitle(preview);

            if (this._previewSignals.has(preview))
                continue;

            const signals = [];

            signals.push([
                preview,
                preview.connect('button-press-event', (_actor, event) => {
                    const state = event?.get_state?.() ?? 0;
                    const ctrl = Clutter.ModifierType.CONTROL_MASK;

                    if ((state & ctrl) !== 0) {
                        this._startEditor(preview);
                        return Clutter.EVENT_STOP;
                    }

                    return Clutter.EVENT_PROPAGATE;
                }),
            ]);

            signals.push([
                preview,
                preview.connect('destroy', () => {
                    this._disconnectPreview(preview);
                }),
            ]);

            signals.push([
                preview.metaWindow,
                preview.metaWindow.connect('notify::title', () => {
                    this._applyCustomTitle(preview);
                }),
            ]);

            this._previewSignals.set(preview, signals);
        }
    }

    _disconnectPreview(preview) {
        if (this._activeEditor?.preview === preview)
            this._cancelEditor();

        const signals = this._previewSignals.get(preview);
        if (!signals)
            return;

        this._disconnectSignals(signals);
        this._previewSignals.delete(preview);
    }

    _disconnectAllPreviews() {
        for (const preview of [...this._previewSignals.keys()])
            this._disconnectPreview(preview);
    }

    // #endregion

    // #region Label Editing

    _createEntry(x, y, width, labelHeight, text) {
        const entry = new St.Entry({
            text,
            style_class: 'editable-window-title-entry',
            can_focus: true,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const overlayParent = Main.layoutManager?.overviewGroup ?? Main.uiGroup;
        overlayParent.add_child(entry);

        const entryHeight = entry.get_preferred_height(-1)[1];
        const yOffset = Math.round((labelHeight - entryHeight) / 2);
        entry.set_size(Math.max(width, 80), entryHeight);
        entry.set_position(x, y + yOffset);

        // ensure the inner ClutterText isn't clipped
        try {
            const clutterText = entry.get_clutter_text();
            clutterText.set_line_wrap(false);
            clutterText.set_ellipsize(0);
            clutterText.y_align = Clutter.ActorAlign.CENTER;
        } catch {
            // styling is non-fatal
        }

        return entry;
    }

    _startEditor(preview) {
        if (!this._isAlive(preview))
            return;

        const label = this._getTitleLabel(preview);
        const metaWindow = preview.metaWindow;

        if (!label || !metaWindow || !this._isAlive(label))
            return;

        this._cancelEditor();

        let x = 0;
        let y = 0;

        try {
            [x, y] = label.get_transformed_position();
        } catch {
            // position unavailable
        }

        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;

        const labelWidth = label.get_width();
        const labelHeight = label.get_height();

        const currentTitle =
            this._customTitles.get(metaWindow.get_stable_sequence()) ??
            metaWindow.get_title?.() ??
            '';

        const entry = this._createEntry(x, y, labelWidth, labelHeight, currentTitle);

        label.opacity = 0;

        entry.grab_key_focus();

        const clutterText = entry.get_clutter_text();

        try {
            clutterText.set_selection(0, -1);
        } catch {
            // selection unavailable
        }

        const signals = [];

        const commit = () => {
            if (this._activeEditor?.entry !== entry)
                return;

            try {
                this._saveCustomTitle(metaWindow, entry.get_text());
            } catch {
                // ignore read/save failures on a dying entry
            }

            this._applyCustomTitle(preview);
            this._cancelEditor();
        };

        const cancel = () => {
            if (this._activeEditor?.entry !== entry)
                return;

            this._cancelEditor();
        };

        signals.push([
            clutterText,
            clutterText.connect('activate', commit),
        ]);

        signals.push([
            entry,
            entry.connect('key-focus-out', commit),
        ]);

        signals.push([
            entry,
            entry.connect('key-press-event', (_actor, event) => {
                const sym = event.get_key_symbol();

                if (sym === Clutter.KEY_Escape) {
                    cancel();
                    return Clutter.EVENT_STOP;
                }

                if (
                    sym === Clutter.KEY_Return ||
                    sym === Clutter.KEY_KP_Enter
                ) {
                    commit();
                    return Clutter.EVENT_STOP;
                }

                return Clutter.EVENT_PROPAGATE;
            }),
        ]);

        signals.push([
            preview,
            preview.connect('destroy', cancel),
        ]);

        this._activeEditor = {
            entry,
            label,
            preview,
            signals,
        };
    }

    _cancelEditor() {
        const editor = this._activeEditor;
        if (!editor)
            return;

        this._activeEditor = null;

        this._disconnectSignals(editor.signals);

        try {
            editor.label.opacity = 255;
        } catch {
            // label already gone
        }

        try {
            if (editor.entry.get_parent?.() && this._isAlive(editor.entry))
                editor.entry.destroy();
        } catch {
            // entry already destroyed
        }
    }

    // #endregion
}
