import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {HaloAnimator, PasswordOrbsOverlay, SpecularLine} from '../../bento/haloRing.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {contrastOnHex, hexToRgbaCss, PaletteWatcher} from '../../palette.js';

const DIALOG_RADIUS = 24;
const ENTRANCE_MS = 185;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function collectWidgets(root, predicate, out = []) {
    if (!root)
        return out;
    if (predicate(root))
        out.push(root);
    const children = root.get_children?.() ?? [];
    for (const child of children)
        collectWidgets(child, predicate, out);
    return out;
}

function detectContextMeta(actor) {
    if (actor.actionId !== undefined) {
        const userName = actor._user?.get_user_name?.() || '';
        const isRoot = userName === 'root';
        const actionId = String(actor.actionId || '');
        let shortAction = actionId.split('.').slice(-2).join(' · ') || 'Ação administrativa';
        if (actionId.includes('exec'))
            shortAction = 'Execução com privilégios';
        else if (actionId.includes('systemd'))
            shortAction = 'Serviço do sistema';
        else if (actionId.includes('packagekit') || actionId.includes('flatpak'))
            shortAction = 'Instalação de software';
        else if (actionId.includes('network'))
            shortAction = 'Configuração de rede';

        return {
            kind: 'polkit',
            badge: isRoot ? 'Polkit · Root' : 'Polkit · Admin',
            icon: 'security-high-symbolic',
            shortAction,
            actionId,
        };
    }

    if (actor.prompt !== undefined) {
        return {
            kind: 'keyring',
            badge: 'Chaveiro · Keyring',
            icon: 'dialog-password-symbolic',
            shortAction: 'Acesso seguro ao chaveiro',
            actionId: '',
        };
    }

    if (actor._connection !== undefined) {
        return {
            kind: 'network',
            badge: 'Rede · Segurança',
            icon: 'network-wireless-encrypted-symbolic',
            shortAction: 'Credenciais de rede',
            actionId: '',
        };
    }

    return {
        kind: 'mount',
        badge: 'Autenticação',
        icon: 'channel-secure-symbolic',
        shortAction: 'Verificação de credenciais',
        actionId: '',
    };
}

class EnhancedAuthDialog {
    constructor(modal, palette, onDestroyed) {
        this._modal = modal;
        this._dialog = modal.dialogLayout._dialog;
        this._host = modal.dialogLayout;
        this._palette = palette;
        this._onDestroyed = onDestroyed;
        this._destroyed = false;
        this._signals = [];
        this._entries = [];
        this._entryErrorState = new WeakMap();
        this._entryOrbs = new Map();
        this._buttons = {tonal: [], primary: []};
        this._capsLabels = [];
        this._errorLabels = [];
        this._infoLabels = [];
        this._settleTimerId = 0;
        this._detailsOpen = false;
        this._halo = null;
        this._specularLine = null;
        this._meta = detectContextMeta(modal);

        this._dialog.add_style_class_name('ba-auth-dialog');
        if (this._meta.kind === 'polkit')
            this._dialog.add_style_class_name('ba-polkit-dialog');

        // Real-time frosted glass backdrop behind _dialog (matching Island / Switcher / OSD).
        this._glass = new GlassSurface({
            surface: this._dialog,
            host: this._host,
            radius: DIALOG_RADIUS,
            blurRadius: 38,
            alphaDark: 0.64,
            alphaOled: 0.76,
            alphaLight: 0.86,
        });

        this._enhanceStructure();
        this._enhanceEntries();
        this._enhanceWarnings();
        this._enhanceButtons();
        this.applyPalette(palette);

        this._connect(this._modal, 'notify::state', () => this._onStateChanged());
        this._connect(this._modal, 'opened', () => this._syncGlassSoon());
        this._connect(this._modal, 'destroy', () => this.destroy());

        if (this._modal.state === ModalDialog.State.OPENING ||
            this._modal.state === ModalDialog.State.OPENED) {
            this._playEntrance();
        }
    }

    _connect(obj, signal, cb) {
        if (!obj)
            return;
        const id = obj.connect(signal, cb);
        this._signals.push([obj, id]);
    }

