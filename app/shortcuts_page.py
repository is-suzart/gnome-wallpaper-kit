"""Keyboard shortcut editor: capture, conflicts, custom shortcuts and per-key reset.

Each shortcut is an expander row: the combinations already recorded, an action
to record another one and, for system shortcuts, the individual reset. A new
combination is checked against every live GNOME and Bocchi shortcut before it
is written.
"""

from gi.repository import Adw, Gdk, GLib, Gtk

from bocchi_grouped_list import BentoPreferencesGroup
from bocchi_settings import SettingsPane, add_action_button, has_key, settings_for
from keyboard_shortcuts import (
    CUSTOM_BINDING_KEY,
    CUSTOM_LIST_KEY,
    DISABLED,
    CustomKeybindings,
    accel_from_event,
    accel_label,
    apply_binding_change,
    binding_strings,
    bindings_of,
    catalog_entries,
    default_bindings,
    is_default_binding,
    parse_accel,
    plan_conflicts,
    static_bindings,
    supports_multiple,
)


def _escape(text):
    return GLib.markup_escape_text(str(text))


def _icon_button(icon_name, tooltip, activate):
    button = Gtk.Button(icon_name=icon_name, tooltip_text=tooltip, valign=Gtk.Align.CENTER)
    button.add_css_class("bocchi-icon-btn")
    button.update_property([Gtk.AccessibleProperty.LABEL], [tooltip])
    button.connect("clicked", lambda *_args: activate())
    return button


def show_message(parent, heading, body):
    """Modal notice with a single close button."""
    dialog = Adw.AlertDialog(heading=heading, body=body)
    dialog.add_response("close", "Fechar")
    dialog.set_default_response("close")
    dialog.set_close_response("close")
    dialog.present(parent)


def confirm(parent, heading, body, on_accept, accept_label="Substituir"):
    """Modal question that runs on_accept() only when the user confirms."""
    dialog = Adw.AlertDialog(heading=heading, body=body)
    dialog.add_response("cancel", "Cancelar")
    dialog.add_response("accept", accept_label)
    dialog.set_response_appearance("accept", Adw.ResponseAppearance.DESTRUCTIVE)
    dialog.set_default_response("cancel")
    dialog.set_close_response("cancel")
    dialog.connect("response", lambda _dialog, response: on_accept() if response == "accept" else None)
    dialog.present(parent)


def capture_shortcut(parent, title, on_done):
    """Modal that records a combination: Esc cancels, Backspace disables.

    on_done(accel) receives the accelerator, "" to disable or None on cancel.
    """
    dialog = Adw.AlertDialog(
        heading=title,
        body=("Se o GNOME pedir permissão para capturar os atalhos, escolha Permitir. "
              "Pressione Super, Ctrl ou Alt junto com uma tecla. Esc cancela e Backspace desativa."),
    )
    dialog.add_response("cancel", "Cancelar")
    dialog.add_response("disable", "Desativar")
    dialog.set_default_response("cancel")
    dialog.set_close_response("cancel")
    result = None
    inhibited_surface = None

    def inhibit():
        nonlocal inhibited_surface
        if not dialog.get_mapped():
            return GLib.SOURCE_REMOVE
        native = dialog.get_native()
        surface = native.get_surface() if native else None
        if isinstance(surface, Gdk.Toplevel) and not surface.get_property("shortcuts-inhibited"):
            inhibited_surface = surface
            surface.inhibit_system_shortcuts(None)
        return GLib.SOURCE_REMOVE

    def restore(*_args):
        nonlocal inhibited_surface
        if inhibited_surface is not None:
            inhibited_surface.restore_system_shortcuts()
            inhibited_surface = None

    def on_response(_dialog, response):
        restore()
        value = "" if response == "disable" else result
        GLib.idle_add(lambda: (on_done(value), GLib.SOURCE_REMOVE)[1])

    def on_key(_controller, keyval, _keycode, modifiers):
        nonlocal result
        mask = modifiers & Gtk.accelerator_get_default_mod_mask()
        if keyval == Gdk.KEY_Escape and not mask:
            result = None
            dialog.close()
        elif keyval == Gdk.KEY_BackSpace and not mask:
            result = ""
            dialog.close()
        else:
            accel = accel_from_event(keyval, modifiers)
            if accel is not None:
                result = accel
                dialog.close()
        return True

    controller = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
    controller.connect("key-pressed", on_key)
    dialog.add_controller(controller)
    dialog.connect("response", on_response)
    dialog.connect("map", lambda *_args: GLib.idle_add(inhibit))
    dialog.connect("unmap", restore)
    dialog.connect("closed", restore)
    dialog.present(parent)


