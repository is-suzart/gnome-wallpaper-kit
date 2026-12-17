#[path = "motion.rs"]
mod motion;

use gtk::{glib, prelude::*};
use motion::TAB_DURATION_MS;
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Rect {
    fn interpolate(self, end: Self, progress: f64) -> Self {
        let step = |a, b| a + (b - a) * progress;
        Self {
            x: step(self.x, end.x),
            y: step(self.y, end.y),
            width: step(self.width, end.width),
            height: step(self.height, end.height),
        }
    }
}

#[derive(Clone)]
pub struct TabIndicator {
    layer: gtk::Fixed,
    pill: gtk::Box,
    position: Rc<Cell<Option<Rect>>>,
    generation: Rc<Cell<u64>>,
}

impl TabIndicator {
    pub fn new(tabs: &gtk::Box) -> (Self, gtk::Overlay) {
        let layer = gtk::Fixed::builder().can_target(false).build();
        let pill = gtk::Box::builder().can_target(false).visible(false).build();
        pill.add_css_class("bocchi-tab-indicator");
        layer.put(&pill, 0.0, 0.0);
        let overlay = gtk::Overlay::builder().child(&layer).build();
        overlay.add_overlay(tabs);
        overlay.set_measure_overlay(tabs, true);
        (
            Self {
                layer,
                pill,
                position: Rc::new(Cell::new(None)),
                generation: Rc::new(Cell::new(0)),
            },
            overlay,
        )
    }

    pub fn follow(&self, tabs: &gtk::Box, active: &gtk::Box) {
        let indicator = self.clone();
        let active = active.clone();
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        let previous = self.position.get();
        let start = Cell::new(None);
        tabs.add_tick_callback(move |_, clock| {
            if indicator.generation.get() != generation {
                return glib::ControlFlow::Break;
            }
            let Some(bounds) = active.compute_bounds(&indicator.layer) else {
                return glib::ControlFlow::Continue;
            };
            if bounds.width() <= 0.0 || bounds.height() <= 0.0 {
                return glib::ControlFlow::Continue;
            }
            let target = Rect {
                x: f64::from(bounds.x()),
                y: f64::from(bounds.y()),
                width: f64::from(bounds.width()),
                height: f64::from(bounds.height()),
            };
            let now = clock.frame_time();
            let initial = start.get().unwrap_or(now);
            start.set(Some(initial));
            let animated = active.settings().is_gtk_enable_animations();
            let fraction = if animated {
                ((now - initial) as f64 / (f64::from(TAB_DURATION_MS) * 1_000.0)).min(1.0)
            } else {
                1.0
            };
            let position = previous.map_or(target, |from| {
                from.interpolate(target, 1.0 - (1.0 - fraction).powi(3))
            });
            indicator
                .layer
                .move_(&indicator.pill, position.x, position.y);
            indicator.pill.set_size_request(
                position.width.round() as i32,
                position.height.round() as i32,
            );
            indicator.pill.set_visible(true);
            indicator.position.set(Some(position));
            if previous.is_none() || fraction >= 1.0 {
                glib::ControlFlow::Break
            } else {
                glib::ControlFlow::Continue
            }
        });
    }
}
