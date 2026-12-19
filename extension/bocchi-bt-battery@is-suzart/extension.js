import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {BluetoothBatteryController} from './btBatteryView.js';

export default class BocchiBtBatteryExtension extends Extension {
    enable() {
        this._controller = new BluetoothBatteryController(
            this.uuid,
            this.getSettings(),
            () => this.openPreferences()
        );
    }

    disable() {
        this._controller?.destroy();
        this._controller = null;
    }
}
