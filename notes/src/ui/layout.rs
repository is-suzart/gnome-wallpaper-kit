use gtk::{pango, prelude::*};

use super::tab_indicator::TabIndicator;
use crate::{APP_ID, model::SIZES};

pub struct Layout {
    pub window: gtk::ApplicationWindow,
    pub header: gtk::HeaderBar,
    pub drawer_controls: gtk::Box,
    pub dock_drawer: gtk::Button,
    pub view: gtk::TextView,
    pub tabs: gtk::Box,
    pub tab_scroll: gtk::ScrolledWindow,
    pub tab_indicator: TabIndicator,
    pub bold: gtk::ToggleButton,
    pub italic: gtk::ToggleButton,
    pub size: gtk::DropDown,
    pub status: gtk::Label,
}

impl Layout {
    pub fn new(app: &gtk::Application, buffer: &gtk::TextBuffer) -> Self {
        let window = gtk::ApplicationWindow::builder()
            .application(app)
            .default_width(760)
            .default_height(620)
            .title("Ryo")
            .build();
        window.add_css_class("bocchi-notes");

        let header = gtk::HeaderBar::new();
        header.add_css_class("notes-header");
        let brand = gtk::Box::new(gtk::Orientation::Horizontal, 9);
        let app_icon = gtk::Image::from_icon_name(APP_ID);
        app_icon.set_pixel_size(30);
        brand.append(&app_icon);
        let title = gtk::Label::new(Some("Ryo"));
        title.add_css_class("notes-title");
        brand.append(&title);
        header.set_title_widget(Some(&gtk::Box::default()));
        header.pack_start(&brand);
        window.set_titlebar(Some(&header));
        let drawer_controls = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        let open = icon("window-maximize-symbolic", "Abrir em janela", "win.window");
        open.add_css_class("notes-primary");
        open.add_css_class("notes-icon-only");
        drawer_controls.append(&open);
        let close = icon(
            "window-close-symbolic",
            "Fechar painel (Esc)",
            "win.close-drawer",
        );
        close.add_css_class("bocchi-circle-btn");
        drawer_controls.append(&close);
        header.pack_end(&drawer_controls);
        let dock_drawer = icon(
            "sidebar-show-right-symbolic",
            "Voltar ao painel lateral",
            "win.drawer",
        );
        dock_drawer.add_css_class("notes-primary");
        dock_drawer.add_css_class("notes-icon-only");
        dock_drawer.set_visible(false);
        header.pack_end(&dock_drawer);
        header.pack_end(&super::file_actions::menu_button());

        let root = gtk::Box::new(gtk::Orientation::Vertical, 9);
        root.add_css_class("notes-root");
        window.set_child(Some(&root));

        let (strip, tabs, tab_scroll, tab_indicator) = tab_strip();
        root.append(&strip);

        let (toolbar, bold, italic, size) = formatting();
        let view = gtk::TextView::builder()
            .buffer(buffer)
            .wrap_mode(gtk::WrapMode::WordChar)
            .top_margin(16)
            .bottom_margin(16)
            .left_margin(17)
            .right_margin(17)
            .pixels_below_lines(4)
            .build();
        view.update_property(&[gtk::accessible::Property::Label("Texto da nota")]);
        let editor = gtk::ScrolledWindow::builder()
            .vexpand(true)
            .child(&view)
            .build();
        editor.add_css_class("notes-paper");

        let status = gtk::Label::new(None);
        status.set_ellipsize(pango::EllipsizeMode::End);
        status.set_xalign(0.0);
        status.add_css_class("notes-status");
        let card = gtk::Box::new(gtk::Orientation::Vertical, 10);
        card.add_css_class("bocchi-card");
        card.add_css_class("notes-card");
        card.append(&toolbar);
        card.append(&editor);
        card.append(&status);
        root.append(&card);
        Self {
            window,
            header,
            drawer_controls,
            dock_drawer,
            view,
            tabs,
            tab_scroll,
            tab_indicator,
            bold,
            italic,
            size,
            status,
        }
    }
}

fn tab_strip() -> (gtk::Box, gtk::Box, gtk::ScrolledWindow, TabIndicator) {
    let tabs = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let (indicator, overlay) = TabIndicator::new(&tabs);
    let scroll = gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::External)
        .vscrollbar_policy(gtk::PolicyType::Never)
        .hexpand(true)
        .child(&overlay)
        .build();
    scroll.add_css_class("notes-tab-track");

    let strip = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    strip.append(&scroll);
    let add = icon("list-add-symbolic", "Nova aba (Ctrl+T)", "win.new");
    add.add_css_class("bocchi-pill-tonal");
    add.add_css_class("notes-icon-only");
    add.set_valign(gtk::Align::Center);
    strip.append(&add);
    let reopen = gtk::Button::with_label("Reabrir");
    reopen.set_tooltip_text(Some("Reabrir última aba (Ctrl+Shift+T)"));
    reopen.set_action_name(Some("win.reopen"));
    reopen.add_css_class("bocchi-pill-tonal");
    reopen.set_valign(gtk::Align::Center);
    strip.append(&reopen);
    (strip, tabs, scroll, indicator)
}

fn formatting() -> (
    gtk::Box,
    gtk::ToggleButton,
    gtk::ToggleButton,
    gtk::DropDown,
) {
    let bold = format_button("B", "Negrito (Ctrl+B)");
    bold.add_css_class("notes-bold");
    let italic = format_button("I", "Itálico (Ctrl+I)");
    italic.add_css_class("notes-italic");
    let labels: Vec<String> = SIZES.iter().map(|size| format!("{size} pt")).collect();
    let strings: Vec<&str> = labels.iter().map(String::as_str).collect();
    let size = gtk::DropDown::from_strings(&strings);
    size.set_tooltip_text(Some("Tamanho do texto em pontos"));
    size.update_property(&[gtk::accessible::Property::Label(
        "Tamanho do texto em pontos",
    )]);
    size.add_css_class("notes-size");
    size.set_valign(gtk::Align::Center);

    let group = gtk::Box::new(gtk::Orientation::Horizontal, 2);
    group.add_css_class("notes-segment");
    group.append(&bold);
    group.append(&italic);

    let toolbar = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    toolbar.append(&group);
    toolbar.append(&size);
    let lists = gtk::Box::new(gtk::Orientation::Horizontal, 2);
    lists.add_css_class("notes-segment");
    lists.append(&icon(
        "view-list-bullet-symbolic",
        "Lista com marcadores (Ctrl+Shift+L)",
        "win.bullets",
    ));
    lists.append(&icon(
        "checkbox-checked-symbolic",
        "Lista de tarefas (Ctrl+Shift+J)",
        "win.checklist",
    ));
    toolbar.append(&lists);
    (toolbar, bold, italic, size)
}

pub fn icon(name: &str, label: &str, action: &str) -> gtk::Button {
    let button = gtk::Button::from_icon_name(name);
    button.set_tooltip_text(Some(label));
    button.update_property(&[gtk::accessible::Property::Label(label)]);
    button.set_action_name(Some(action));
    button.add_css_class("flat");
    button
}

fn format_button(text: &str, label: &str) -> gtk::ToggleButton {
    let button = gtk::ToggleButton::builder()
        .label(text)
        .tooltip_text(label)
        .build();
    button.update_property(&[gtk::accessible::Property::Label(label)]);
    button.set_focus_on_click(false);
    button.add_css_class("flat");
    button
}
