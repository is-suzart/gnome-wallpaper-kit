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
        this._startupId = 0;
        if (Main.layoutManager._startingUp) {
            this._startupId = Main.layoutManager.connect('startup-complete', () => {
                if (this._startupId) {
                    Main.layoutManager.disconnect(this._startupId);
                    this._startupId = 0;
                }
                if (this._enabled && this._tray?._banner instanceof BocchiNotificationBanner)
                    this._tray._banner.setGlassSuppressed(false);
            });
        }
        this._origUpdateShowingNotification = tray._updateShowingNotification;
        this._origShowCompleted = tray._showNotificationCompleted;
        this._origHideNotification = tray._hideNotification;
        this._origUpdateTimeout = tray._updateNotificationTimeout;

        const self = this;

        // Replace the stock actor before GNOME starts animating or expanding it.
        tray._updateShowingNotification = function () {
            const stockBanner = this._banner;
            const notif = this._notification;
            if (!self._enabled || !notif || !stockBanner)
                return self._origUpdateShowingNotification.call(this);
            if (stockBanner instanceof BocchiNotificationBanner) {
                stockBanner.setGlassSuppressed(true);
                return self._origUpdateShowingNotification.call(this);
            }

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

            banner.setGlassSuppressed(true);
            this._banner = banner;
            this._bannerBin.add_child(banner);
            return self._origUpdateShowingNotification.call(this);
        };
        tray._hideNotification = function (...args) {
            if (this._banner instanceof BocchiNotificationBanner)
                this._banner.setGlassSuppressed(true);
            return self._origHideNotification.apply(this, args);
        };

        tray._showNotificationCompleted = function () {
            self._origShowCompleted.call(this);
            if (this._banner instanceof BocchiNotificationBanner && !Main.layoutManager._startingUp)
                this._banner.setGlassSuppressed(false);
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
            if (this._origUpdateShowingNotification)
                tray._updateShowingNotification = this._origUpdateShowingNotification;
            if (this._origHideNotification)
                tray._hideNotification = this._origHideNotification;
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
        this._origUpdateShowingNotification = null;
        this._origShowCompleted = null;
        this._origHideNotification = null;
        this._origUpdateTimeout = null;
        this._tray = null;
        if (this._startupId) {
            Main.layoutManager.disconnect(this._startupId);
            this._startupId = 0;
        }

        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
    }
}
