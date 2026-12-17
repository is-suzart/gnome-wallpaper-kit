use gtk::{glib, pango, prelude::*};
use std::rc::Rc;

use super::{EditorState, layout::icon};
use crate::model::Session;

impl EditorState {
    pub fn load_tab(self: &Rc<Self>) {
        self.load_note();
        self.render_tabs();
    }

    fn load_note(&self) {
        self.updating.set(true);
        let session = self.session.borrow();
        self.rich.load(&session.tabs[session.active]);
        drop(session);
        self.updating.set(false);
        self.sync_controls();
        self.update_save_destination();
    }

    pub fn change_tabs(self: &Rc<Self>, change: impl FnOnce(&mut Session)) {
        self.cancel_timer();
        self.collect_note();
        change(&mut self.session.borrow_mut());
        self.load_tab();
        self.set_enabled("reopen", !self.session.borrow().closed.is_empty());
        self.dirty.set(true);
        self.flush();
        self.layout.view.grab_focus();
    }

    fn render_tabs(self: &Rc<Self>) {
        while let Some(child) = self.layout.tabs.first_child() {
            self.layout.tabs.remove(&child);
        }
        let session = self.session.borrow();
        for (index, note) in session.tabs.iter().enumerate() {
            let tab = gtk::Box::new(gtk::Orientation::Horizontal, 0);
            tab.add_css_class("notes-tab");
            let button = gtk::Button::with_label(&note.title());
            button.add_css_class("notes-tab-label");
            if let Some(label) = button.child().and_downcast::<gtk::Label>() {
                label.set_max_width_chars(15);
                label.set_ellipsize(pango::EllipsizeMode::End);
            }
            button.set_tooltip_text(Some(&note.title()));
            self.bind_tab_rename(&button, index);
            let weak = Rc::downgrade(self);
            button.connect_clicked(move |_| {
                if let Some(state) = weak.upgrade() {
                    state.select_tab(index);
                }
            });
            tab.append(&button);
            let close = icon("window-close-symbolic", "Fechar aba (Ctrl+W)", "win.close");
            close.add_css_class("notes-tab-close");
            tab.append(&close);
            self.layout.tabs.append(&tab);
        }
        drop(session);
        self.sync_active_tab();
    }

    fn select_tab(&self, index: usize) {
        if self.session.borrow().active != index {
            self.collect_note();
            self.session.borrow_mut().active = index;
            self.load_note();
            self.sync_active_tab();
            self.dirty.set(true);
            self.flush();
        }
        self.layout.view.grab_focus();
    }

    fn sync_active_tab(&self) {
        let selected = self.session.borrow().active;
        let mut child = self.layout.tabs.first_child();
        let mut index = 0;
        while let Some(tab) = child.and_downcast::<gtk::Box>() {
            let active = index == selected;
            if active {
                tab.add_css_class("active");
                self.layout.tab_indicator.follow(&self.layout.tabs, &tab);
            } else {
                tab.remove_css_class("active");
            }
            if let Some(label) = tab.first_child().and_downcast::<gtk::Button>() {
                label.update_state(&[gtk::accessible::State::Selected(Some(active))]);
            }
            if let Some(close) = tab.last_child() {
                close.set_opacity(if active { 1.0 } else { 0.0 });
                close.set_can_target(active);
                close.set_focusable(active);
                close.update_state(&[gtk::accessible::State::Hidden(!active)]);
            }
            child = tab.next_sibling();
            index += 1;
        }
        self.reveal_active_tab();
    }

    pub fn bind_tab_scroll(self: &Rc<Self>) {
        let weak = Rc::downgrade(self);
        self.layout
            .tab_scroll
            .hadjustment()
            .connect_changed(move |_| {
                if let Some(state) = weak.upgrade() {
                    state.reveal_active_tab();
                }
            });
    }

    fn reveal_active_tab(&self) {
        let Some(tab) = self.active_tab() else { return };
        let adjustment = self.layout.tab_scroll.hadjustment();
        let tabs = self.layout.tabs.clone();
        glib::idle_add_local_once(move || {
            if let Some(bounds) = tab.compute_bounds(&tabs) {
                let start = f64::from(bounds.x());
                adjustment.clamp_page(start, start + f64::from(bounds.width()));
            }
        });
    }

    fn active_tab(&self) -> Option<gtk::Box> {
        let mut tab = self.layout.tabs.first_child();
        for _ in 0..self.session.borrow().active {
            tab = tab.and_then(|widget| widget.next_sibling());
        }
        tab.and_downcast()
    }

    pub fn refresh_title(&self) {
        let session = self.session.borrow();
        if let Some(tab) = self.active_tab()
            && let Some(button) = tab.first_child().and_downcast::<gtk::Button>()
        {
            let title = session.tabs[session.active].title();
            if button.label().as_deref() != Some(&title) {
                button.set_label(&title);
                button.set_tooltip_text(Some(&title));
                self.layout.tab_indicator.follow(&self.layout.tabs, &tab);
                self.reveal_active_tab();
            }
        }
    }
}
