use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const SIZES: [i32; 7] = [10, 12, 14, 16, 20, 24, 32];
pub const DEFAULT_SIZE: i32 = 12;

fn legacy_size() -> i32 {
    14
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Bold,
    Italic,
    Size(i32),
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Span {
    // GTK's offsets count Unicode characters, not bytes.
    pub start: i32,
    pub end: i32,
    pub format: Format,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Note {
    pub text: String,
    pub spans: Vec<Span>,
    pub cursor: i32,
    pub anchor: i32,
    #[serde(default = "legacy_size")]
    pub default_size: i32,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub destination: Option<PathBuf>,
}

impl Default for Note {
    fn default() -> Self {
        Self {
            text: String::new(),
            spans: Vec::new(),
            cursor: 0,
            anchor: 0,
            default_size: DEFAULT_SIZE,
            name: None,
            destination: None,
        }
    }
}

impl Note {
    pub fn title(&self) -> String {
        self.name.clone().unwrap_or_else(|| self.automatic_title())
    }

    pub fn automatic_title(&self) -> String {
        let line = self
            .text
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty());
        line.map_or_else(
            || "Sem título".into(),
            |text| text.chars().take(64).collect(),
        )
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Session {
    pub tabs: Vec<Note>,
    pub active: usize,
    pub closed: Vec<Note>,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            tabs: vec![Note::default()],
            active: 0,
            closed: Vec::new(),
        }
    }
}

impl Session {
    pub fn normalize(&mut self) {
        if self.tabs.is_empty() {
            self.tabs.push(Note::default());
        }
        self.active = self.active.min(self.tabs.len() - 1);
    }

    pub fn new_tab(&mut self) {
        self.tabs.push(Note::default());
        self.active = self.tabs.len() - 1;
    }

    pub fn close_tab(&mut self) {
        let note = self.tabs.remove(self.active);
        if !note.text.is_empty() || note.name.is_some() || note.destination.is_some() {
            self.closed.push(note);
        }
        self.normalize();
    }

    pub fn reopen_tab(&mut self) {
        if let Some(note) = self.closed.pop() {
            self.tabs.push(note);
            self.active = self.tabs.len() - 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_notes_keep_their_base_size_and_new_notes_store_twelve_points() {
        let old: Note = serde_json::from_str(
            r#"{"text":"abc","spans":[{"start":0,"end":1,"format":{"size":20}}],
                "cursor":3,"anchor":3}"#,
        )
        .unwrap();
        assert_eq!(old.default_size, 14);
        assert_eq!(old.spans[0].format, Format::Size(20));

        let mut session = Session::default();
        session.tabs[0] = old;
        session.new_tab();
        let saved = serde_json::to_string(&session).unwrap();
        let reopened: Session = serde_json::from_str(&saved).unwrap();
        assert_eq!(reopened.tabs[0].default_size, 14);
        assert_eq!(reopened.tabs[1].default_size, 12);
    }
}
