import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {engineConfig, hasEngine, refreshStill, saveEngineConfig, sceneOptions} from './workshop.js';

function levels(title, value, lower, upper, step = 1, digits = 0) {
    return new Adw.SpinRow({title, digits, adjustment: new Gtk.Adjustment({
        lower, upper, value, step_increment: step, page_increment: step * 5,
    })});
}

function choices(title, value, options) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(options.map(([, label]) => label)),
        selected: Math.max(0, options.findIndex(([key]) => String(key) === String(value))),
    });
    return [row, () => options[row.selected][0]];
}

function switchField(title, value) {
    return new Adw.SwitchRow({title, active: value});
}

function saveRow(add, title, onSave) {
    const row = new Adw.ActionRow({title});
    const button = new Gtk.Button({label: 'Aplicar', valign: Gtk.Align.CENTER});
    row.add_suffix(button);
    row.activatable_widget = button;
    add(row);
    button.connect('clicked', async () => {
        button.sensitive = false;
        row.subtitle = 'Aplicando…';
        try {
            await onSave();
            row.subtitle = 'Ajustes aplicados.';
        } catch (error) {
            row.subtitle = error.message;
        } finally {
            button.sensitive = true;
        }
    });
}

function playback(group, config, window) {
    const volume = levels('Volume (%)', config.volume, 0, 100, 5);
    const fps = levels('Quadros por segundo', config.fps, 1, 240);
    const sound = switchField('Som do wallpaper', !config.silent);
    const automute = switchField('Silenciar quando outro app tocar áudio', config.automute);
    const mouse = switchField('Interação com o mouse', !config.disable_mouse);
    const [pause, pauseValue] = choices('Pausar animações', config.pause, [
        ['focus', 'Ao focar outro aplicativo'], ['fullscreen', 'Em tela cheia'],
        ['never', 'Nunca'],
    ]);
    const [fit, fitValue] = choices('Ajuste à tela', config.scaling, [
        ['fill', 'Preencher'], ['fit', 'Ajustar'], ['stretch', 'Esticar'], ['default', 'Padrão do wallpaper'],
    ]);
    const [gpu, gpuValue] = choices('GPU', config.gpu, [
        ['igpu', 'Integrada'], ['dgpu', 'Dedicada'],
    ]);
    sound.bind_property('active', volume, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
    for (const row of [fps, pause, fit, gpu, mouse, sound, volume, automute])
        group.add(row);

    const snapshot = () => ({
        volume: Math.round(volume.value), fps: Math.round(fps.value),
        silent: !sound.active, automute: automute.active,
        pause: pauseValue(), scaling: fitValue(), gpu: gpuValue(), disable_mouse: !mouse.active,
    });

    let debounceId = 0;
    let saving = false;
    let dirty = false;
    let closed = false;

    const flush = async () => {
        if (debounceId) {
            GLib.source_remove(debounceId);
            debounceId = 0;
        }
        if (saving) {
            dirty = true;
            return;
        }
        saving = true;
        try {
            do {
                dirty = false;
                if (!closed) group.description = 'Salvando…';
                await saveEngineConfig(snapshot());
            } while (dirty);
            if (!closed) group.description = 'Alterações salvas automaticamente.';
        } catch (error) {
            if (!closed) group.description = error.message;
        } finally {
            saving = false;
        }
    };

    const schedule = (delayMs = 0) => {
        if (debounceId) {
            GLib.source_remove(debounceId);
            debounceId = 0;
        }
        if (!delayMs) {
            flush();
            return;
        }
        debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            debounceId = 0;
            flush();
            return GLib.SOURCE_REMOVE;
        });
    };

    for (const row of [sound, automute, mouse])
        row.connect('notify::active', () => schedule(0));
    for (const row of [pause, fit, gpu])
        row.connect('notify::selected', () => schedule(0));
    for (const row of [fps, volume])
        row.connect('notify::value', () => schedule(250));

    window.connect('close-request', () => {
        closed = true;
        if (debounceId) flush();
        return false;
    });
}

