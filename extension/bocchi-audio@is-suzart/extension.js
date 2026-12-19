import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {QuickAudioMixer} from './quickAudio.js';

export default class BocchiAudioExtension extends Extension {
    enable() {
        this._mixer = new QuickAudioMixer();
    }

    disable() {
        this._mixer?.destroy();
        this._mixer = null;
    }
}
