use crate::model::{Format, SIZES};
use gtk::prelude::*;

#[derive(Clone, Copy)]
pub struct TextStyle {
    pub bold: bool,
    pub italic: bool,
    pub size: i32,
}

pub(super) fn formats() -> impl Iterator<Item = Format> {
    [Format::Bold, Format::Italic]
        .into_iter()
        .chain(SIZES.into_iter().map(Format::Size))
}

pub(super) fn valid(format: Format) -> bool {
    match format {
        Format::Size(size) => SIZES.contains(&size),
        _ => true,
    }
}

pub(super) fn tag_name(format: Format) -> String {
    match format {
        Format::Bold => "bold".into(),
        Format::Italic => "italic".into(),
        Format::Size(size) => format!("size-{size}"),
    }
}

pub(super) fn tag(buffer: &gtk::TextBuffer, format: Format) -> gtk::TextTag {
    buffer
        .tag_table()
        .lookup(&tag_name(format))
        .expect("format tag exists")
}

pub(super) fn style_from_tags(
    buffer: &gtk::TextBuffer,
    at: gtk::TextIter,
    default_size: i32,
) -> TextStyle {
    TextStyle {
        bold: at.has_tag(&tag(buffer, Format::Bold)),
        italic: at.has_tag(&tag(buffer, Format::Italic)),
        size: SIZES
            .into_iter()
            .find(|size| at.has_tag(&tag(buffer, Format::Size(*size))))
            .unwrap_or(default_size),
    }
}

pub(super) fn style_at(
    buffer: &gtk::TextBuffer,
    mut at: gtk::TextIter,
    default_size: i32,
) -> TextStyle {
    at.backward_char();
    style_from_tags(buffer, at, default_size)
}

pub(super) fn set_tag(
    buffer: &gtk::TextBuffer,
    format: Format,
    enabled: bool,
    start: &gtk::TextIter,
    end: &gtk::TextIter,
) {
    let tag = tag(buffer, format);
    if enabled {
        buffer.apply_tag(&tag, start, end);
    } else {
        buffer.remove_tag(&tag, start, end);
    }
}

pub(super) fn clear_sizes(buffer: &gtk::TextBuffer, start: &gtk::TextIter, end: &gtk::TextIter) {
    for size in SIZES {
        buffer.remove_tag(&tag(buffer, Format::Size(size)), start, end);
    }
}

pub(super) fn apply_style(
    buffer: &gtk::TextBuffer,
    style: TextStyle,
    default_size: i32,
    start: &gtk::TextIter,
    end: &gtk::TextIter,
) {
    set_tag(buffer, Format::Bold, style.bold, start, end);
    set_tag(buffer, Format::Italic, style.italic, start, end);
    clear_sizes(buffer, start, end);
    if style.size != default_size {
        set_tag(buffer, Format::Size(style.size), true, start, end);
    }
}
