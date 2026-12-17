use gtk::{gio, prelude::*};
use std::{path::Path, rc::Rc};

use super::EditorState;

pub fn footer(status: &gtk::Label) -> (gtk::Box, gtk::Button) {
    let footer = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    status.set_hexpand(true);

    let save_as = gtk::Button::with_label("Salvar como…");
    save_as.add_css_class("bocchi-pill-tonal");
    save_as.set_action_name(Some("win.save-as"));
    save_as.set_tooltip_text(Some(
        "Escolher o destino do arquivo de texto (Ctrl+Shift+S)",
    ));

    let save = gtk::Button::with_label("Salvar");
    save.add_css_class("notes-primary");
    save.set_action_name(Some("win.save"));

    footer.append(status);
    footer.append(&save_as);
    footer.append(&save);
    (footer, save)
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
        self.update_save_destination();
        if self.flush() {
            self.layout.status.set_label("Arquivo salvo");
            self.layout
                .status
                .set_tooltip_text(Some(&path.to_string_lossy()));
        }
    }

    pub fn update_save_destination(&self) {
        let session = self.session.borrow();
        let destination = &session.tabs[session.active].destination;
        let hint = destination.as_ref().map_or_else(
            || "Salvar em um arquivo de texto (Ctrl+S)".into(),
            |path| format!("Salvar em {} (Ctrl+S)", path.display()),
        );
        self.layout.save.set_tooltip_text(Some(&hint));
    }

    fn report_file_error(&self, detail: &str) {
        self.layout.status.set_label("Falha ao salvar o arquivo");
        self.layout.status.set_tooltip_text(Some(detail));
        self.layout.status.add_css_class("error");
    }
}