function sceneField(key, field, value) {
    const title = key === 'schemecolor' ? 'Cor da cena'
        : String(field.text || key).replace(/<[^>]*>/g, '').trim() || key;
    switch (field.type) {
    case 'bool': {
        const row = switchField(title, value === true || value === 'true' || value === 1 || value === '1');
        return [row, () => String(row.active)];
    }
    case 'slider': {
        const lower = Number(field.min);
        const upper = Number(field.max);
        if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) return null;
        const step = Math.abs(Number(field.step)) || 1;
        const digits = Math.min(6, Math.max(0, Math.trunc(Number(field.precision ?? 2) || 0)));
        const row = levels(title, Number(value) || 0, lower, upper, step, digits);
        return [row, () => String(row.value)];
    }
    case 'combo': {
        const options = (Array.isArray(field.options) ? field.options : [])
            .filter(option => option?.value !== undefined)
            .map(option => [String(option.value), String(option.label ?? option.value)]);
        if (!options.length) return null;
        return choices(title, value, options);
    }
    case 'color': {
        const parts = String(value).split(/\s+/).map(Number);
        const [red, green, blue] = [0, 1, 2].map(n => Math.min(1, Math.max(0, parts[n] || 0)));
        const rgba = new Gdk.RGBA({red, green, blue, alpha: 1});
        const color = new Gtk.ColorDialogButton({
            rgba, dialog: new Gtk.ColorDialog({with_alpha: false}), valign: Gtk.Align.CENTER,
        });
        const row = new Adw.ActionRow({title});
        row.add_suffix(color);
        row.activatable_widget = color;
        return [row, () => {
            const chosen = color.rgba;
            return [chosen.red, chosen.green, chosen.blue].map(channel => channel.toFixed(6)).join(' ');
        }];
    }
    case 'textinput': {
        const row = new Adw.EntryRow({title, text: String(value ?? '')});
        return [row, () => row.text];
    }
    default:
        return null;
    }
}

function editableScene(group, scene, settings, windowCancellable) {
    if (scene?.type !== 'scene') return;
    const rows = new Adw.ExpanderRow({title: 'Ajustes da cena atual', subtitle: scene.title || scene.id});
    const controls = [];
    for (const [key, field] of Object.entries(scene.fields ?? {}).filter(([, field]) => field && typeof field === 'object')
        .sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0))) {
        const result = sceneField(key, field, scene.values?.[key] ?? field.value);
        if (!result) continue;
        const [row, getValue] = result;
        row.use_markup = false;
        rows.add_row(row);
        controls.push({key, getValue, previous: getValue()});
    }
    if (!controls.length) return;
    group.add(rows);
    saveRow(row => rows.add_row(row), 'Salvar ajustes da cena', async () => {
        const changed = controls.filter(control => control.getValue() !== control.previous);
        if (!changed.length) return;
        const values = Object.fromEntries(changed.map(({key, getValue}) => [key, getValue()]));
        await saveEngineConfig({properties: {...scene.values, ...values}}, scene.id);
        Object.assign(scene.values, values);
        for (const control of changed) control.previous = values[control.key];
        await refreshStill(scene.id, settings, windowCancellable);
    });
}

export function addEnginePreferences(page, settings, window) {
    const engine = new Adw.PreferencesGroup({title: 'Wallpaper Engine'});
    const available = hasEngine();
    const toggle = new Adw.SwitchRow({title: 'Usar o Wallpaper Engine',
        subtitle: available ? 'Adiciona a aba Workshop e permite animações no desktop.'
            : 'O renderizador precisa estar instalado.',
        sensitive: available});
    settings.bind('engine-enabled', toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
    engine.add(toggle);
    page.add(engine);
    if (!available) return;

    const cancellable = new Gio.Cancellable();
    window.connect('close-request', () => {
        cancellable.cancel();
        return false;
    });

    const controls = new Adw.PreferencesGroup({title: 'Reprodução', description: 'Carregando ajustes…'});
    page.add(controls);
    Promise.allSettled([engineConfig(), sceneOptions()]).then(([config, scene]) => {
        if (cancellable.is_cancelled()) return;
        if (config.status === 'rejected') {
            controls.description = config.reason.message;
            return;
        }
        controls.description = 'Alterações salvas automaticamente.';
        playback(controls, config.value, window);
        if (scene.status === 'fulfilled')
            editableScene(engine, scene.value, settings, cancellable);
    });
}