def edit_custom_shortcut(parent, shortcut, on_save, on_remove=None):
    """Name and command of a custom shortcut; on_save(name, command) applies them."""
    creating = shortcut is None
    dialog = Adw.AlertDialog(
        heading="Novo atalho personalizado" if creating else "Editar atalho personalizado",
        body="O atalho executa o comando quando a combinação for pressionada.",
    )
    dialog.set_content_width(460)
    dialog.add_response("cancel", "Cancelar")
    dialog.add_response("save", "Salvar")
    if not creating:
        dialog.add_response("remove", "Remover")
        dialog.set_response_appearance("remove", Adw.ResponseAppearance.DESTRUCTIVE)
    dialog.set_default_response("save")
    dialog.set_close_response("cancel")
    group = BentoPreferencesGroup()
    name = Adw.EntryRow(title="Nome")
    command = Adw.EntryRow(title="Comando")
    if shortcut is not None:
        name.set_text(shortcut.name)
        command.set_text(shortcut.command)
    group.add(name)
    group.add(command)
    dialog.set_extra_child(group)

    def validate(*_args):
        dialog.set_response_enabled("save", bool(name.get_text().strip() and command.get_text().strip()))

    def on_response(_dialog, response):
        if response == "save":
            on_save(name.get_text().strip(), command.get_text().strip())
        elif response == "remove" and on_remove is not None:
            on_remove()

    name.connect("changed", validate)
    command.connect("changed", validate)
    validate()
    dialog.connect("response", on_response)
    dialog.present(parent)


class _Target:
    """The shortcut a row edits: a GSettings key or a custom keybinding path."""

    def __init__(self, settings, key, label, *, path=None, command=""):
        self.settings = settings
        self.key = key
        self.label = label
        self.path = path
        self.command = command

    @property
    def ident(self):
        return (self.path or self.settings.props.settings_schema.get_id(), self.key)

    @property
    def writable(self):
        return has_key(self.settings, self.key) and self.settings.is_writable(self.key)

    @property
    def is_default(self):
        return is_default_binding(self.settings, self.key)

    def accels(self):
        return bindings_of(self.settings, self.key)


