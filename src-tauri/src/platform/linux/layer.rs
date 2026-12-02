//! Optional native Wayland panels. All GTK calls execute on the GTK main thread.
//! Keep the library loaded for the process lifetime: GTK retains its callbacks.
use glib::object::ObjectType as _;
use kimochi_capture::Rect;
use std::ffi::{c_char, c_int, c_void};
use std::sync::OnceLock;

struct Api {
    is_layer: unsafe extern "C" fn(*mut c_void) -> c_int,
    init: unsafe extern "C" fn(*mut c_void),
    namespace: unsafe extern "C" fn(*mut c_void, *const c_char),
    layer: unsafe extern "C" fn(*mut c_void, c_int),
    keyboard: unsafe extern "C" fn(*mut c_void, c_int),
    exclusive: unsafe extern "C" fn(*mut c_void, c_int),
    anchor: unsafe extern "C" fn(*mut c_void, c_int, c_int),
    margin: unsafe extern "C" fn(*mut c_void, c_int, c_int),
    monitor: unsafe extern "C" fn(*mut c_void, *mut c_void),
}
static API: OnceLock<Option<Api>> = OnceLock::new();
static REGION_EDITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn region_editing() -> bool {
    REGION_EDITING.load(std::sync::atomic::Ordering::SeqCst)
}

/// Called during Tauri setup, after GTK initialization and before panel creation.
pub fn initialize() {
    API.get_or_init(|| {
        // Prefer native layers when supported; explicit 0 disables them.
        if super::session().backend != super::Backend::Wayland
            || std::env::var("KIMOCHI_WAYLAND_OVERLAY").as_deref() == Ok("0")
        {
            return None;
        }
        unsafe {
            let library = libc::dlopen(c"libgtk-layer-shell.so.0".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if library.is_null() {
                eprintln!(
                    "Wayland layer-shell unavailable: {}",
                    std::ffi::CStr::from_ptr(libc::dlerror()).to_string_lossy()
                );
                return None;
            }
            macro_rules! symbol {
                ($name:literal, $ty:ty) => {{
                    let pointer = libc::dlsym(library, concat!($name, "\0").as_ptr().cast());
                    if pointer.is_null() {
                        eprintln!("Wayland layer-shell unavailable: missing {}", $name);
                        return None;
                    }
                    std::mem::transmute::<*mut c_void, $ty>(pointer)
                }};
            }
            let supported = symbol!("gtk_layer_is_supported", unsafe extern "C" fn() -> c_int);
            if supported() == 0 {
                eprintln!("Wayland layer-shell unavailable: compositor does not support the protocol");
                return None;
            }
            let api = Api {
                is_layer: symbol!("gtk_layer_is_layer_window", unsafe extern "C" fn(*mut c_void) -> c_int),
                init: symbol!("gtk_layer_init_for_window", unsafe extern "C" fn(*mut c_void)),
                namespace: symbol!("gtk_layer_set_namespace", unsafe extern "C" fn(*mut c_void, *const c_char)),
                layer: symbol!("gtk_layer_set_layer", unsafe extern "C" fn(*mut c_void, c_int)),
                keyboard: symbol!("gtk_layer_set_keyboard_mode", unsafe extern "C" fn(*mut c_void, c_int)),
                exclusive: symbol!("gtk_layer_set_exclusive_zone", unsafe extern "C" fn(*mut c_void, c_int)),
                anchor: symbol!("gtk_layer_set_anchor", unsafe extern "C" fn(*mut c_void, c_int, c_int)),
                margin: symbol!("gtk_layer_set_margin", unsafe extern "C" fn(*mut c_void, c_int, c_int)),
                monitor: symbol!("gtk_layer_set_monitor", unsafe extern "C" fn(*mut c_void, *mut c_void)),
            };
            eprintln!("Wayland layer-shell enabled: keyboard=NONE; native input regions");
            Some(api)
        }
    });
}

pub fn available() -> bool {
    API.get().is_some_and(Option::is_some)
}

unsafe extern "C" {
    fn gtk_widget_realize(widget: *mut c_void);
    fn gtk_widget_add_events(widget: *mut c_void, events: c_int);
    fn gtk_widget_get_realized(widget: *mut c_void) -> c_int;
    fn gtk_widget_get_window(widget: *mut c_void) -> *mut c_void;
    fn gtk_widget_queue_draw(widget: *mut c_void);
    fn gtk_widget_input_shape_combine_region(widget: *mut c_void, region: *mut c_void);
    fn gdk_window_input_shape_combine_region(window: *mut c_void, region: *mut c_void, x: c_int, y: c_int);
    fn cairo_region_create() -> *mut c_void;
    fn cairo_region_union_rectangle(region: *mut c_void, rectangle: *const CairoRect) -> c_int;
    fn cairo_region_destroy(region: *mut c_void);
    fn gdk_display_get_default() -> *mut c_void;
    fn gdk_display_get_n_monitors(display: *mut c_void) -> c_int;
    fn gdk_display_get_monitor(display: *mut c_void, index: c_int) -> *mut c_void;
    fn gdk_monitor_get_geometry(monitor: *mut c_void, geometry: *mut CairoRect);
}

/// Kimochi's layer surfaces, which share one output: the overlay (anchored to its edges) and the
/// panels placed by margins in its coordinates (the dictionary pop-up, the hook card…).
static LAYERS: std::sync::Mutex<Vec<tauri::WebviewWindow>> = std::sync::Mutex::new(Vec::new());
/// The output (logical geometry) they were last moved to; `None` = the compositor's choice.
static OUTPUT: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);

