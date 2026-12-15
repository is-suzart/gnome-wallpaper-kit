import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {BocchiIsland} from './island.js';

export default class BocchiIslandExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._island = new BocchiIsland(this._settings, () => this.openPreferences());
    }

    disable() {
        this._island?.destroy();
        this._island = null;
        this._settings = null;
    }
}
