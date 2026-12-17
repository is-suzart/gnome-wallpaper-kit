use gtk::{glib, prelude::*};
use std::rc::Rc;

use super::EditorState;

impl EditorState {
    pub fn bind_tab_rename(self: &Rc<Self>, button: &gtk::Button, index: usize) {
        let weak = Rc::downgrade(self);
        let anchor = button.downgrade();
        let gesture = gtk::GestureClick::builder()
            .button(1)
            .propagation_phase(gtk::PropagationPhase::Capture)
            .build();
        gesture.connect_released(move |gesture, presses, _, _| {
            if presses == 2
                && let (Some(state), Some(button)) = (weak.upgrade(), anchor.upgrade())
                && state.writable
            {
                gesture.set_state(gtk::EventSequenceState::Claimed);
                state.rename_tab(&button, index);
            }
        });
        button.add_controller(gesture);
    }

    fn rename_tab(self: &Rc<Self>, anchor: &gtk::Button, index: usize) {
        let popover = gtk::Popover::new();
        popover.add_css_class("notes-rename");
        popover.set_parent(anchor);
        let entry = gtk::Entry::builder().max_length(64).build();
        {
            let session = self.session.borrow();
            let note = &session.tabs[index];
            entry.set_text(&note.title());
            entry.set_placeholder_text(Some(&note.automatic_title()));
        }
        entry.update_property(&[gtk::accessible::Property::Label("Nome da aba")]);

        let confirm = gtk::Button::with_label("Renomear");
        confirm.add_css_class("notes-primary");
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
        row.append(&entry);
        row.append(&confirm);
        popover.set_child(Some(&row));

        let weak = Rc::downgrade(self);
        let popup = popover.downgrade();
        let submit = move |entry: &gtk::Entry| {
            if let Some(popup) = popup.upgrade() {
                popup.popdown();
            }
            if let Some(state) = weak.upgrade() {
                let title = entry.text();
                let title = title.trim();
                if let Some(note) = state.session.borrow_mut().tabs.get_mut(index) {
                    note.name = (!title.is_empty()).then(|| title.to_owned());
                }
                state.dirty.set(true);
                state.refresh_title();
                state.flush();
                state.layout.view.grab_focus();
            }
        };

        let confirm_submit = submit.clone();
        let confirm_entry = entry.clone();
        confirm.connect_clicked(move |_| confirm_submit(&confirm_entry));
        entry.connect_activate(submit);
        popover.connect_closed(|popover| popover.unparent());
        popover.popup();
        glib::idle_add_local_once(move || {
            entry.grab_focus();
            entry.select_region(0, -1);
        });
    }
}