/// The output (logical geometry) the layer surfaces were last moved to.
pub fn current_output() -> Option<Rect> {
    OUTPUT.lock().ok().and_then(|o| *o).map(|(x, y, width, height)| Rect {
        x: f64::from(x),
        y: f64::from(y),
        width: f64::from(width),
        height: f64::from(height),
    })
}

/// The output the layer surfaces are on, at the origin (the space their margins are in): the one
/// they were moved to, else the only one there is. `None` without layer-shell, or with several
/// outputs and the compositor's choice unknown.
pub fn panel_area() -> Option<Rect> {
    let output = current_output().or_else(|| {
        let outputs = outputs();
        (outputs.len() == 1).then(|| outputs[0])
    })?;
    Some(Rect { x: 0., y: 0., width: output.width, height: output.height })
}

/// Put every layer surface on the output with this logical geometry (the one the source is on),
/// unless they are there already. The overlay's surface then has that output's size, and its
/// origin is that output's. Returns whether a move was requested.
pub fn follow_output(geometry: Rect) -> bool {
    let key = (
        geometry.x.round() as i32,
        geometry.y.round() as i32,
        geometry.width.round() as i32,
        geometry.height.round() as i32,
    );
    if API.get().and_then(Option::as_ref).is_none() || OUTPUT.lock().is_ok_and(|o| *o == Some(key)) {
        return false;
    }
    let windows = LAYERS.lock().map(|w| w.clone()).unwrap_or_default();
    let Some(first) = windows.first().cloned() else { return false };
    if let Ok(mut output) = OUTPUT.lock() {
        *output = Some(key);
    }
    let _ = first.run_on_main_thread(move || {
        let Some(api) = API.get().and_then(Option::as_ref) else { return };
        unsafe {
            let display = gdk_display_get_default();
            if display.is_null() {
                return;
            }
            let monitor =
                (0..gdk_display_get_n_monitors(display)).map(|i| gdk_display_get_monitor(display, i)).find(|&m| {
                    let mut r = CairoRect { x: 0, y: 0, width: 0, height: 0 };
                    gdk_monitor_get_geometry(m, &mut r);
                    (r.x, r.y, r.width, r.height) == key
                });
            let Some(monitor) = monitor else {
                // Not moved after all: the next attempt (and `current_output`) must know.
                eprintln!("Wayland layer-shell: no GDK monitor at {key:?}");
                if let Ok(mut output) = OUTPUT.lock() {
                    *output = None;
                }
                return;
            };
            for window in &windows {
                if let Ok(gtk) = window.gtk_window() {
                    (api.monitor)(gtk.as_ptr().cast(), monitor);
                }
            }
            eprintln!("Wayland layer-shell: surfaces moved to the output at {key:?}");
        }
    });
    true
}
/// Every output's logical geometry, in GDK's layout: the compositor's global logical space (GTK
/// reads it from xdg-output), which is where a portal monitor stream's position is, and the space
/// [`follow_output`] matches in. Empty without layer-shell. Asked on GTK's main thread and kept
/// for half a second: a capture asks on every scan.
pub fn outputs() -> Vec<Rect> {
    use std::time::{Duration, Instant};
    static CACHE: std::sync::Mutex<Option<(Instant, Vec<Rect>)>> = std::sync::Mutex::new(None);
    if !available() {
        return Vec::new();
    }
    if let Some((at, list)) = CACHE.lock().ok().and_then(|c| c.clone()) {
        if at.elapsed() < Duration::from_millis(500) {
            return list;
        }
    }
    let read = || unsafe {
        let display = gdk_display_get_default();
        if display.is_null() {
            return Vec::new();
        }
        (0..gdk_display_get_n_monitors(display))
            .map(|i| {
                let mut r = CairoRect { x: 0, y: 0, width: 0, height: 0 };
                gdk_monitor_get_geometry(gdk_display_get_monitor(display, i), &mut r);
                Rect { x: f64::from(r.x), y: f64::from(r.y), width: f64::from(r.width), height: f64::from(r.height) }
            })
            .filter(|r| r.width > 0. && r.height > 0.)
            .collect::<Vec<_>>()
    };
    // The last list read, however old, when GTK's main thread is too busy to answer in time: the
    // layout seldom changes, and an empty one would drop a capture's place on the desktop.
    let last = || CACHE.lock().ok().and_then(|c| c.as_ref().map(|(_, list)| list.clone())).unwrap_or_default();
    let list = if glib::MainContext::default().is_owner() {
        read()
    } else {
        let Some(first) = LAYERS.lock().ok().and_then(|w| w.first().cloned()) else { return Vec::new() };
        let (tx, rx) = std::sync::mpsc::channel();
        if first
            .run_on_main_thread(move || {
                let _ = tx.send(read());
            })
            .is_err()
        {
            return last();
        }
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(list) => list,
            Err(_) => {
                eprintln!("Wayland layer-shell: the output list took over a second; using the last one");
                return last();
            }
        }
    };
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some((Instant::now(), list.clone()));
    }
    list
}

