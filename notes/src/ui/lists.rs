use gtk::{gdk, glib, prelude::*};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Marker {
    Bullet,
    Unchecked,
    Checked,
}

impl Marker {
    fn at(mut start: gtk::TextIter) -> Option<Self> {
        let glyph = start.char();
        if !start.forward_char() || start.char() != ' ' {
            return None;
        }
        match glyph {
            '•' => Some(Self::Bullet),
            '☐' => Some(Self::Unchecked),
            '☑' => Some(Self::Checked),
            _ => None,
        }
    }

    fn prefix(self) -> &'static str {
        match self {
            Self::Bullet => "• ",
            Self::Unchecked => "☐ ",
            Self::Checked => "☑ ",
        }
    }

    fn same_list(self, other: Self) -> bool {
        (self == Self::Bullet) == (other == Self::Bullet)
    }
}

pub(super) fn toggle_list(buffer: &gtk::TextBuffer, checklist: bool) {
    let marker = if checklist {
        Marker::Unchecked
    } else {
        Marker::Bullet
    };
    let cursor = buffer.iter_at_offset(buffer.cursor_position());
    let lines = match buffer.selection_bounds() {
        Some((start, end)) => start.line()..=end.line() - i32::from(end.starts_line()),
        None => cursor.line()..=cursor.line(),
    };
    let remove = lines.clone().all(|line| {
        buffer
            .iter_at_line(line)
            .and_then(Marker::at)
            .is_some_and(|old| old.same_list(marker))
    });
    buffer.begin_user_action();
    for line in lines.rev() {
        let Some(mut start) = buffer.iter_at_line(line) else {
            continue;
        };
        let previous = Marker::at(start);
        if remove || !previous.is_some_and(|old| old.same_list(marker)) {
            if previous.is_some() {
                let mut end = start;
                end.forward_chars(2);
                buffer.delete(&mut start, &mut end);
            }
            if !remove {
                buffer.insert(&mut start, marker.prefix());
            }
        }
    }
    buffer.end_user_action();
}

fn toggle_checkbox(buffer: &gtk::TextBuffer, mut start: gtk::TextIter) -> bool {
    let next = match Marker::at(start) {
        Some(Marker::Unchecked) => "☑",
        Some(Marker::Checked) => "☐",
        _ => return false,
    };
    let mut end = start;
    end.forward_char();
    // Inserting first keeps GTK's selection marks on their original side of the marker.
    buffer.begin_user_action();
    buffer.insert(&mut end, next);
    start = buffer.iter_at_offset(end.offset() - 2);
    let mut old_end = start;
    old_end.forward_char();
    buffer.delete(&mut start, &mut old_end);
    buffer.end_user_action();
    true
}

pub(super) fn toggle_current_checkbox(buffer: &gtk::TextBuffer) -> bool {
    let mut start = buffer.iter_at_offset(buffer.cursor_position());
    start.set_line_offset(0);
    toggle_checkbox(buffer, start)
}

fn continue_list(buffer: &gtk::TextBuffer) -> bool {
    if buffer.has_selection() {
        return false;
    }
    let mut at = buffer.iter_at_offset(buffer.cursor_position());
    let mut start = at;
    start.set_line_offset(0);
    let Some(marker) = Marker::at(start).filter(|_| at.line_offset() >= 2) else {
        return false;
    };
    let mut body = start;
    body.forward_chars(2);
    let mut end = body;
    if !end.ends_line() {
        end.forward_to_line_end();
    }
    buffer.begin_user_action();
    if buffer.text(&body, &end, true).trim().is_empty() {
        buffer.delete(&mut start, &mut end);
    } else {
        let next = if marker == Marker::Bullet {
            "\n• "
        } else {
            "\n☐ "
        };
        buffer.insert(&mut at, next);
        buffer.place_cursor(&at);
    }
    buffer.end_user_action();
    true
}

pub(super) fn bind(view: &gtk::TextView) {
    let keys = gtk::EventControllerKey::new();
    keys.set_propagation_phase(gtk::PropagationPhase::Capture);
    keys.connect_key_pressed(|controller, key, _, modifiers| {
        let Some(view) = controller.widget().and_downcast::<gtk::TextView>() else {
            return glib::Propagation::Proceed;
        };
        let modifiers = modifiers & gtk::accelerator_get_default_mod_mask();
        (view.is_editable()
            && modifiers.is_empty()
            && matches!(key, gdk::Key::Return | gdk::Key::KP_Enter)
            && continue_list(&view.buffer()))
        .into()
    });
    view.add_controller(keys);

    let click = gtk::GestureClick::new();
    click.set_button(1);
    click.set_propagation_phase(gtk::PropagationPhase::Capture);
    click.connect_pressed(|gesture, count, x, y| {
        let Some(view) = gesture.widget().and_downcast::<gtk::TextView>() else {
            return;
        };
        if !view.is_editable() || count != 1 {
            return;
        }
        let (x, y) = view.window_to_buffer_coords(gtk::TextWindowType::Widget, x as i32, y as i32);
        if let Some(at) = view
            .iter_at_location(x, y)
            .filter(gtk::TextIter::starts_line)
        {
            let cell = view.iter_location(&at);
            if cell.contains_point(x, y) && toggle_checkbox(&view.buffer(), at) {
                gesture.set_state(gtk::EventSequenceState::Claimed);
            }
        }
    });
    view.add_controller(click);
}
