import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';


import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';


export default class EditableWindowTitlesExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._customTitles = this._loadTitles();
        this._connectedPreviews = new Set();
        this._connectedWorkspaces = new Set();
        this._activeEditor = null;
        this._syncTimeout = null;

        Main.overview.connectObject(
            'showing', () => this._syncPreviews(),
            'hidden', () => {
                this._cancelEditor();
                this._disconnectAllPreviews();
            },
            this);

        global.workspace_manager.connectObject(
            'workspace-added', () => this._connectWorkspaceSignals(),
            'workspace-removed', () => this._connectWorkspaceSignals(),
            this);

        global.display.connectObject(
            'window-entered-monitor', () => {
                // sync once the actor is likely ready (150ms), then again after 400ms as a fallback
                this._scheduleSync(150, 400);
            },
            this);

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

        Main.overview.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        global.display.disconnectObject(this);

        for (const ws of this._connectedWorkspaces)
            ws.disconnectObject(this);

        this._connectedWorkspaces = null;
        this._connectedPreviews = null;
        this._activeEditor = null;
        this._customTitles = null;
        this._settings = null;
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

    _connectWorkspaceSignals() {
        const wsManager = global.workspace_manager;
        const n = wsManager.get_n_workspaces();

        const current = new Set();
        for (let i = 0; i < n; i++)
            current.add(wsManager.get_workspace_by_index(i));

        // disconnect signals for workspaces that no longer exist
        for (const ws of this._connectedWorkspaces) {
            if (!current.has(ws)) {
                ws.disconnectObject(this);
                this._connectedWorkspaces.delete(ws);
            }
        }

        for (const ws of current) {
            if (!ws || this._connectedWorkspaces.has(ws))
                continue;

            ws.connectObject('window-added', (_ws, metaWindow) => {
                const seq = metaWindow.get_stable_sequence();
                if (!this._customTitles.has(seq))
                    return;

                this._scheduleSync(150);
            }, this);

            this._connectedWorkspaces.add(ws);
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

    _loadTitles() {
        const titles = new Map();

        const stored = this._settings.get_value('custom-titles').deepUnpack();

        const liveSeqs = new Set(
            global.display.list_all_windows().map(w => w.get_stable_sequence()));

        for (const [k, v] of Object.entries(stored)) {
            const seq = Number(k);
            if (Number.isInteger(seq) && liveSeqs.has(seq))
                titles.set(seq, v);
        }

        // persist the pruned result so stale keys don't accumulate
        this._storeTitles(titles);

        return titles;
    }

    _storeTitles(titles) {
        const obj = {};
        for (const [k, v] of titles)
            obj[k] = v;

        this._settings.set_value(
            'custom-titles', new GLib.Variant('a{ss}', obj));
    }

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

        this._storeTitles(this._customTitles);
    }

    // #endregion

    // #region Preview Sync

    _syncPreviews() {
        this._connectWorkspaceSignals();

        const previews = this._getPreviews();
        const alive = new Set(previews);

        // remove stale previews
        for (const preview of [...this._connectedPreviews]) {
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

            if (this._connectedPreviews.has(preview))
                continue;

            preview.connectObject(
                'button-press-event', (_actor, event) => {
                    const state = event?.get_state?.() ?? 0;
                    const ctrl = Clutter.ModifierType.CONTROL_MASK;

                    if ((state & ctrl) !== 0) {
                        this._startEditor(preview);
                        return Clutter.EVENT_STOP;
                    }

                    return Clutter.EVENT_PROPAGATE;
                },
                'destroy', () => this._disconnectPreview(preview),
                this);

            // owned by the preview, so it auto-disconnects on preview destroy
            preview.metaWindow.connectObject(
                'notify::title', () => this._applyCustomTitle(preview),
                preview);

            this._connectedPreviews.add(preview);
        }
    }

    _disconnectPreview(preview) {
        if (this._activeEditor?.preview === preview)
            this._cancelEditor();

        if (!this._connectedPreviews.delete(preview))
            return;

        preview.disconnectObject(this);
        preview.metaWindow.disconnectObject(preview);
    }

    _disconnectAllPreviews() {
        for (const preview of [...this._connectedPreviews])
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
        const clutterText = entry.get_clutter_text();
        clutterText.set_line_wrap(false);
        clutterText.set_ellipsize(0);
        clutterText.y_align = Clutter.ActorAlign.CENTER;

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

        const [x, y] = label.get_transformed_position();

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
        clutterText.set_selection(0, -1);

        const commit = () => {
            if (this._activeEditor?.entry !== entry)
                return;

            this._saveCustomTitle(metaWindow, entry.get_text());
            this._applyCustomTitle(preview);
            this._cancelEditor();
        };

        const cancel = () => {
            if (this._activeEditor?.entry !== entry)
                return;

            this._cancelEditor();
        };

        // owned by the entry, so destroying it auto-disconnects everything
        clutterText.connectObject('activate', commit, entry);

        entry.connectObject(
            'key-focus-out', commit,
            'key-press-event', (_actor, event) => {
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
            },
            entry);

        preview.connectObject('destroy', cancel, entry);

        this._activeEditor = {
            entry,
            label,
            preview,
        };
    }

    _cancelEditor() {
        const editor = this._activeEditor;
        if (!editor)
            return;

        this._activeEditor = null;

        editor.label.opacity = 255;
        editor.entry.destroy();
    }

    // #endregion
}
