use gtk::{pango, prelude::*};
use std::cell::Cell;
use std::rc::Rc;

use super::text_tags::{
    TextStyle, apply_style, clear_sizes, formats, set_tag, style_at, style_from_tags, tag,
    tag_name, valid,
};

use crate::model::{DEFAULT_SIZE, Format, Note, SIZES, Span};

type TypingStyle = (i32, TextStyle);

pub struct RichText {
    pub buffer: gtk::TextBuffer,
    typing: Rc<Cell<Option<TypingStyle>>>,
    default_size: gtk::TextTag,
}

impl RichText {
    pub fn new() -> Self {
        let buffer = gtk::TextBuffer::new(None);
        buffer.set_enable_undo(true);
        let table = buffer.tag_table();
        // Add the base size first so explicit size spans always take precedence.
        let default_size = gtk::TextTag::builder()
            .size_points(f64::from(DEFAULT_SIZE))
            .build();
        table.add(&default_size);
        table.add(&gtk::TextTag::builder().name("bold").weight(700).build());
        table.add(
            &gtk::TextTag::builder()
                .name("italic")
                .style(pango::Style::Italic)
                .build(),
        );
        for size in SIZES {
            table.add(
                &gtk::TextTag::builder()
                    .name(tag_name(Format::Size(size)))
                    .size_points(size as f64)
                    .build(),
            );
        }

        let typing = Rc::new(Cell::new(None::<TypingStyle>));
        let inserted = Rc::new(Cell::new(None));
        let position = typing.clone();
        let range = inserted.clone();
        let base = default_size.clone();
        buffer.connect_insert_text(move |buffer, at, text| {
            let start = at.offset();
            let end = start + text.chars().count() as i32;
            let style = position
                .get()
                .filter(|(offset, _)| *offset == start)
                .map_or_else(
                    || style_at(buffer, *at, base.size_points() as i32),
                    |(_, style)| style,
                );
            position.set(Some((end, style)));
            range.set(Some((start, end, style)));
        });
        let base = default_size.clone();
        buffer.connect_changed(move |buffer| {
            if let Some((start, end, style)) = inserted.take() {
                let start = buffer.iter_at_offset(start);
                let end = buffer.iter_at_offset(end);
                buffer.apply_tag(&base, &start, &end);
                apply_style(buffer, style, base.size_points() as i32, &start, &end);
            }
        });
        Self {
            buffer,
            typing,
            default_size,
        }
    }

    pub fn load(&self, note: &Note) {
        let buffer = &self.buffer;
        buffer.begin_irreversible_action();
        self.typing.set(None);
        let size = if SIZES.contains(&note.default_size) {
            note.default_size
        } else {
            DEFAULT_SIZE
        };
        self.default_size.set_size_points(f64::from(size));
        buffer.set_text(&note.text);
        buffer.remove_all_tags(&buffer.start_iter(), &buffer.end_iter());
        buffer.apply_tag(&self.default_size, &buffer.start_iter(), &buffer.end_iter());
        let count = buffer.char_count();
        for span in &note.spans {
            let start = span.start.clamp(0, count);
            let end = span.end.clamp(0, count);
            if start < end && valid(span.format) {
                buffer.apply_tag_by_name(
                    &tag_name(span.format),
                    &buffer.iter_at_offset(start),
                    &buffer.iter_at_offset(end),
                );
            }
        }
        buffer.select_range(
            &buffer.iter_at_offset(note.cursor.clamp(0, count)),
            &buffer.iter_at_offset(note.anchor.clamp(0, count)),
        );
        buffer.end_irreversible_action();
        self.typing.set(None);
    }

    pub fn snapshot(&self) -> Note {
        let buffer = &self.buffer;
        let mut spans = Vec::new();
        for format in formats() {
            let tag = tag(buffer, format);
            let mut start = buffer.start_iter();
            while !start.is_end() {
                let mut end = start;
                if !end.forward_to_tag_toggle(Some(&tag)) {
                    end = buffer.end_iter();
                }
                if start.has_tag(&tag) {
                    spans.push(Span {
                        start: start.offset(),
                        end: end.offset(),
                        format,
                    });
                }
                start = end;
            }
        }
        Note {
            text: buffer
                .text(&buffer.start_iter(), &buffer.end_iter(), true)
                .into(),
            spans,
            cursor: buffer.cursor_position(),
            anchor: buffer.iter_at_mark(&buffer.selection_bound()).offset(),
            default_size: self.default_size.size_points() as i32,
            ..Note::default()
        }
    }

    pub fn style(&self) -> TextStyle {
        let default_size = self.default_size.size_points() as i32;
        if let Some((start, _)) = self.buffer.selection_bounds() {
            return style_from_tags(&self.buffer, start, default_size);
        }
        let cursor = self.buffer.cursor_position();
        self.typing
            .get()
            .filter(|(at, _)| *at == cursor)
            .map_or_else(
                || {
                    style_at(
                        &self.buffer,
                        self.buffer.iter_at_offset(cursor),
                        default_size,
                    )
                },
                |(_, style)| style,
            )
    }

    pub fn change(&self, format: Format, enabled: bool) {
        let buffer = &self.buffer;
        if let Some((start, end)) = buffer.selection_bounds() {
            if matches!(format, Format::Size(_)) {
                clear_sizes(buffer, &start, &end);
            }
            set_tag(buffer, format, enabled, &start, &end);
            self.typing.set(None);
            return;
        }
        let mut style = self.style();
        match format {
            Format::Bold => style.bold = enabled,
            Format::Italic => style.italic = enabled,
            Format::Size(size) => style.size = size,
        }
        self.typing.set(Some((buffer.cursor_position(), style)));
    }
}
