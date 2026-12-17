use gtk::{gdk, gio, glib, prelude::*};
use std::{fs, path::Path};

const BENTO: &str = include_str!("../../../shared/bento/components/gtk.css");
const BENTO_PALETTE: &str = "
@define-color bento_fg @notes_fg;
@define-color bento_card @notes_card;
@define-color bento_control @notes_control;
@define-color bento_accent @notes_accent;
@define-color bento_action @notes_action;
";
const CSS: &str = include_str!("notes.css");
const FALLBACK: &str = "
@define-color notes_surface @window_bg_color;
@define-color notes_glass alpha(@window_bg_color, .92);
@define-color notes_card @view_bg_color;
@define-color notes_control mix(@view_bg_color, @view_fg_color, .12);
@define-color notes_deep @window_bg_color;
@define-color notes_fg @window_fg_color;
@define-color notes_accent @accent_color;
@define-color notes_action @accent_color;
@define-color notes_on_accent @accent_fg_color;
";

pub struct Palette {
    _watch: Option<gio::FileMonitor>,
}

impl Palette {
    pub fn new(window: &gtk::ApplicationWindow) -> Self {
        let provider = gtk::CssProvider::new();
        let display = gdk::Display::default().expect("GTK display");
        // The generated global GTK overrides can otherwise flatten the Notes cards.
        // This provider lives in the Notes process and the widget rules are scoped.
        gtk::style_context_add_provider_for_display(
            &display,
            &provider,
            gtk::STYLE_PROVIDER_PRIORITY_USER + 1,
        );
        let directory = std::env::var_os("XDG_STATE_HOME")
            .map(std::path::PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| glib::home_dir().join(".local/state"))
            .join("wallpaper-carousel-palette");
        refresh(&provider, &directory, window);
        let watch = gio::File::for_path(&directory)
            .monitor_directory(gio::FileMonitorFlags::WATCH_MOVES, gio::Cancellable::NONE)
            .ok();
        if let Some(watch) = &watch {
            let weak = window.downgrade();
            watch.connect_changed(move |_, _, _, _| {
                if let Some(window) = weak.upgrade() {
                    refresh(&provider, &directory, &window);
                }
            });
        }
        Self { _watch: watch }
    }
}

fn refresh(provider: &gtk::CssProvider, directory: &Path, window: &gtk::ApplicationWindow) {
    let (definitions, light) = fs::read_to_string(directory.join("current/palette.css"))
        .ok()
        .and_then(|palette| bocchi_colors(&palette))
        .unwrap_or_else(|| {
            (
                FALLBACK.into(),
                !window.settings().is_gtk_application_prefer_dark_theme(),
            )
        });
    if light {
        window.add_css_class("bocchi-bento-light");
    } else {
        window.remove_css_class("bocchi-bento-light");
    }
    provider.load_from_data(&(definitions + BENTO_PALETTE + BENTO + CSS));
}

fn bocchi_colors(palette: &str) -> Option<(String, bool)> {
    // Match the semantic OKLCH roles in shared/palette.js and docs/DESIGN_SYSTEM.md.
    let surface = color(palette, "wc_292e38")?;
    let card = color(palette, "wc_313744")?;
    let control = color(palette, "wc_404859")?;
    let deep = color(palette, "wc_23272f")?;
    let foreground = color(palette, "wc_f9fafb")?;
    let accent = color(palette, "wc_83b9b8")?;
    let light = weighted_rgb(surface, |value| value) > 0.55;
    let action = if light {
        color(palette, "wc_63a6a5")?
    } else {
        accent
    };
    let opacity = if light { 0.94 } else { 0.88 };
    let accent_luminance = weighted_rgb(accent, |channel| {
        if channel <= 0.04045 {
            channel / 12.92
        } else {
            ((channel + 0.055) / 1.055).powf(2.4)
        }
    });
    let on_accent = if accent_luminance > 0.179 {
        "#000000"
    } else {
        "#ffffff"
    };
    Some((
        format!(
            "@define-color notes_surface #{surface};\n\
         @define-color notes_glass alpha(@notes_surface, {opacity});\n\
         @define-color notes_card #{card};\n\
         @define-color notes_control #{control};\n\
         @define-color notes_deep #{deep};\n\
         @define-color notes_fg #{foreground};\n\
         @define-color notes_accent #{accent};\n\
         @define-color notes_action #{action};\n\
         @define-color notes_on_accent {on_accent};\n"
        ),
        light,
    ))
}

fn color<'a>(palette: &'a str, key: &str) -> Option<&'a str> {
    let prefix = format!("@define-color {key} #");
    let hex = palette
        .lines()
        .find_map(|line| line.strip_prefix(&prefix))?
        .strip_suffix(';')?;
    (hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(hex)
}

fn weighted_rgb(hex: &str, convert: impl Fn(f64) -> f64) -> f64 {
    let channels = [0.2126, 0.7152, 0.0722];
    channels
        .iter()
        .enumerate()
        .map(|(index, weight)| {
            let start = index * 2;
            let channel = u8::from_str_radix(&hex[start..start + 2], 16).expect("validated hex");
            weight * convert(f64::from(channel) / 255.0)
        })
        .sum()
}
