import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {bindTactileButton} from '../../bento/tactile.js';
import {contrastOnHex, hexToRgbaCss, PaletteWatcher} from '../../palette.js';

function isPureQuickToggle(actor) {
    if (!actor)
        return false;
    return actor instanceof QuickSettings.QuickToggle &&
        !(actor instanceof QuickSettings.QuickMenuToggle) &&
        !actor.menu;
}

function findBackgroundAppsToggle(grid) {
    return grid?.get_children().find(
        c => c.constructor?.name === 'BackgroundAppsToggle' ||
            (c instanceof QuickSettings.QuickToggle &&
             !(c instanceof QuickSettings.QuickMenuToggle) &&
             Boolean(c.menu))
    ) ?? null;
}

export class QuickTogglesModule {
    constructor() {
        this._destroyed = false;
        this._attached = false;
        this._retryId = 0;
        this._rebuildIdleId = 0;
        this._gridAddId = 0;
        this._menuOpenId = 0;
        this._startupId = 0;
        this._hoveredToggle = null;
        this._adopted = []; // [{toggle, signals}]
        this._buttons = []; // [{toggle, btn, icon}]
    }

    enable() {
        this._destroyed = false;
        this._paletteWatcher = new PaletteWatcher(pal => this._applyPalette(pal), 'Bocchi Quick Toggles');
        this._palette = this._paletteWatcher.palette;
        this._tryAttach();
    }

