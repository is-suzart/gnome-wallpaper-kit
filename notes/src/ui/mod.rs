mod actions;
mod file_actions;
mod layout;
mod lists;
mod palette;
mod rename;
mod rich_text;
mod save_draft;
#[path = "../../../shared/bento/components/gtk_tab_indicator.rs"]
mod tab_indicator;
mod tabs;
mod text_tags;

use gtk::{glib, prelude::*};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::{model::Session, storage::Storage};
use layout::Layout;
use rich_text::RichText;

const DRAWER_TITLE: &str = "Ryo · Painel";

#[derive(Clone)]
pub struct Editor(Rc<EditorState>);

struct EditorState {
    layout: Layout,
    rich: RichText,
    session: RefCell<Session>,
    storage: Storage,
    timer: RefCell<Option<glib::SourceId>>,
    updating: Cell<bool>,
    syncing_controls: Cell<bool>,
    drawer: Cell<bool>,
    dirty: Cell<bool>,
    writable: bool,
    _palette: palette::Palette,
}

impl Editor {
    pub fn new(app: &gtk::Application) -> Self {
        let storage = Storage::new(&glib::user_data_dir());
        let loaded = storage.load();
        let writable = loaded.is_ok();
        let rich = RichText::new();
        let layout = Layout::new(app, &rich.buffer);
        let palette = palette::Palette::new(&layout.window);
        if let Err(error) = &loaded {
            eprintln!("Ryo: {}: {error}", storage.path().display());
            layout
                .status
                .set_label("Erro ao abrir as notas. Arquivo preservado.");
            layout.status.add_css_class("error");
            layout
                .status
                .set_tooltip_text(Some(&format!("{}: {error}", storage.path().display())));
            layout.view.set_editable(false);
        } else {
            layout.status.set_label(if storage.path().is_file() {
                "Salvo"
            } else {
                "Salvamento automático"
            });
        }
        let state = Rc::new(EditorState {
            layout,
            rich,
            storage,
            writable,
            _palette: palette,
            session: RefCell::new(loaded.unwrap_or_default()),
            timer: RefCell::default(),
            updating: Cell::default(),
            syncing_controls: Cell::default(),
            drawer: Cell::default(),
            dirty: Cell::default(),
        });
        state.load_tab();
        state.bind(app);
        Self(state)
    }

    pub fn present(&self, drawer: bool, existing: bool) {
        let state = &self.0;
        if drawer && existing && state.drawer.get() && state.layout.window.is_visible() {
            state.layout.window.close();
            return;
        }
        state.set_drawer(drawer);
        state.layout.window.present();
        state.layout.view.grab_focus();
    }
}

impl EditorState {
    fn bind(self: &Rc<Self>, app: &gtk::Application) {
        self.bind_actions(app);
        self.bind_tab_scroll();
        lists::bind(&self.layout.view);
        let weak = Rc::downgrade(self);
        self.layout.window.connect_close_request(move |_| {
            // Keep the editor open when the draft cannot be written.
            if weak.upgrade().is_some_and(|state| !state.flush()) {
                glib::Propagation::Stop
            } else {
                glib::Propagation::Proceed
            }
        });
        let weak = Rc::downgrade(self);
        app.connect_shutdown(move |_| {
            if let Some(state) = weak.upgrade() {
                state.flush();
            }
        });
        let weak = Rc::downgrade(self);
        self.rich.buffer.connect_changed(move |_| {
            if let Some(state) = weak.upgrade() {
                state.schedule_save();
            }
        });
        let weak = Rc::downgrade(self);
        self.rich.buffer.connect_mark_set(move |_, _, mark| {
            if matches!(mark.name().as_deref(), Some("insert" | "selection_bound"))
                && let Some(state) = weak.upgrade()
            {
                state.sync_controls();
                state.schedule_save();
            }
        });
    }

    fn set_drawer(&self, drawer: bool) {
        self.drawer.set(drawer);
        let window = &self.layout.window;
        if drawer {
            window.unmaximize();
            window.add_css_class("drawer");
            window.set_title(Some(DRAWER_TITLE));
        } else {
            window.remove_css_class("drawer");
            window.set_title(Some("Ryo"));
        }
        self.layout.header.set_show_title_buttons(!drawer);
        self.layout.drawer_controls.set_visible(drawer);
        self.layout.dock_drawer.set_visible(!drawer);
        self.set_enabled("window", drawer);
        self.set_enabled("drawer", !drawer);
        self.set_enabled("close-drawer", drawer);
    }
}
