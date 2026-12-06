//! The resize band along the edges of Kimochi's undecorated windows (its own title bar draws the
//! chrome). Tauri (tauri-runtime-wry's `undecorated_resizing`) starts the compositor's resize when
//! the left button goes down within a few pixels of an edge, but then lets the press through to
//! the page, and draws no resize cursor. On KDE Plasma (Wayland) that showed as three bugs (#374):
//!
//! - no resize cursor anywhere along the edges: WebKit owns the cursor over its view;
//! - the top edge moved the window instead: the title bar's `mousedown` asks for a window drag
//!   (`panel_drag`), which replaces the resize the press had just started;
//! - a scrollbar under the right edge stayed grabbed: WebKit saw the press but never its release,
//!   which went to the compositor's resize, so the thumb followed the pointer afterwards.
//!
//! Here, after Tauri's handler, the same band (same test, same width) keeps presses and motion
//! from the page and shows the edge's resize cursor. Tauri still starts the resize itself.
//!
//! Except over a scrollbar (WebKit's hit test says so): there the band narrows to its outermost
//! `SCROLLBAR_INSET` pixels, so a scrollbar along the edge can still be grabbed. A press on the rest
//! of it goes straight to WebKit, ahead of (and instead of) Tauri's handler.
//!
//! Left alone: layer-shell surfaces (the overlay and the pop-ups), which the compositor never
//! resizes, so a press at their edges still reaches the page; and Gaming Mode, whose windows fill
//! the screen.
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use gtk::gdk;
use gtk::glib::Propagation;
use gtk::prelude::*;
use webkit2gtk::{HitTestResultExt, WebViewExt};

/// Tauri's `BORDERLESS_RESIZE_INSET`, multiplied by the window's scale as Tauri does.
const INSET: i32 = 5;
/// The band left over a scrollbar (also multiplied by the scale): the scrollbars' visible thumb
/// (`frontend/kit/base.css`) sits inside it, clear of the window's outermost pixels.
const SCROLLBAR_INSET: i32 = 2;

/// The edge under a pointer at `root` (root coordinates, as GDK reports them), and its cursor's
/// name, when Tauri would start a resize from there and the compositor would honour it: the
/// webview fills an undecorated, resizable window that is neither maximized, full screen nor a
/// layer-shell surface.
fn edge_at(view: &webkit2gtk::WebView, root: (f64, f64), inset: i32) -> Option<(gdk::WindowEdge, &'static str)> {
    // Tauri's own lookup: the webview sits in a GtkBox in tao's GtkWindow.
    let window = view.parent()?.parent()?.downcast::<gtk::Window>().ok()?;
    if window.is_decorated()
        || !window.is_resizable()
        || window.is_maximized()
        || super::layer::is_layer_window(&window)
    {
        return None;
    }
    let surface = window.window()?;
    if surface.state().contains(gdk::WindowState::FULLSCREEN) {
        return None;
    }
    let (left, top) = surface.position();
    let (x, y) = (root.0 - f64::from(left), root.1 - f64::from(top));
    let border = f64::from(surface.scale_factor() * inset);
    let (width, height) = (f64::from(surface.width()), f64::from(surface.height()));
    edge(x, y, width, height, border)
}

/// Tauri's hit test: which band of a `width` × `height` window the point is in, if any. A window
/// too small for its bands (both sides at once) has none, as in Tauri.
fn edge(x: f64, y: f64, width: f64, height: f64, border: f64) -> Option<(gdk::WindowEdge, &'static str)> {
    use gdk::WindowEdge::*;
    let (west, east) = (x < border, x >= width - border);
    let (north, south) = (y < border, y >= height - border);
    Some(match (north, south, west, east) {
        (true, false, true, false) => (NorthWest, "nw-resize"),
        (true, false, false, true) => (NorthEast, "ne-resize"),
        (false, true, true, false) => (SouthWest, "sw-resize"),
        (false, true, false, true) => (SouthEast, "se-resize"),
        (true, false, false, false) => (North, "n-resize"),
        (false, true, false, false) => (South, "s-resize"),
        (false, false, true, false) => (West, "w-resize"),
        (false, false, false, true) => (East, "e-resize"),
        _ => return None,
    })
}

/// What a pointer at `root` is over: the band Tauri resizes from (with the edge's cursor), or the
/// page. Over a scrollbar the page keeps all but the outermost `SCROLLBAR_INSET` pixels.
fn resize_at(view: &webkit2gtk::WebView, root: (f64, f64), over_scrollbar: bool) -> Option<&'static str> {
    let (_, cursor) = edge_at(view, root, INSET)?;
    if over_scrollbar && edge_at(view, root, SCROLLBAR_INSET).is_none() {
        return None;
    }
    Some(cursor)
}

