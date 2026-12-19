use gtk::{gio, prelude::*};
use std::rc::Rc;

use super::{EditorState, lists};
use crate::model::{DEFAULT_SIZE, Format, SIZES};

impl EditorState {
    pub fn bind_actions(self: &Rc<Self>, app: &gtk::Application) {
        self.action(app, "new", &["<Control>t"], |state| {
            state.change_tabs(|session| session.new_tab())
        });
        self.action(app, "close", &["<Control>w"], |state| {
            state.change_tabs(|session| session.close_tab())
        });
        self.action(app, "reopen", &["<Control><Shift>t"], |state| {
            state.change_tabs(|session| session.reopen_tab())
        });
        self.action(app, "save", &["<Control>s"], |state| {
            state.save_file(false);
        });
        self.action(app, "save-as", &["<Control><Shift>s"], |state| {
            state.save_file(true);
        });
        for (name, key, checklist) in [
            ("bullets", "<Control><Shift>l", false),
            ("checklist", "<Control><Shift>j", true),
        ] {
            self.action(app, name, &[key], move |state| {
                lists::toggle_list(&state.rich.buffer, checklist);
                state.layout.view.grab_focus();
            });
            self.set_enabled(name, self.writable);
        }
        self.action(
            app,
            "check",
            &["<Control>Return", "<Control>KP_Enter"],
            |state| {
                lists::toggle_current_checkbox(&state.rich.buffer);
            },
        );
        self.action(app, "close-drawer", &["Escape"], |state| {
            state.layout.window.close();
        });
        self.action(app, "window", &[], |state| {
            state.set_drawer(false);
            state.layout.view.grab_focus();
        });
        self.action(app, "drawer", &[], |state| {
            state.set_drawer(true);
            state.layout.view.grab_focus();
        });
        self.action(app, "preferences", &[], |state| {
            let tweaks = gtk::glib::home_dir().join(".local/bin/bocchi-tweaks");
            let result = if tweaks.is_file() {
                gio::Subprocess::newv(
                    &[tweaks.as_os_str(), "--tab".as_ref(), "modules".as_ref()],
                    gio::SubprocessFlags::NONE,
                )
            } else {
                gio::Subprocess::newv(
                    &[
                        "gnome-extensions".as_ref(),
                        "prefs".as_ref(),
                        "bocchi-box@is-suzart".as_ref(),
                    ],
                    gio::SubprocessFlags::NONE,
                )
            };
            match result {
                Ok(process) => {
                    let label = state.layout.status.clone();
                    process.wait_check_async(gio::Cancellable::NONE, move |result| {
                        if result.is_err() {
                            label.set_label("Abra as preferências no Bocchi Tweaks → Módulos.");
                        }
                    });
                }
                Err(error) => state.layout.status.set_label(&error.to_string()),
            }
        });
        for (name, key, format, button) in [
            ("bold", "<Control>b", Format::Bold, &self.layout.bold),
            ("italic", "<Control>i", Format::Italic, &self.layout.italic),
        ] {
            self.action(app, name, &[key], move |state| {
                let style = state.rich.style();
                let enabled = match format {
                    Format::Bold => !style.bold,
                    _ => !style.italic,
                };
                state.format(format, enabled);
            });
            let weak = Rc::downgrade(self);
            button.connect_toggled(move |button| {
                if let Some(state) = weak.upgrade().filter(|state| !state.syncing_controls.get()) {
                    state.format(format, button.is_active());
                }
            });
        }
        let weak = Rc::downgrade(self);
        self.layout.size.connect_selected_notify(move |picker| {
            if let Some(state) = weak.upgrade().filter(|state| !state.syncing_controls.get()) {
                let size = SIZES
                    .get(picker.selected() as usize)
                    .copied()
                    .unwrap_or(DEFAULT_SIZE);
                state.format(Format::Size(size), true);
            }
        });
        for name in [
            "bold", "italic", "new", "close", "reopen", "save", "save-as", "check",
        ] {
            self.set_enabled(name, self.writable);
        }
        self.layout.bold.set_sensitive(self.writable);
        self.layout.italic.set_sensitive(self.writable);
        self.layout.size.set_sensitive(self.writable);
        self.set_enabled(
            "reopen",
            self.writable && !self.session.borrow().closed.is_empty(),
        );
    }

    fn action(
        self: &Rc<Self>,
        app: &gtk::Application,
        name: &str,
        keys: &[&str],
        activate: impl Fn(&Rc<Self>) + 'static,
    ) {
        let action = gio::SimpleAction::new(name, None);
        let weak = Rc::downgrade(self);
        action.connect_activate(move |_, _| {
            if let Some(state) = weak.upgrade() {
                activate(&state);
            }
        });
        self.layout.window.add_action(&action);
        app.set_accels_for_action(&format!("win.{name}"), keys);
    }

    pub fn set_enabled(&self, name: &str, enabled: bool) {
        if let Some(action) = self
            .layout
            .window
            .lookup_action(name)
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(enabled);
        }
    }

    fn format(self: &Rc<Self>, format: Format, enabled: bool) {
        self.rich.change(format, enabled);
        self.sync_controls();
        self.schedule_save();
        self.layout.view.grab_focus();
    }

    pub fn sync_controls(&self) {
        if self.updating.get() {
            return;
        }
        self.syncing_controls.set(true);
        let style = self.rich.style();
        self.layout.bold.set_active(style.bold);
        self.layout.italic.set_active(style.italic);
        let size = SIZES
            .iter()
            .position(|size| *size == style.size)
            .unwrap_or(1);
        self.layout.size.set_selected(size as u32);
        self.syncing_controls.set(false);
    }
}