    _tryAttach() {
        if (this._destroyed || this._attached)
            return;

        const qs = Main.panel.statusArea.quickSettings;
        const grid = qs?.menu?._grid;
        if (!qs?.menu || !grid) {
            if (!this._retryId) {
                this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    this._retryId = 0;
                    this._tryAttach();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }

        this._attached = true;
        this._qsMenu = qs.menu;
        this._grid = grid;

        this._buildWidget();

        // Insert our compact bar spanning 2 columns right above BackgroundAppsToggle (if present)
        const bgToggle = findBackgroundAppsToggle(grid);
        qs.menu.addItem(this._root, 2);
        if (bgToggle && bgToggle.get_parent() === grid)
            grid.set_child_below_sibling(this._root, bgToggle);

        this._scanGrid();

        this._gridAddId = grid.connect('child-added', (_g, child) => {
            if (this._destroyed || child === this._root)
                return;
            if (isPureQuickToggle(child)) {
                this._adoptToggle(child);
                this._scheduleRebuild();
            } else if (findBackgroundAppsToggle(grid) === child && this._root?.get_parent() === grid) {
                grid.set_child_below_sibling(this._root, child);
            }
        });

        if (Main.layoutManager._startingUp) {
            this._startupId = Main.layoutManager.connect('startup-complete', () => {
                if (this._startupId) {
                    Main.layoutManager.disconnect(this._startupId);
                    this._startupId = 0;
                }
                if (this._destroyed)
                    return;
                const bg = findBackgroundAppsToggle(this._grid);
                if (bg && bg.get_parent() === this._grid && this._root?.get_parent() === this._grid)
                    this._grid.set_child_below_sibling(this._root, bg);
                this._scanGrid();
                this._rebuildBar();
            });
        }

        this._menuOpenId = qs.menu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen) {
                this._hoveredToggle = null;
                for (const ref of this._buttons)
                    this._styleButton(ref);
                this._syncHeaderText();
            } else {
                const before = this._adopted.length;
                this._scanGrid();
                const bg = findBackgroundAppsToggle(this._grid);
                if (bg && bg.get_parent() === this._grid && this._root?.get_parent() === this._grid)
                    this._grid.set_child_below_sibling(this._root, bg);
                if (this._adopted.length !== before || this._buttons.length === 0)
                    this._rebuildBar();
                else
                    this._syncHeaderText();
            }
        });

        this._rebuildBar();
    }

    _buildWidget() {
        this._root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bqt-root',
            x_expand: true,
            visible: false,
        });

        const header = new St.BoxLayout({
            style_class: 'bqt-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLbl = new St.Label({
            text: 'Atalhos rápidos',
            style_class: 'bqt-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._liveLbl = new St.Label({
            text: '',
            style_class: 'bqt-live',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._liveLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        header.add_child(this._titleLbl);
        header.add_child(this._liveLbl);
        this._root.add_child(header);

        this._bar = new St.BoxLayout({
            style_class: 'bqt-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._root.add_child(this._bar);

        // Hidden stash keeps adopted native QuickToggles alive so GNOME's own
        // hardware/setting visibility bindings keep updating `toggle.visible`.
        this._stash = new St.Widget({
            visible: false,
            reactive: false,
        });
        this._root.add_child(this._stash);
    }

    _scanGrid() {
        if (!this._grid)
            return;
        for (const child of [...this._grid.get_children()]) {
            if (child === this._root)
                continue;
            if (isPureQuickToggle(child))
                this._adoptToggle(child);
        }
    }

    _adoptToggle(toggle) {
        if (this._adopted.some(entry => entry.toggle === toggle))
            return;

        const parent = toggle.get_parent();
        if (parent === this._grid) {
            this._grid.remove_child(toggle);
            this._stash.add_child(toggle);
        } else if (parent !== this._stash) {
            return;
        }

        const entry = {toggle, signals: []};
        entry.signals.push(
            toggle.connect('notify::visible', () => this._scheduleRebuild()),
            toggle.connect('notify::checked', () => this._syncButtonFor(toggle)),
            toggle.connect('notify::title', () => this._syncButtonFor(toggle)),
            toggle.connect('notify::icon-name', () => this._syncButtonFor(toggle)),
            toggle.connect('notify::gicon', () => this._syncButtonFor(toggle)),
            toggle.connect('destroy', () => {
                this._forgetEntry(entry);
                this._scheduleRebuild();
            })
        );
        this._adopted.push(entry);
    }

    _forgetEntry(entry) {
        const idx = this._adopted.indexOf(entry);
        if (idx >= 0)
            this._adopted.splice(idx, 1);
        for (const id of entry.signals) {
            try {
                entry.toggle.disconnect(id);
            } catch {
                /* Already disposed. */
            }
        }
        entry.signals = [];
        if (this._hoveredToggle === entry.toggle)
            this._hoveredToggle = null;
    }

    _scheduleRebuild() {
        if (this._rebuildIdleId || this._destroyed)
            return;
        this._rebuildIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildIdleId = 0;
            if (!this._destroyed)
                this._rebuildBar();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rebuildBar() {
        if (!this._bar || this._destroyed)
            return;

        this._bar.destroy_all_children();
        this._buttons = [];

        const visibleEntries = this._adopted.filter(e => e.toggle.visible);
        this._root.visible = visibleEntries.length > 0;
        if (!visibleEntries.length)
            return;

        for (const {toggle} of visibleEntries) {
            const icon = new St.Icon({
                icon_size: 16,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._applyToggleIcon(icon, toggle);

            const btn = bindTactileButton(new St.Button({
                style_class: 'bqt-btn',
                can_focus: true,
                track_hover: true,
                x_expand: true,
                accessible_name: toggle.title || 'Alternar opção',
                child: icon,
            }), {hoverScale: 1.05, pressScale: 0.93});

            const ref = {toggle, btn, icon};
            btn.connect('clicked', () => {
                try {
                    if (toggle.toggle_mode)
                        toggle.checked = !toggle.checked;
                    toggle.emit('clicked', 1);
                } catch (error) {
                    console.warn(`Bocchi Quick Toggles: ${error.message}`);
                }
            });
            btn.connect('notify::hover', () => {
                if (btn.hover) {
                    this._hoveredToggle = toggle;
                } else if (this._hoveredToggle === toggle) {
                    this._hoveredToggle = null;
                }
                this._styleButton(ref);
                this._syncHeaderText();
            });
            btn.connect('leave-event', () => {
                if (this._hoveredToggle === toggle)
                    this._hoveredToggle = null;
                this._styleButton(ref);
                this._syncHeaderText();
                return Clutter.EVENT_PROPAGATE;
            });
            btn.connect('key-focus-in', () => {
                this._hoveredToggle = toggle;
                this._syncHeaderText();
            });
            btn.connect('key-focus-out', () => {
                if (this._hoveredToggle === toggle && !btn.hover) {
                    this._hoveredToggle = null;
                    this._syncHeaderText();
                }
            });

            this._buttons.push(ref);
            this._bar.add_child(btn);
        }

        this._applyPalette(this._palette);
    }

    _applyToggleIcon(icon, toggle) {
        if (toggle.gicon)
            icon.set_gicon(toggle.gicon);
        else if (toggle.iconName)
            icon.set_icon_name(toggle.iconName);
        else
            icon.set_icon_name('emblem-system-symbolic');
    }

    _syncButtonFor(toggle) {
        const ref = this._buttons.find(b => b.toggle === toggle);
        if (!ref)
            return;
        this._applyToggleIcon(ref.icon, toggle);
        ref.btn.accessible_name = toggle.title || 'Alternar opção';
        this._styleButton(ref);
        this._syncHeaderText();
    }

    _styleButton(ref) {
        const pal = this._palette;
        if (!pal || !ref)
            return;
        const checked = Boolean(ref.toggle.checked);
        const hovered = ref.btn.hover;

        let bg;
        let fg;
        if (checked) {
            bg = pal.accent;
            fg = contrastOnHex(pal.accent);
        } else if (hovered) {
            bg = hexToRgbaCss(pal.accent, pal.light ? 0.20 : 0.18);
            fg = pal.accent;
        } else {
            bg = hexToRgbaCss(pal.fg, pal.light ? 0.06 : 0.055);
            fg = pal.fg;
        }
        ref.btn.set_style(`background-color: ${bg}; color: ${fg};`);
        ref.icon.set_style(`color: ${fg};`);
    }

    _syncHeaderText() {
        const pal = this._palette;
        if (!this._liveLbl)
            return;

        if (this._hoveredToggle) {
            const title = this._hoveredToggle.title || 'Opção';
            const status = this._hoveredToggle.checked ? 'Ativo' : 'Desativado';
            this._liveLbl.text = `${title} · ${status}`;
            if (pal)
                this._liveLbl.set_style(`color: ${pal.accent};`);
        } else {
            const activeCount = this._buttons.filter(b => b.toggle.checked).length;
            if (activeCount === 0)
                this._liveLbl.text = 'Nenhum ativo';
            else if (activeCount === 1)
                this._liveLbl.text = '1 ativo';
            else
                this._liveLbl.text = `${activeCount} ativos`;
            if (pal)
                this._liveLbl.set_style(`color: ${hexToRgbaCss(pal.muted, 0.78)};`);
        }
    }

    _applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed || !this._bar)
            return;

        this._titleLbl.set_style(`color: ${pal.muted};`);
        this._bar.set_style(
            `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.045 : 0.045)}; ` +
            `border: 1px solid ${hexToRgbaCss(pal.fg, pal.light ? 0.08 : 0.07)};`
        );
        for (const ref of this._buttons)
            this._styleButton(ref);
        this._syncHeaderText();
    }

    disable() {
        this._destroyed = true;
        if (this._retryId) {
            GLib.Source.remove(this._retryId);
            this._retryId = 0;
        }
        if (this._rebuildIdleId) {
            GLib.Source.remove(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }
        if (this._gridAddId && this._grid) {
            this._grid.disconnect(this._gridAddId);
            this._gridAddId = 0;
        }
        if (this._menuOpenId && this._qsMenu) {
            this._qsMenu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }
        if (this._startupId) {
            Main.layoutManager.disconnect(this._startupId);
            this._startupId = 0;
        }

        // Restore every stashed native QuickToggle cleanly back into Quick Settings grid
        const bgToggle = findBackgroundAppsToggle(this._grid);
        for (const entry of [...this._adopted]) {
            const {toggle} = entry;
            this._forgetEntry(entry);
            try {
                if (toggle.get_parent() === this._stash) {
                    this._stash.remove_child(toggle);
                    if (this._grid) {
                        this._qsMenu.addItem(toggle, 1);
                        if (bgToggle && bgToggle.get_parent() === this._grid)
                            this._grid.set_child_below_sibling(toggle, bgToggle);
                    }
                }
            } catch {
                /* Shell shutting down or toggle already disposed. */
            }
        }
        this._adopted = [];
        this._buttons = [];
        this._hoveredToggle = null;

        if (this._root) {
            this._root.destroy();
            this._root = null;
        }
        this._bar = null;
        this._stash = null;
        this._grid = null;
        this._qsMenu = null;
        this._attached = false;

        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
    }
}