class ShortcutsPane(SettingsPane):
    """Custom shortcuts plus every catalogued GNOME shortcut, grouped by section."""

    def __init__(self, notify):
        super().__init__()
        self._notify = notify
        self._settings = {}
        self._children = {}
        self._custom = CustomKeybindings()
        self._custom_rows = {}
        self._custom_targets = {}
        self._build_custom()
        sections = {}
        for section, schema_id, key, label in catalog_entries():
            sections.setdefault(section, []).append((schema_id, key, label))
        for section, entries in sections.items():
            self._build_section(section, entries)
        if not any(isinstance(row, Adw.ExpanderRow) for row in self.controls.values()):
            self.group("Atalhos do sistema").set_description(
                "Nenhum atalho do sistema está disponível nesta sessão.")

    def _settings_for(self, schema_id):
        if schema_id not in self._settings:
            self._settings[schema_id] = settings_for(schema_id)
        return self._settings[schema_id]

    def _build_section(self, title, entries):
        group = self.group(title)
        added = 0
        for schema_id, key, label in entries:
            settings = self._settings_for(schema_id)
            if settings is None:
                continue
            target = _Target(settings, key, label)
            row = Adw.ExpanderRow(title=_escape(label))
            self.remember(f"{schema_id}:{key}", row)
            self._fill_row(row, target)
            for signal in (f"changed::{target.key}", f"writable-changed::{target.key}"):
                target.settings.connect(
                    signal, lambda *_args, row=row, target=target: self._fill_row(row, target))
            group.add(row)
            added += 1
        if not added:
            self.remove(group)

    def _fill_row(self, row, target, *, custom=False):
        """Rebuild the actions of one expander row from the current value."""
        for child in self._children.pop(row, []):
            row.remove(child)
        writable = target.writable
        accels = target.accels()
        summary = ", ".join(accel_label(accel) for accel in accels) or DISABLED
        fixed = static_bindings(target.settings, target.key)
        if fixed:
            summary += " · tecla de hardware: " + ", ".join(accel_label(accel) for accel in fixed)
        if custom and target.command:
            summary = f"{target.command} · {summary}"
        row.set_subtitle(_escape(summary))
        children = [self._accel_row(target, accel, index, writable) for index, accel in enumerate(accels)]
        if not accels or supports_multiple(target.settings, target.key):
            add = Adw.ActionRow(title="Adicionar combinação", activatable=writable,
                                subtitle="Grava outra combinação para este atalho")
            add.connect("activated", lambda *_args: self._capture(target))
            children.append(add)
        if custom:
            children.extend(self._custom_actions(target))
        else:
            children.append(self._reset_row(target, writable))
        for child in children:
            row.add_row(child)
        self._children[row] = children

    def _accel_row(self, target, accel, index, writable):
        expected = target.settings.get_value(target.key)
        item = Adw.ActionRow(title=_escape(accel_label(accel)), subtitle="Combinação gravada",
                             activatable=writable)
        item.connect("activated", lambda *_args: self._capture(target, index, expected))
        remove = _icon_button("edit-clear-symbolic", "Remover esta combinação",
                              lambda: self._remove(target, index, expected))
        remove.set_sensitive(writable)
        item.add_suffix(remove)
        return item

    def _reset_row(self, target, writable):
        defaults = default_bindings(target.settings, target.key)
        row = Adw.ActionRow(
            title="Restaurar padrão",
            subtitle=_escape(", ".join(accel_label(accel) for accel in defaults) or DISABLED),
            activatable=writable and not target.is_default,
        )
        row.connect("activated", lambda *_args: self._reset(target))
        return row

    def _custom_actions(self, target):
        edit = Adw.ActionRow(title="Editar nome e comando", activatable=True)
        edit.connect("activated", lambda *_args: self._edit_custom(target))
        remove = Adw.ActionRow(title="Remover atalho", activatable=self._custom.writable)
        remove.connect("activated", lambda *_args: self._remove_custom(target))
        return [edit, remove]

    # ------------------------------------------------------------- capture
    def _capture(self, target, index=None, expected=None):
        if expected is None:
            expected = target.settings.get_value(target.key)
        if not self._still_editable(target, expected):
            return
        capture_shortcut(self, f"Novo atalho — {target.label}",
                         lambda accel: self._apply_capture(target, accel, index, expected))

    def _still_editable(self, target, expected):
        if target.path is not None and target.path not in self._custom.paths():
            self._notify("Este atalho foi removido durante a edição.")
            return False
        if target.settings.get_value(target.key) != expected:
            self._notify("O atalho mudou durante a edição. Abra a combinação novamente.")
            return False
        if not target.writable:
            self._notify("Este atalho não pode ser alterado nesta sessão.")
            return False
        return True

    def _apply_capture(self, target, accel, index, expected):
        if accel is None:
            return
        if not self._still_editable(target, expected):
            return
        if not accel:
            if index is not None:
                self._remove(target, index, expected)
            return
        accels = binding_strings(expected)
        parsed = parse_accel(accel)
        visible = [position for position, value in enumerate(accels) if parse_accel(value) is not None]
        if index is not None and not 0 <= index < len(visible):
            self._notify("A combinação não está mais disponível.")
            return
        position = visible[index] if index is not None else None
        if any(parse_accel(value) == parsed for i, value in enumerate(accels) if i != position):
            self._notify("Esta combinação já está neste atalho.")
            return
        if position is not None:
            accels[position] = accel
        elif supports_multiple(target.settings, target.key):
            accels.append(accel)
        else:
            accels = [accel]
        self._save(target, expected, accels, (accel,), f"{target.label}: {accel_label(accel)}")

    def _save(self, target, expected, values, claimed, success, *, reset=False):
        conflicts = plan_conflicts(claimed, ignore=target.ident, custom=self._custom)
        blocked = [change.binding for change in conflicts.values() if not change.binding.writable]
        if blocked:
            show_message(self, "Combinação indisponível",
                         f"«{blocked[0].label}» usa esta combinação e está bloqueado para edição.")
            return

        def commit():
            if not self._still_editable(target, expected):
                return
            current = plan_conflicts(claimed, ignore=target.ident, custom=self._custom)
            if ({ident: change[1:] for ident, change in current.items()}
                    != {ident: change[1:] for ident, change in conflicts.items()}):
                self._notify("Os atalhos em conflito mudaram. Tente novamente.")
                return
            if not apply_binding_change(target.settings, target.key, expected, values, current, reset=reset):
                self._notify("Não foi possível aplicar a alteração do atalho.")
                return
            self._notify(success)

        if conflicts:
            bindings = list(conflicts.values())
            names = ", ".join(f"«{change.binding.label}»" for change in bindings[:3])
            if len(conflicts) > 3:
                names += f" e mais {len(conflicts) - 3}"
            verb = "já usam" if len(conflicts) > 1 else "já usa"
            confirm(self, "Atalho já em uso", f"{names} {verb} uma das combinações. Substituir?", commit)
        else:
            commit()

    def _remove(self, target, index, expected):
        if not self._still_editable(target, expected):
            return
        accels = binding_strings(expected)
        visible = [position for position, value in enumerate(accels) if parse_accel(value) is not None]
        if not 0 <= index < len(visible):
            return
        del accels[visible[index]]
        self._save(target, expected, accels, (), f"{target.label}: combinação removida")

    def _reset(self, target):
        expected = target.settings.get_value(target.key)
        if self._still_editable(target, expected):
            defaults = default_bindings(target.settings, target.key)
            self._save(target, expected, (), defaults, f"Atalho restaurado: {target.label}", reset=True)

    # ------------------------------------------------------ custom shortcuts
    def _build_custom(self):
        group = self.group("Atalhos personalizados")
        self.remember("custom-shortcuts", group)
        self._custom_group = group
        self._add_row = Adw.ActionRow(
            title="Adicionar atalho personalizado",
            subtitle="Escolha um nome, um comando e grave a combinação",
        )
        self._add_row.set_sensitive(self._custom.writable)
        add_action_button(self._add_row, "Adicionar", self._add_custom)
        self._fill_custom()
        if self._custom.available:
            self._custom.settings.connect(f"changed::{CUSTOM_LIST_KEY}", lambda *_args: self._fill_custom())
            self._custom.settings.connect(f"writable-changed::{CUSTOM_LIST_KEY}",
                                          lambda *_args: self._add_row.set_sensitive(self._custom.writable))

    def _fill_custom(self):
        entries = self._custom.entries()
        paths = {entry.path for entry in entries}
        for path in [path for path in self._custom_rows if path not in paths]:
            self._custom_group.remove(self._custom_rows.pop(path))
            self._custom_targets.pop(path, None)
        for entry in entries:
            if entry.path in self._custom_rows:
                continue
            target = _Target(entry.settings, CUSTOM_BINDING_KEY, entry.name or "Atalho personalizado",
                             path=entry.path, command=entry.command)
            row = Adw.ExpanderRow(title=_escape(target.label))
            self._fill_row(row, target, custom=True)
            for key in ("name", "command", CUSTOM_BINDING_KEY):
                entry.settings.connect(f"changed::{key}",
                                       lambda *_args, path=entry.path: self._refresh_custom(path))
            self._custom_group.add(row)
            self._custom_rows[entry.path] = row
            self._custom_targets[entry.path] = target
        if self._add_row.get_parent() is not None:
            self._custom_group.remove(self._add_row)
        self._custom_group.add(self._add_row)

    def _refresh_custom(self, path):
        target = self._custom_targets.get(path)
        row = self._custom_rows.get(path)
        if target is None or row is None:
            return
        target.label = target.settings.get_string("name") or "Atalho personalizado"
        target.command = target.settings.get_string("command")
        row.set_title(_escape(target.label))
        self._fill_row(row, target, custom=True)

    def _add_custom(self):
        if not self._custom.writable:
            self._notify("Os atalhos personalizados não podem ser alterados nesta sessão.")
            return
        edit_custom_shortcut(self, None, self._create_custom)

    def _create_custom(self, name, command):
        path = self._custom.create(name, command)
        if path is None:
            self._notify("Não foi possível criar o atalho personalizado.")
            return
        self._notify(f"Atalho criado: {name}. Grave a combinação.")

    def _edit_custom(self, target):
        shortcut = next((entry for entry in self._custom.entries() if entry.path == target.path), None)
        if shortcut is None:
            return
        edit_custom_shortcut(self, shortcut,
                             lambda name, command: self._save_custom(target, name, command),
                             lambda: self._remove_custom(target))

    def _save_custom(self, target, name, command):
        if self._custom.update(target.path, name, command):
            self._notify(f"Atalho atualizado: {name}")
        else:
            self._notify("Não foi possível alterar o atalho personalizado.")

    def _remove_custom(self, target):
        if self._custom.remove(target.path):
            self._notify("Atalho personalizado removido.")
        else:
            self._notify("Não foi possível remover o atalho personalizado.")