#[repr(C)]
struct CairoRect {
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
}

pub fn make_panel(window: &tauri::WebviewWindow) -> Result<bool, String> {
    let Some(api) = API.get().and_then(Option::as_ref) else {
        return Ok(false);
    };
    let gtk = window.gtk_window().map_err(|e| e.to_string())?;
    if window.label() == "overlay" {
        use glib::prelude::*;
        use tauri::Emitter;
        // WebKitGTK does not reliably forward wl_pointer.leave from a shaped
        // layer surface to DOM mouseleave. Deliver the native surface edge too.
        unsafe { gtk_widget_add_events(gtk.as_ptr().cast(), (1 << 13) | (1 << 12)) };
        let leaving = window.clone();
        gtk.connect_local("leave-notify-event", false, move |_| {
            let _ = leaving.emit("wayland-layer-pointer", false);
            Some(false.to_value())
        });
        let entering = window.clone();
        gtk.connect_local("enter-notify-event", false, move |_| {
            let _ = entering.emit("wayland-layer-pointer", true);
            Some(false.to_value())
        });
    }
    if let Ok(mut layers) = LAYERS.lock() {
        layers.retain(|w| w.label() != window.label());
        layers.push(window.clone());
    }
    let pointer = gtk.as_ptr().cast();
    // Hidden Tauri windows must remain unrealized until their surface role is set.
    unsafe {
        if gtk_widget_get_realized(pointer) != 0 {
            return Err(format!("Wayland layer-shell: {} was realized before role assignment", window.label()));
        }
        (api.init)(pointer);
        (api.namespace)(pointer, c"kimochi".as_ptr());
        (api.layer)(pointer, 3); // OVERLAY
        (api.keyboard)(pointer, 0); // NONE: never take the game's keyboard.
        (api.exclusive)(pointer, -1);
        for edge in 0..4 {
            (api.anchor)(pointer, edge, i32::from(window.label() == "overlay" || edge == 0 || edge == 2));
        }
        // Create the native surface without mapping it, and make it click-through
        // before the first show. An empty reader must never block the desktop.
        gtk_widget_realize(pointer);
        let region = cairo_region_create();
        gdk_window_input_shape_combine_region(gtk_widget_get_window(pointer), region, 0, 0);
        cairo_region_destroy(region);
    }
    Ok(true)
}

