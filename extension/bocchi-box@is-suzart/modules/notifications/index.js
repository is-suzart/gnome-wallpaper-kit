import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {PaletteWatcher} from '../../palette.js';
import {BocchiNotificationBanner} from './toastBanner.js';

export class NotificationsModule {
    enable() {
        this._enabled = true;
        this._paletteWatcher = new PaletteWatcher(
            pal => this._applyPalette(pal),
            'Bocchi Notifications'
        );
        this._palette = this._paletteWatcher.palette;

        const tray = Main.messageTray;
        this._tray = tray;
        this._origShowNotification = tray._showNotification;
        this._origShowCompleted = tray._showNotificationCompleted;
        this._origUpdateTimeout = tray._updateNotificationTimeout;

        const self = this;

        tray._showNotification = function () {
            self._origShowNotification.call(this);

            const stockBanner = this._banner;
            const notif = this._notification;
            if (!self._enabled || !notif || !stockBanner)
                return;

            const wasExpanded = Boolean(stockBanner.expanded);
            try {
                stockBanner.disconnectObject?.(this);
                if (stockBanner.get_parent() === this._bannerBin)
                    this._bannerBin.remove_child(stockBanner);
                stockBanner.destroy();
            } catch (error) {
                console.warn(`Bocchi Notifications: failed removing stock banner: ${error.message}`);
            }

            const banner = new BocchiNotificationBanner(notif, self._palette, {
                onExpire: () => this._expireNotification?.(),
            });
            if (wasExpanded)
                banner.expand(false);

            this._banner = banner;
            this._bannerBin.add_child(banner);
        };

        tray._showNotificationCompleted = function () {
            self._origShowCompleted.call(this);
            if (this._banner instanceof BocchiNotificationBanner)
                this._banner.syncGlass();
        };

        tray._updateNotificationTimeout = function (timeout) {
            self._origUpdateTimeout.call(this, timeout);
            if (!(this._banner instanceof BocchiNotificationBanner))
                return;
            if (timeout > 0 && this._notification?.urgency !== MessageTray.Urgency.CRITICAL)
                this._banner.startCountdown(timeout);
            else if (timeout === 0)
                this._banner.pauseCountdown();
        };
    }

    _applyPalette(pal) {
        this._palette = pal;
        const banner = this._tray?._banner;
        if (banner instanceof BocchiNotificationBanner)
            banner.applyPalette(pal);
    }

    disable() {
        this._enabled = false;
        const tray = this._tray;
        if (tray) {
            if (this._origShowNotification)
                tray._showNotification = this._origShowNotification;
            if (this._origShowCompleted)
                tray._showNotificationCompleted = this._origShowCompleted;
            if (this._origUpdateTimeout)
                tray._updateNotificationTimeout = this._origUpdateTimeout;

            if (tray._banner instanceof BocchiNotificationBanner) {
                try {
                    tray._hideNotification?.(false);
                } catch {
                    // Best-effort cleanup if a toast is active on disable.
                }
            }
        }
        this._origShowNotification = null;
        this._origShowCompleted = null;
        this._origUpdateTimeout = null;
        this._tray = null;

        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
    }
}
