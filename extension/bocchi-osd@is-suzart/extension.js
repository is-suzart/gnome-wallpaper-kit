import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {BocchiOsdManager} from './osd.js';

export default class BocchiOsdExtension extends Extension {
    enable() {
        this._manager = new BocchiOsdManager();
    }

    disable() {
        this._manager?.destroy();
        this._manager = null;
    }
}
