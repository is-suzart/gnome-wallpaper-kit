use gtk::{gio, prelude::*};
use std::{path::Path, rc::Rc};

use super::EditorState;

pub fn menu_button() -> gtk::MenuButton {
    let menu = gio::Menu::new();
    menu.append(Some("Salvar em arquivo…"), Some("win.save-as"));
    menu.append(Some("Configurar atalho…"), Some("win.preferences"));
    let button = gtk::MenuButton::builder()
        .icon_name("view-more-symbolic")
        .tooltip_text("Mais opções")
        .menu_model(&menu)
        .build();
    button.update_property(&[gtk::accessible::Property::Label("Mais opções")]);
    button.add_css_class("notes-menu");
    button
}

impl EditorState {
    pub fn save_file(self: &Rc<Self>, choose_destination: bool) {
        let (destination, title) = {
            let session = self.session.borrow();
            let note = &session.tabs[session.active];
            (note.destination.clone(), note.title())
        };
        if !choose_destination && let Some(path) = &destination {
            self.write_text_file(path);
            return;
        }

        let dialog = gtk::FileDialog::builder()
            .title("Salvar nota como texto")
            .accept_label("Salvar")
            .modal(true)
            .build();
        if let Some(path) = &destination {
            dialog.set_initial_file(Some(&gio::File::for_path(path)));
        } else {
            let name = title.replace(['/', '\\'], "_");
            dialog.set_initial_name(Some(&format!("{name}.txt")));
        }

        let weak = Rc::downgrade(self);
        dialog.save(
            Some(&self.layout.window),
            gio::Cancellable::NONE,
            move |result| {
                let Some(state) = weak.upgrade() else { return };
                match result {
                    Ok(file) => match file.path() {
                        Some(path) => state.write_text_file(&path),
                        None => {
                            state.report_file_error("Escolha uma pasta local neste computador.")
                        }
                    },
                    Err(error)
                        if error.matches(gtk::DialogError::Dismissed)
                            || error.matches(gtk::DialogError::Cancelled) => {}
                    Err(error) => state.report_file_error(&error.to_string()),
                }
                state.layout.view.grab_focus();
            },
        );
    }

    fn write_text_file(&self, path: &Path) {
        let session_path = self.storage.path();
        let same_file = path
            .canonicalize()
            .ok()
            .zip(session_path.canonicalize().ok())
            .is_some_and(|(target, session)| target == session);
        if path == session_path || same_file {
            self.report_file_error("Escolha um arquivo diferente do armazenamento interno.");
            return;
        }

        self.collect_note();
        let mut session = self.session.borrow_mut();
        let active = session.active;
        let note = &mut session.tabs[active];
        let result = gio::File::for_path(path).replace_contents(
            note.text.as_bytes(),
            None,
            false,
            gio::FileCreateFlags::PRIVATE,
            gio::Cancellable::NONE,
        );
        if let Err(error) = result {
            self.report_file_error(&error.to_string());
            return;
        }

        note.destination = Some(path.to_owned());
        drop(session);
        self.dirty.set(true);
        if self.flush() {
            self.layout.status.set_label("Arquivo salvo");
            self.layout
                .status
                .set_tooltip_text(Some(&path.to_string_lossy()));
        }
    }

    fn report_file_error(&self, detail: &str) {
        self.layout.status.set_label("Falha ao salvar o arquivo");
        self.layout.status.set_tooltip_text(Some(detail));
        self.layout.status.add_css_class("error");
    }
}