/// For every webview, from `on_webview_ready` (after Tauri attached its own press handler, so that
/// one still runs first and starts the resize).
pub fn install<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    if super::gamescope::active() {
        return;
    }
    let result = webview.with_webview(|platform| {
        let view = platform.inner();
        // Whether WebKit last found a scrollbar under the pointer. It only hit-tests motion it is
        // given, so it can be stale in the band; leaving the window clears it.
        let over_scrollbar = Rc::new(Cell::new(false));
        view.connect_mouse_target_changed({
            let over_scrollbar = over_scrollbar.clone();
            move |_, hit, _| over_scrollbar.set(hit.context_is_scrollbar())
        });
        // The cursor WebKit had set before the band's replaced it, put back when the pointer
        // leaves the band, so the page's cursor (text, pointer, ...) is the one shown again.
        let page_cursor: Rc<RefCell<Option<Option<gdk::Cursor>>>> = Rc::default();
        let restore = {
            let page_cursor = page_cursor.clone();
            move |view: &webkit2gtk::WebView| {
                if let (Some(previous), Some(surface)) = (page_cursor.borrow_mut().take(), view.window()) {
                    surface.set_cursor(previous.as_ref());
                }
            }
        };
        let leave = restore.clone();
        view.connect_motion_notify_event({
            let over_scrollbar = over_scrollbar.clone();
            move |view, event| {
                // A drag the page started (a scrollbar thumb, a selection) keeps all its motion.
                let dragging = event.state().contains(gdk::ModifierType::BUTTON1_MASK);
                let band = (!dragging).then(|| resize_at(view, event.root(), over_scrollbar.get())).flatten();
                let (Some(name), Some(surface)) = (band, view.window()) else {
                    restore(view);
                    return Propagation::Proceed;
                };
                page_cursor.borrow_mut().get_or_insert_with(|| surface.cursor());
                surface.set_cursor(gdk::Cursor::from_name(&surface.display(), name).as_ref());
                // The page never sees the pointer in the band, so it cannot set its own cursor there.
                Propagation::Stop
            }
        });
        view.connect_leave_notify_event({
            let over_scrollbar = over_scrollbar.clone();
            move |view, _| {
                over_scrollbar.set(false);
                leave(view);
                Propagation::Proceed
            }
        });
        // A press on a scrollbar inside Tauri's band: GTK emits `event` before `button-press-event`,
        // so hand the press to WebKit's own handler here and skip the signal, and with it Tauri's
        // resize.
        view.connect_event({
            let over_scrollbar = over_scrollbar.clone();
            move |view, event| {
                let press = matches!(
                    event.event_type(),
                    gdk::EventType::ButtonPress | gdk::EventType::DoubleButtonPress | gdk::EventType::TripleButtonPress
                );
                if !press || event.button() != Some(1) || !over_scrollbar.get() {
                    return Propagation::Proceed;
                }
                let Some(root) = event.root_coords() else {
                    return Propagation::Proceed;
                };
                if edge_at(view, root, INSET).is_none() || resize_at(view, root, true).is_some() {
                    return Propagation::Proceed;
                }
                webkit_press(view, event)
            }
        });
        // Tauri's handler, connected earlier, has started the resize. Keep the press (and the
        // double click that may follow) from the page: the title bar would start a move instead,
        // and a scrollbar would wait for a release that never comes.
        view.connect_button_press_event(|view, event| {
            if event.button() == 1 && edge_at(view, event.root(), INSET).is_some() {
                Propagation::Stop
            } else {
                Propagation::Proceed
            }
        });
    });
    if let Err(error) = result {
        eprintln!("[kimochi] {}: window edge resizing: {error}", webview.label());
    }
}

/// WebKit's own `button-press-event` handler (its class's), called directly for `event`.
fn webkit_press(view: &webkit2gtk::WebView, event: &gdk::Event) -> Propagation {
    use gtk::glib::translate::{IntoGlib, ToGlibPtr};
    // SAFETY: on the GTK main thread, in a signal handler for this live view; the class is
    // WebKitWebView's (registered, since `view` is one), whose struct starts with GtkWidgetClass,
    // and `event` is a button press, so a GdkEventButton.
    unsafe {
        let class = gtk::glib::gobject_ffi::g_type_class_peek(webkit2gtk::WebView::static_type().into_glib())
            as *const gtk::ffi::GtkWidgetClass;
        let Some(press) = class.as_ref().and_then(|class| class.button_press_event) else {
            return Propagation::Proceed;
        };
        let widget: *mut gtk::ffi::GtkWidget = view.upcast_ref::<gtk::Widget>().to_glib_none().0;
        let event: *const gdk::ffi::GdkEvent = event.to_glib_none().0;
        press(widget, event as *mut gdk::ffi::GdkEventButton);
    }
    Propagation::Stop
}

#[cfg(test)]
mod tests {
    use super::edge;
    use gtk::gdk::WindowEdge;

    fn at(x: f64, y: f64) -> Option<WindowEdge> {
        edge(x, y, 800.0, 600.0, 5.0).map(|(edge, _)| edge)
    }

    #[test]
    fn bands_match_tauris_hit_test() {
        assert_eq!(at(400.0, 0.0), Some(WindowEdge::North));
        assert_eq!(at(400.0, 4.9), Some(WindowEdge::North));
        assert_eq!(at(400.0, 5.0), None);
        assert_eq!(at(799.0, 300.0), Some(WindowEdge::East));
        assert_eq!(at(795.0, 300.0), Some(WindowEdge::East));
        assert_eq!(at(794.9, 300.0), None);
        assert_eq!(at(0.0, 300.0), Some(WindowEdge::West));
        assert_eq!(at(400.0, 599.0), Some(WindowEdge::South));
        assert_eq!(at(1.0, 1.0), Some(WindowEdge::NorthWest));
        assert_eq!(at(799.0, 1.0), Some(WindowEdge::NorthEast));
        assert_eq!(at(1.0, 599.0), Some(WindowEdge::SouthWest));
        assert_eq!(at(799.0, 599.0), Some(WindowEdge::SouthEast));
        assert_eq!(at(400.0, 300.0), None);
    }

    #[test]
    fn a_window_narrower_than_both_bands_has_none() {
        assert_eq!(edge(4.0, 300.0, 8.0, 600.0, 5.0), None);
    }
}