pub fn input_regions(window: &tauri::WebviewWindow, regions: Option<&[Rect]>) -> Result<bool, String> {
    if !(available() || matches!(window.label(), "overlay" | "popup-host") && super::gnome::eligible_popup_session()) {
        return Ok(false);
    }
    let window = window.clone();
    let rectangles = regions.map(<[Rect]>::to_vec);
    let handle = window.clone();
    handle
        .run_on_main_thread(move || {
            let Ok(gtk) = window.gtk_window() else { return };
            unsafe {
                let native = gtk_widget_get_window(gtk.as_ptr().cast());
                if native.is_null() {
                    return;
                }
                let region = rectangles.as_ref().map(|rectangles| {
                    let region = cairo_region_create();
                    for r in rectangles {
                        let left = r.x.floor();
                        let top = r.y.floor();
                        let rectangle = CairoRect {
                            x: left as c_int,
                            y: top as c_int,
                            width: ((r.x + r.width).ceil() - left).max(0.) as c_int,
                            height: ((r.y + r.height).ceil() - top).max(0.) as c_int,
                        };
                        cairo_region_union_rectangle(region, &rectangle);
                    }
                    region
                });
                // Through the widget, not the GdkWindow: GTK treats an undecorated Wayland toplevel
                // as client-side decorated (GNOME's overlay) and rewrites the window's input shape
                // from its decoration (the whole window and a resize border) whenever it is
                // allocated, which is every few frames. A shape set on the GdkWindow lasts until
                // then, and the overlay took every click on the desktop. The widget's own shape is
                // intersected with the decoration's instead, so it survives. A layer surface has no
                // decoration: there, this is the same call.
                gtk_widget_input_shape_combine_region(gtk.as_ptr().cast(), region.unwrap_or(std::ptr::null_mut()));
                if available()
                    || matches!(window.label(), "overlay" | "popup-host") && super::gnome::eligible_popup_session()
                {
                    // GTK on Wayland commits a new input region with its next paint only.
                    // Without damage the old shape stays: on a layer overlay whose Shift gate
                    // just closed (nothing repaints), clicks on the words land on it and go
                    // nowhere (seen on Hyprland). Queue once per shape change.
                    gtk_widget_queue_draw(gtk.as_ptr().cast());
                }
                if let Some(region) = region {
                    cairo_region_destroy(region);
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(true)
}

/// Place a layer panel (not the overlay) at `r`, in its output's coordinates. Returns whether the
/// margins set its size too, in which case the caller must leave the size alone.
///
/// With the output's size known, the panel is anchored to all four edges and its four margins
/// leave exactly `r`, so the compositor sizes it, as it sizes the overlay. A WebKitGTK panel that
/// sized itself (anchored top and left, its size the window's) mapped on Hyprland and KWin but
/// never drew a frame: GTK's frame clock never ran, and the dictionary pop-up looked a word up,
/// played its audio and stayed invisible. Without the output's size (several outputs and the
/// compositor's choice unknown) it is anchored top and left, its size left to the caller.
pub fn place(window: &tauri::WebviewWindow, r: Rect) -> Result<bool, String> {
    if window.label() == "overlay" {
        return Ok(false);
    }
    let output = panel_area();
    let window = window.clone();
    let handle = window.clone();
    handle
        .run_on_main_thread(move || {
            let Some(api) = API.get().and_then(Option::as_ref) else {
                return;
            };
            let Ok(gtk) = window.gtk_window() else { return };
            let pointer = gtk.as_ptr().cast();
            if unsafe { (api.is_layer)(pointer) } == 0 {
                return;
            }
            let margins = panel_margins(r, output);
            unsafe {
                for (edge, margin) in margins.iter().enumerate() {
                    (api.anchor)(pointer, edge as c_int, i32::from(margin.is_some() || edge == 0 || edge == 2));
                    (api.margin)(pointer, edge as c_int, margin.unwrap_or(0));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(output.is_some())
}

/// A panel's layer-shell margins for the rectangle `r` (left, right, top, bottom, as
/// `GtkLayerShellEdge` numbers them): all four within an output of known size, so they stretch the
/// panel to exactly `r`; left and top alone otherwise. A margin is never negative: a panel that
/// would reach past an edge stops at it.
fn panel_margins(r: Rect, output: Option<Rect>) -> [Option<c_int>; 4] {
    let (left, top) = (r.x.round(), r.y.round());
    let Some(output) = output else {
        return [Some(left as c_int), None, Some(top as c_int), None];
    };
    let right = (output.width - left - r.width.round()).max(0.);
    let bottom = (output.height - top - r.height.round()).max(0.);
    [Some(left.max(0.) as c_int), Some(right as c_int), Some(top.max(0.) as c_int), Some(bottom as c_int)]
}

/// The explicitly opened crop editor may receive keys after a user click.
/// ON_DEMAND never monopolizes the desktop keyboard; closing restores NONE.
pub fn region_keyboard(window: &tauri::WebviewWindow, on: bool) -> Result<(), String> {
    REGION_EDITING.store(on, std::sync::atomic::Ordering::SeqCst);
    let window = window.clone();
    let handle = window.clone();
    handle
        .run_on_main_thread(move || {
            let Some(api) = API.get().and_then(Option::as_ref) else { return };
            let Ok(gtk) = window.gtk_window() else { return };
            unsafe {
                (api.keyboard)(gtk.as_ptr().cast(), if on { 2 } else { 0 });
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OUTPUT: Rect = Rect { x: 0., y: 0., width: 2048., height: 1152. };

    #[test]
    fn four_margins_leave_exactly_the_panel() {
        let r = Rect { x: 300., y: 200., width: 512., height: 392. };
        assert_eq!(
            panel_margins(r, Some(OUTPUT)),
            [Some(300), Some(2048 - 300 - 512), Some(200), Some(1152 - 200 - 392)]
        );
    }

    #[test]
    fn a_panel_past_an_edge_stops_at_it() {
        let r = Rect { x: 1544., y: 768., width: 512., height: 392. };
        assert_eq!(panel_margins(r, Some(OUTPUT)), [Some(1544), Some(0), Some(768), Some(0)]);
    }

    #[test]
    fn without_the_output_only_left_and_top() {
        let r = Rect { x: 10.4, y: 20.6, width: 512., height: 392. };
        assert_eq!(panel_margins(r, None), [Some(10), None, Some(21), None]);
    }
}
