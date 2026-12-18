use gtk::{glib, prelude::*};
use std::{rc::Rc, time::Duration};

use super::EditorState;

impl EditorState {
    pub(super) fn schedule_save(self: &Rc<Self>) {
        if !self.writable || self.updating.get() {
            return;
        }
        if !self.dirty.replace(true) {
            self.layout.status.set_label("Salvando…");
            self.layout.status.set_tooltip_text(None);
            self.layout.status.remove_css_class("error");
        }
        self.cancel_timer();
        let weak = Rc::downgrade(self);
        let timer = glib::timeout_add_local_once(Duration::from_millis(300), move || {
            if let Some(state) = weak.upgrade() {
                state.timer.take();
                state.flush();
            }
        });
        self.timer.replace(Some(timer));
    }

    pub(super) fn cancel_timer(&self) {
        if let Some(timer) = self.timer.take() {
            timer.remove();
        }
    }

    pub(super) fn collect_note(&self) {
        let mut session = self.session.borrow_mut();
        let active = session.active;
        let current = &mut session.tabs[active];
        let mut note = self.rich.snapshot();
        note.name = current.name.take();
        note.destination = current.destination.take();
        *current = note;
    }

    pub(super) fn flush(&self) -> bool {
        self.cancel_timer();
        if !self.dirty.get() {
            return true;
        }
        self.collect_note();
        self.refresh_title();
        let status = &self.layout.status;
        match self.storage.save(&self.session.borrow()) {
            Ok(()) => {
                self.dirty.set(false);
                status.set_label("Salvo");
                status.remove_css_class("error");
                status.set_tooltip_text(None);
                true
            }
            Err(error) => {
                status.set_label("Falha ao salvar o rascunho");
                status.add_css_class("error");
                status
                    .set_tooltip_text(Some(&format!("{}: {error}", self.storage.path().display())));
                false
            }
        }
    }
}
