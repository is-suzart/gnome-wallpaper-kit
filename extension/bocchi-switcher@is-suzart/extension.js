import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BocchiSwitcherPopup} from './switcher.js';

const SWITCHER_BINDINGS = [
    'switch-applications',
    'switch-applications-backward',
    'switch-windows',
    'switch-windows-backward',
    'switch-group',
    'switch-group-backward',
];

export default class BocchiSwitcherExtension extends Extension {
    enable() {
        const handler = this._startSwitcher.bind(this);
        for (const name of SWITCHER_BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, handler);
    }

    _startSwitcher(display, window, event, binding) {
        if (Main.wm._workspaceSwitcherPopup != null)
            Main.wm._workspaceSwitcherPopup.destroy();

        const name = binding.get_name();
        let mode = 'applications';
        if (name.startsWith('switch-windows'))
            mode = 'windows';
        else if (name.startsWith('switch-group'))
            mode = 'group';

        try {
            const popup = new BocchiSwitcherPopup(mode);
            if (!popup.show(binding.is_reversed(), name, binding.get_mask()))
                popup.destroy();
        } catch (error) {
            console.error(`Bocchi Switcher: ${error.message}`, error);
            Main.wm._startSwitcher(display, window, event, binding);
        }
    }

    disable() {
        const restore = Main.wm._startSwitcher.bind(Main.wm);
        for (const name of SWITCHER_BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, restore);
    }
}
