mod model;
mod storage;
mod ui;

use gtk::{gio, glib, prelude::*};
use std::cell::RefCell;

const APP_ID: &str = "com.bocchi.Notes";

fn main() -> glib::ExitCode {
    let app = gtk::Application::new(Some(APP_ID), gio::ApplicationFlags::HANDLES_COMMAND_LINE);
    app.add_main_option(
        "drawer",
        glib::Char::from(b'd'),
        glib::OptionFlags::NONE,
        glib::OptionArg::None,
        "Alterna o painel lateral",
        None,
    );
    let editor = RefCell::new(None::<ui::Editor>);
    app.connect_command_line(move |app, command| {
        let drawer = command.options_dict().contains("drawer");
        let mut editor = editor.borrow_mut();
        let existing = editor.is_some();
        let editor = editor.get_or_insert_with(|| ui::Editor::new(app));
        editor.present(drawer, existing);
        glib::ExitCode::SUCCESS
    });
    app.run()
}