    _syncGlassSoon(delayMs = 40) {
        if (this._destroyed)
            return;
        if (this._settleTimerId) {
            GLib.source_remove(this._settleTimerId);
            this._settleTimerId = 0;
        }
        this._settleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._settleTimerId = 0;
            if (!this._destroyed)
                this._glass?.syncGeometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onStateChanged() {
        if (this._destroyed)
            return;
        const st = this._modal.state;
        if (st === ModalDialog.State.OPENING) {
            this._playEntrance();
        } else if (st === ModalDialog.State.CLOSING || st === ModalDialog.State.CLOSED) {
            this._glass?.setSuppressed(true);
        }
    }

    _playEntrance() {
        if (this._destroyed)
            return;
        if (!animationsEnabled()) {
            this._glass?.setSuppressed(false);
            this._glass?.syncGeometry();
            return;
        }
        this._glass?.setSuppressed(true);
        this._dialog.set_pivot_point(0.5, 0.5);
        this._dialog.translation_y = 10;
        this._dialog.set_scale(0.97, 0.97);
        this._dialog.ease({
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: ENTRANCE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._destroyed)
                    return;
                this._glass?.setSuppressed(false);
                this._glass?.syncGeometry();
            },
        });
    }

    _enhanceStructure() {
        const contentLayout = this._modal.contentLayout;
        if (!contentLayout)
            return;

        // Top 1.5px crystal specular highlight across the Glass Bento card
        this._specularLine = new SpecularLine(this._palette, {marginH: 24, height: 2});
        this._dialog.insert_child_at_index(this._specularLine.actor, 0);

        if (this._meta.kind === 'polkit' && this._modal._userAvatar && this._modal._userLabel) {
            this._enhancePolkitLayout(contentLayout);
        } else {
            this._enhanceGenericPromptLayout(contentLayout);
        }
    }

    _enhancePolkitLayout(contentLayout) {
        const children = contentLayout.get_children();
        const headerContent = children[0];
        const titleText = headerContent?.title || 'Autenticação necessária';
        const descText = headerContent?.description || this._modal.message || '';

        // Hide original headerContent cleanly (keeps references valid without destroying it).
        if (headerContent)
            headerContent.visible = false;

        // Resize & re-home GNOME's live UserWidget.Avatar + userLabel without breaking bindings.
        const avatar = this._modal._userAvatar;
        const userLabel = this._modal._userLabel;
        const origUserBox = avatar.get_parent();

        if (origUserBox) {
            if (avatar.get_parent() === origUserBox)
                origUserBox.remove_child(avatar);
            if (userLabel.get_parent() === origUserBox)
                origUserBox.remove_child(userLabel);
            origUserBox.visible = false;
        }

        avatar.add_style_class_name('ba-user-avatar');
        avatar.x_align = Clutter.ActorAlign.CENTER;
        avatar.y_align = Clutter.ActorAlign.CENTER;
        if (typeof avatar._iconSize === 'number') {
            avatar._iconSize = 44;
            try {
                avatar.update?.();
            } catch {
                // Best-effort avatar resize.
            }
        }
        avatar.set_size(44, 44);
        avatar.set_style('width: 44px; height: 44px; padding: 0; margin: 0;');

        // 60fps rotating holographic OKLCH Halo ring + concentric keystroke flare waves
        const haloSize = 72;
        this._avatarHaloCanvas = new St.DrawingArea({
            width: haloSize,
            height: haloSize,
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._halo = new HaloAnimator(this._avatarHaloCanvas, this._palette, {
            speed: 0.78,
            playing: true,
        });
        this._connect(this._avatarHaloCanvas, 'repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            this._halo?.drawRing(cr, w / 2, h / 2, 27.5, {
                lineWidth: 2.4,
                glowExtent: 7.5,
                flareExtent: 8.0,
            });
            cr.$dispose();
        });

        this._avatarRing = new St.Widget({
            style_class: 'ba-avatar-ring',
            layout_manager: new Clutter.BinLayout(),
            width: haloSize,
            height: haloSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
        });
        this._avatarRing.add_child(this._avatarHaloCanvas);
        this._avatarRing.add_child(avatar);

        userLabel.add_style_class_name('ba-user-name');
        userLabel.x_align = Clutter.ActorAlign.START;
        userLabel.y_align = Clutter.ActorAlign.CENTER;
        userLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        if (!userLabel.text) {
            const realName = this._modal._user?.get_real_name?.() || GLib.get_real_name() || GLib.get_user_name();
            userLabel.text = realName;
        }

        this._badgePill = new St.Label({
            style_class: 'ba-badge-pill',
            text: this._meta.badge,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const headerTop = new St.BoxLayout({
            style_class: 'ba-header-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerTop.add_child(userLabel);
        headerTop.add_child(this._badgePill);

        this._subtitleLabel = new St.Label({
            style_class: 'ba-subtitle',
            text: titleText,
            x_align: Clutter.ActorAlign.START,
        });

        const headerText = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-header-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerText.add_child(headerTop);
        headerText.add_child(this._subtitleLabel);

        const headerRow = new St.BoxLayout({
            style_class: 'ba-header-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerRow.add_child(this._avatarRing);
        headerRow.add_child(headerText);

        // Inner Bento Action Context Card
        this._actionCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-action-card',
            x_expand: true,
        });

        this._iconBadge = new St.Bin({
            style_class: 'ba-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({
                icon_name: this._meta.icon,
                icon_size: 17,
            }),
        });

        const actionText = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-action-text',
            x_expand: true,
        });

        this._actionTitle = new St.Label({
            style_class: 'ba-action-title',
            text: this._meta.shortAction,
            x_align: Clutter.ActorAlign.START,
        });
        actionText.add_child(this._actionTitle);

        this._actionDesc = new St.Label({
            style_class: 'ba-action-desc',
            text: descText,
            x_align: Clutter.ActorAlign.START,
        });
        this._actionDesc.clutter_text.line_wrap = true;
        this._actionDesc.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._actionDesc.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        actionText.add_child(this._actionDesc);

        const actionTop = new St.BoxLayout({
            style_class: 'ba-action-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        actionTop.add_child(this._iconBadge);
        actionTop.add_child(actionText);
        this._actionCard.add_child(actionTop);

        if (this._meta.actionId) {
            this._detailsChevron = new St.Icon({
                icon_name: 'pan-down-symbolic',
                icon_size: 13,
            });
            this._detailsLabel = new St.Label({
                style_class: 'ba-details-label',
                text: 'Detalhes técnicos',
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._detailsLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const detailsBtnRow = new St.BoxLayout({
                style_class: 'ba-details-btn-row',
                y_align: Clutter.ActorAlign.CENTER,
            });
            detailsBtnRow.add_child(this._detailsChevron);
            detailsBtnRow.add_child(this._detailsLabel);

            this._detailsBtn = new St.Button({
                style_class: 'ba-details-btn',
                child: detailsBtnRow,
                can_focus: true,
                x_align: Clutter.ActorAlign.START,
                x_expand: false,
            });

            this._detailsBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'ba-details-box',
                visible: false,
                x_expand: true,
            });
            const actionMono = new St.Label({
                style_class: 'ba-details-mono',
                text: `Ação: ${this._meta.actionId}`,
                x_align: Clutter.ActorAlign.START,
            });
            actionMono.clutter_text.line_wrap = true;
            actionMono.clutter_text.line_wrap_mode = Pango.WrapMode.CHAR;
            actionMono.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            this._detailsBox.add_child(actionMono);

            const userName = this._modal._user?.get_user_name?.() || GLib.get_user_name();
            const identMono = new St.Label({
                style_class: 'ba-details-mono',
                text: `Identidade: ${userName}`,
                x_align: Clutter.ActorAlign.START,
            });
            this._detailsBox.add_child(identMono);

            this._connect(this._detailsBtn, 'clicked', () => {
                this._detailsOpen = !this._detailsOpen;
                this._detailsBox.visible = this._detailsOpen;
                this._detailsChevron.icon_name = this._detailsOpen
                    ? 'pan-up-symbolic'
                    : 'pan-down-symbolic';
                this._syncGlassSoon(25);
            });

            this._actionCard.add_child(this._detailsBtn);
            this._actionCard.add_child(this._detailsBox);
        }

        contentLayout.insert_child_at_index(this._actionCard, 0);
        contentLayout.insert_child_at_index(headerRow, 0);
    }

    _enhanceGenericPromptLayout(contentLayout) {
        this._iconBadge = new St.Bin({
            style_class: 'ba-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: this._meta.icon,
                icon_size: 17,
            }),
        });

        const haloSize = 48;
        this._avatarHaloCanvas = new St.DrawingArea({
            width: haloSize,
            height: haloSize,
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._halo = new HaloAnimator(this._avatarHaloCanvas, this._palette, {
            speed: 0.72,
            playing: true,
        });
        this._connect(this._avatarHaloCanvas, 'repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            this._halo?.drawRing(cr, w / 2, h / 2, 18.5, {
                lineWidth: 2.0,
                glowExtent: 5,
                flareExtent: 5.5,
            });
            cr.$dispose();
        });

        const iconHaloWrap = new St.Widget({
            style_class: 'ba-generic-halo',
            layout_manager: new Clutter.BinLayout(),
            width: haloSize,
            height: haloSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        iconHaloWrap.add_child(this._avatarHaloCanvas);
        iconHaloWrap.add_child(this._iconBadge);

        this._badgePill = new St.Label({
            style_class: 'ba-badge-pill',
            text: this._meta.badge,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const headerRow = new St.BoxLayout({
            style_class: 'ba-generic-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerRow.add_child(iconHaloWrap);
        headerRow.add_child(this._badgePill);

        contentLayout.insert_child_at_index(headerRow, 0);
    }

    _enhanceEntries() {
        const entries = collectWidgets(
            this._modal.contentLayout,
            w => w instanceof St.PasswordEntry || w instanceof St.Entry
        );
        this._entries = entries;

        for (const entry of entries) {
            entry.add_style_class_name('ba-pw-entry');
            entry.x_align = Clutter.ActorAlign.FILL;
            entry.x_expand = true;

            const isPasswordEntry = entry instanceof St.PasswordEntry;
            if (isPasswordEntry) {
                // Keep hint clean because PasswordOrbsOverlay paints the OKLCH caret & placeholder
                entry.hint_text = '';
                const parent = entry.get_parent?.();
                if (parent && !(parent.layout_manager instanceof Clutter.BinLayout &&
                    parent.has_style_class_name('ba-pw-wrap'))) {
                    const idx = parent.get_children().indexOf(entry);
                    const wrap = new St.Widget({
                        style_class: 'ba-pw-wrap',
                        layout_manager: new Clutter.BinLayout(),
                        x_expand: true,
                        x_align: Clutter.ActorAlign.FILL,
                    });
                    parent.remove_child(entry);
                    wrap.add_child(entry);
                    const orbs = new PasswordOrbsOverlay(entry, this._palette, {
                        onKeystroke: () => this._halo?.triggerFlare(),
                    });
                    wrap.add_child(orbs.actor);
                    this._entryOrbs.set(entry, orbs);
                    if (idx >= 0)
                        parent.insert_child_at_index(wrap, idx);
                    else
                        parent.add_child(wrap);
                }
            }

            this._connect(entry, 'notify::key-focus', () => this._styleEntry(entry));
            this._connect(entry, 'notify::visible', () => this._syncGlassSoon(25));
            if (entry.clutter_text) {
                this._connect(entry.clutter_text, 'key-focus-in', () => this._styleEntry(entry));
                this._connect(entry.clutter_text, 'key-focus-out', () => this._styleEntry(entry));
                this._connect(entry.clutter_text, 'notify::password-char', () => this._styleEntry(entry));
                this._connect(entry.clutter_text, 'text-changed', () => {
                    if (this._entryErrorState.get(entry)) {
                        this._entryErrorState.set(entry, false);
                        this._styleEntry(entry);
                    }
                    if (!isPasswordEntry)
                        this._halo?.triggerFlare();
                });
            }
        }
    }

    _enhanceWarnings() {
        const labels = collectWidgets(this._modal.contentLayout, w => w instanceof St.Label);
        for (const lbl of labels) {
            if (lbl.has_style_class_name('caps-lock-warning-label')) {
                lbl.add_style_class_name('ba-caps-pill');
                lbl.x_align = Clutter.ActorAlign.START;
                this._capsLabels.push(lbl);
                this._connect(lbl, 'notify::visible', () => this._syncGlassSoon(25));
            } else if (lbl.has_style_class_name('prompt-dialog-error-label')) {
                lbl.add_style_class_name('ba-error-label');
                this._errorLabels.push(lbl);
                this._connect(lbl, 'notify::visible', () => {
                    const isErr = lbl.visible && Boolean(lbl.text?.trim());
                    if (isErr)
                        this._halo?.triggerError();
                    for (const entry of this._entries) {
                        this._entryErrorState.set(entry, isErr);
                        this._styleEntry(entry);
                    }
                    this._syncGlassSoon(25);
                });
                this._connect(lbl, 'notify::text', () => {
                    const isErr = lbl.visible && Boolean(lbl.text?.trim());
                    if (isErr)
                        this._halo?.triggerError();
                    for (const entry of this._entries) {
                        this._entryErrorState.set(entry, isErr);
                        this._styleEntry(entry);
                    }
                    this._syncGlassSoon(25);
                });
            } else if (lbl.has_style_class_name('prompt-dialog-info-label')) {
                lbl.add_style_class_name('ba-info-label');
                this._infoLabels.push(lbl);
                this._connect(lbl, 'notify::visible', () => this._syncGlassSoon(25));
            } else if (lbl.has_style_class_name('prompt-dialog-null-label')) {
                lbl.visible = false;
            }
        }
    }

    _enhanceButtons() {
        const buttonLayout = this._modal.buttonLayout;
        if (!buttonLayout)
            return;

        const btns = buttonLayout.get_children().filter(c => c instanceof St.Button);
        const primaryRef = this._modal._okButton?.button ?? this._modal._okButton ??
            this._modal._continueButton ?? null;

        btns.forEach((btn, idx) => {
            const isPrimary = btn === primaryRef ||
                btn.has_style_pseudo_class('default') ||
                (btns.length > 1 && idx === btns.length - 1);

            btn.add_style_class_name(isPrimary ? 'ba-btn-primary' : 'ba-btn-tonal');
            bindTactileButton(btn, {hoverScale: 1.025, pressScale: 0.96});

            if (isPrimary) {
                this._buttons.primary.push(btn);
                this._connect(btn, 'notify::reactive', () => this._stylePrimaryButton(btn));
                this._connect(btn, 'notify::hover', () => this._stylePrimaryButton(btn));
                this._connect(btn, 'clicked', () => this._halo?.triggerFlare([1.0, 1.0, 1.0]));
            } else {
                this._buttons.tonal.push(btn);
                this._connect(btn, 'notify::hover', () => this._styleTonalButton(btn));
            }
        });
    }

    _styleEntry(entry) {
        const pal = this._palette;
        if (!pal || this._destroyed)
            return;
        const focused = Boolean(entry.has_key_focus?.() || entry.clutter_text?.has_key_focus?.());
        const isErr = Boolean(this._entryErrorState.get(entry));
        const bg = pal.light
            ? hexToRgbaCss(pal.deep || '#dfe5ec', focused ? 0.85 : 0.68)
            : hexToRgbaCss(pal.deep || '#0d1117', focused ? 0.78 : 0.60);
        const borderColor = isErr
            ? '#f87171'
            : (focused ? pal.accent : hexToRgbaCss(pal.fg, pal.light ? 0.16 : 0.15));
        const glow = isErr
            ? 'box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.24);'
            : (focused ? `box-shadow: 0 0 0 3px ${hexToRgbaCss(pal.accent, 0.22)};` : 'box-shadow: none;');

        const orbs = this._entryOrbs.get(entry);
        const maskWithOrbs = Boolean(orbs && orbs.isMasking());
        const textColor = maskWithOrbs ? 'rgba(0, 0, 0, 0)' : pal.fg;
        const caretColor = maskWithOrbs ? 'rgba(0, 0, 0, 0)' : pal.accent;

        entry.set_style(
            `background-color: ${bg}; ` +
            `color: ${textColor}; ` +
            `border: 1.5px solid ${borderColor}; ` +
            `border-radius: 15px; ` +
            `caret-color: ${caretColor}; ` +
            `selection-background-color: ${hexToRgbaCss(pal.accent, 0.35)}; ` +
            `selected-color: ${textColor}; ` +
            `${glow}`
        );
        if (entry.secondary_icon)
            entry.secondary_icon.set_style(`color: ${pal.muted};`);
    }

    _stylePrimaryButton(btn) {
        const pal = this._palette;
        if (!pal || this._destroyed)
            return;
        const active = btn.reactive !== false;
        const hovered = Boolean(btn.hover) && active;
        const bg = active
            ? (hovered ? hexToRgbaCss(pal.accent, 0.92) : pal.accent)
            : hexToRgbaCss(pal.accent, 0.34);
        const fg = active ? contrastOnHex(pal.accent) : hexToRgbaCss(pal.fg, 0.55);

        btn.set_style(
            `background-color: ${bg}; ` +
            `color: ${fg}; ` +
            `border: 1px solid ${hexToRgbaCss(pal.accent, active ? 0.55 : 0.20)}; ` +
            `border-radius: 999px; ` +
            `box-shadow: none;`
        );
    }

    _styleTonalButton(btn) {
        const pal = this._palette;
        if (!pal || this._destroyed)
            return;
        const hovered = Boolean(btn.hover);
        const bg = hexToRgbaCss(pal.fg, hovered ? (pal.light ? 0.12 : 0.14) : (pal.light ? 0.07 : 0.085));
        const border = hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.12);

        btn.set_style(
            `background-color: ${bg}; ` +
            `color: ${pal.fg}; ` +
            `border: 1px solid ${border}; ` +
            `border-radius: 999px; ` +
            `box-shadow: none;`
        );
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed)
            return;

        this._glass.applyPalette(pal);

        // Upgrade GlassSurface's border to our signature OKLCH accent rim + ambient shadow.
        const currentStyle = this._dialog.get_style() || '';
        const bgMatch = currentStyle.match(/background-color:\s*[^;]+;/);
        const bgDecl = bgMatch ? bgMatch[0] : `background-color: ${hexToRgbaCss(pal.surface, 0.72)};`;
        const rim = hexToRgbaCss(pal.accent, pal.light ? 0.40 : 0.36);
        const shadow = pal.light
            ? '0 22px 54px rgba(15, 23, 42, 0.22)'
            : '0 24px 60px rgba(0, 0, 0, 0.55)';

        this._dialog.set_style(
            `${bgDecl} ` +
            `color: ${pal.fg}; ` +
            `border: 1.5px solid ${rim}; ` +
            `border-radius: ${DIALOG_RADIUS}px; ` +
            `padding: 0; ` +
            `box-shadow: ${shadow};`
        );
        // Defeat Graphite theme's `.modal-dialog-content-box { margin: 30px 42px; spacing: 30px; }`
        this._modal.contentLayout?.set_style('margin: 0; padding: 18px 22px 14px 22px; spacing: 14px; max-width: 452px;');
        this._modal.buttonLayout?.set_style('margin: 0; padding: 2px 22px 20px 22px; spacing: 10px;');

        const accentSoft = hexToRgbaCss(pal.accent, pal.light ? 0.16 : 0.18);
        const accentRim = hexToRgbaCss(pal.accent, pal.light ? 0.34 : 0.36);
        const innerBg = hexToRgbaCss(pal.fg, pal.light ? 0.045 : 0.055);
        const innerBorder = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.09);

        this._specularLine?.applyPalette(pal);
        this._halo?.setPalette(pal);
        for (const orbs of this._entryOrbs.values())
            orbs.applyPalette(pal);

        if (this._badgePill) {
            this._badgePill.set_style(
                `background-color: ${accentSoft}; color: ${pal.accent}; border: 1px solid ${accentRim}; border-radius: 999px;`
            );
        }
        if (this._subtitleLabel)
            this._subtitleLabel.set_style(`color: ${pal.muted};`);

        if (this._actionCard) {
            this._actionCard.set_style(
                `background-color: ${innerBg}; border: 1px solid ${innerBorder}; border-radius: 16px;`
            );
        }
        if (this._iconBadge) {
            this._iconBadge.set_style(
                `background-color: ${accentSoft}; color: ${pal.accent}; border: 1px solid ${accentRim}; border-radius: 11px;`
            );
        }
        if (this._actionTitle)
            this._actionTitle.set_style(`color: ${pal.fg};`);
        if (this._actionDesc)
            this._actionDesc.set_style(`color: ${pal.muted};`);
        if (this._detailsLabel)
            this._detailsLabel.set_style(`color: ${pal.muted};`);
        if (this._detailsChevron)
            this._detailsChevron.set_style(`color: ${pal.muted};`);
        if (this._detailsBox) {
            this._detailsBox.set_style(
                `background-color: ${hexToRgbaCss(pal.deep || pal.surface, pal.light ? 0.55 : 0.52)}; ` +
                `border: 1px solid ${innerBorder}; border-radius: 11px; color: ${pal.muted};`
            );
        }

        for (const entry of this._entries)
            this._styleEntry(entry);

        for (const lbl of this._capsLabels) {
            lbl.set_style(
                `background-color: rgba(251, 191, 36, ${pal.light ? 0.22 : 0.18}); ` +
                `color: ${pal.light ? '#92400e' : '#fcd34d'}; ` +
                `border: 1px solid rgba(251, 191, 36, 0.42); border-radius: 999px;`
            );
        }
        for (const lbl of this._errorLabels)
            lbl.set_style(`color: ${pal.light ? '#dc2626' : '#fca5a5'};`);
        for (const lbl of this._infoLabels)
            lbl.set_style(`color: ${pal.accent};`);

        for (const btn of this._buttons.primary)
            this._stylePrimaryButton(btn);
        for (const btn of this._buttons.tonal)
            this._styleTonalButton(btn);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        if (this._settleTimerId) {
            GLib.source_remove(this._settleTimerId);
            this._settleTimerId = 0;
        }
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                // Object may already be disposed.
            }
        }
        this._signals = [];
        this._halo?.destroy();
        this._halo = null;
        this._specularLine?.destroy();
        this._specularLine = null;
        for (const orbs of this._entryOrbs.values())
            orbs.destroy();
        this._entryOrbs.clear();
        this._glass?.destroy();
        this._glass = null;
        this._onDestroyed?.(this);
    }
}

