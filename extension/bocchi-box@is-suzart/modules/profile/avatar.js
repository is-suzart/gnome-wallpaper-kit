import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';

const LEGACY = 'quick-settings-avatar@d-go';

export class ProfileAvatar {
    constructor(openProfile) {
        this._openProfile = openProfile;
        this._source = 0;
        this._button = null;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        const deadline = GLib.get_monotonic_time() + 3_000_000;
        this._source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            const row = Main.panel.statusArea.quickSettings?._system?._systemItem?.child;
            if (!row && GLib.get_monotonic_time() < deadline)
                return GLib.SOURCE_CONTINUE;

            this._source = 0;
            if (row)
                this._attach(row);
            return GLib.SOURCE_REMOVE;
        });
    }

    _attach(row) {
        // Disable the standalone avatar only after finding the compatible Shell row.
        if (global.settings.get_strv('enabled-extensions').includes(LEGACY)) {
            Main.extensionManager.disableExtension(LEGACY);
            // Disabling an earlier extension may temporarily disable Bocchi Box.
            if (!this._enabled || global.settings.get_strv('enabled-extensions').includes(LEGACY))
                return;
        }

        const user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        const portrait = new Avatar(user, {iconSize: 40});
        this._button = new St.Button({
            style_class: 'icon-button bocchi-profile-avatar',
            accessible_name: 'Meu perfil — Bocchi Tweaks',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: portrait,
        });
        user.connectObject('notify::is-loaded', () => portrait.update(),
            'changed', () => portrait.update(), this._button);
        this._button.connect('clicked', () => {
            Main.overview.hide();
            Main.panel.closeQuickSettings();
            this._openProfile();
        });
        portrait.update();
        row.add_child(this._button);
    }

    disable() {
        this._enabled = false;
        if (this._source) {
            GLib.Source.remove(this._source);
            this._source = 0;
        }
        this._button?.destroy();
        this._button = null;
    }
}