export class AuthDialogModule {
    enable() {
        this._enabled = true;
        this._active = new Set();
        this._pending = new Set();
        this._watched = new WeakSet();
        this._paletteWatcher = new PaletteWatcher(
            pal => this._applyPalette(pal),
            'Bocchi Auth'
        );
        this._palette = this._paletteWatcher.palette;

        this._group = Main.layoutManager.modalDialogGroup;
        this._childAddedId = this._group.connect('child-added', (_group, actor) => {
            this._watchModal(actor);
        });

        for (const child of this._group.get_children())
            this._watchModal(child);
    }

    _watchModal(actor) {
        if (!this._enabled || !actor || this._watched.has(actor))
            return;
        this._watched.add(actor);

        const tryEnhance = () => {
            if (!this._enabled || this._activeHas(actor))
                return;
            const dialog = actor.dialogLayout?._dialog;
            if (!dialog || !dialog.has_style_class_name('prompt-dialog'))
                return;

            try {
                const enhanced = new EnhancedAuthDialog(actor, this._palette, inst => {
                    this._active.delete(inst);
                });
                this._active.add(enhanced);
            } catch (error) {
                console.warn(`Bocchi Auth: failed enhancing prompt dialog: ${error.message}`);
            }
        };

        // Enhance synchronously right as ModalDialog enters OPENING (before first painted frame).
        let stateId = 0;
        let destroyId = 0;
        let idleId = 0;
        const cleanupWatch = () => {
            if (stateId) {
                try {
                    actor.disconnect(stateId);
                } catch {
                    // Ignore.
                }
                stateId = 0;
            }
            if (destroyId) {
                try {
                    actor.disconnect(destroyId);
                } catch {
                    // Ignore.
                }
                destroyId = 0;
            }
            if (idleId) {
                GLib.source_remove(idleId);
                idleId = 0;
            }
            this._pending.delete(cleanupWatch);
        };

        this._pending.add(cleanupWatch);

        try {
            stateId = actor.connect('notify::state', () => {
                if (actor.state === ModalDialog.State.OPENING ||
                    actor.state === ModalDialog.State.OPENED) {
                    cleanupWatch();
                    tryEnhance();
                }
            });
            destroyId = actor.connect('destroy', cleanupWatch);
        } catch {
            // Non-ModalDialog actor.
        }

        // Also schedule an idle fallback for dialogs already open or constructed synchronously.
        idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            idleId = 0;
            if (actor.dialogLayout?._dialog?.has_style_class_name('prompt-dialog')) {
                cleanupWatch();
                tryEnhance();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _activeHas(modal) {
        for (const inst of this._active) {
            if (inst._modal === modal)
                return true;
        }
        return false;
    }

    _applyPalette(pal) {
        this._palette = pal;
        for (const inst of this._active)
            inst.applyPalette(pal);
    }

    disable() {
        this._enabled = false;
        if (this._group && this._childAddedId) {
            this._group.disconnect(this._childAddedId);
            this._childAddedId = 0;
        }
        this._group = null;

        for (const fn of [...this._pending])
            fn();
        this._pending.clear();

        for (const inst of [...this._active])
            inst.destroy();
        this._active.clear();

        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
    }
}
