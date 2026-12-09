//! Bringing one particular window to the front, wherever it is — behind other windows, or a
//! full-screen app in a Space of its own — and the Accessibility permission that helps.
//!
//! `NSRunningApplication.activate` brings an *application* forward, and macOS then picks which
//! of its Spaces to show: an emulator with its library on the desktop and its game in full
//! screen could land on the library. Two ways name the window instead:
//!
//!  - **SkyLight**, no permission: `_SLPSSetFrontProcessWithOptions` with the window's id makes
//!    the process frontmost with that window in front, and the window server switches to the
//!    window's Space. A synthetic "make key window" event record makes it the key window too.
//!    Private, resolved at run time like `spaces.rs`; the switcher AltTab focuses windows the
//!    same way. A macOS without them falls back to activating the application.
//!  - **Accessibility**, once the reader allows Kimochi in Privacy & Security: `AXRaise` and
//!    `AXMain` on the window's accessibility element, the documented way to order one window
//!    of another application. Only windows on the Space that is showing have an element, so it
//!    complements the first rather than replacing it. It also answers `AXFullScreen`.
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_foundation::{ns_string, NSArray, NSData, NSDictionary, NSNumber, NSString};
use std::ffi::{c_char, c_void};
use std::sync::OnceLock;

type CFTypeRef = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: CFTypeRef) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFTypeRef) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    fn AXValueGetType(value: CFTypeRef) -> u32;
    fn AXValueGetTypeID() -> usize;
    fn AXUIElementGetTypeID() -> usize;
}

/// `kAXValueCGPointType` and `kAXValueCGSizeType`.
const AX_POINT: u32 = 1;
const AX_SIZE: u32 = 2;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(value: CFTypeRef);
    fn CFGetTypeID(value: CFTypeRef) -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFNumberGetTypeID() -> usize;
    static kCFBooleanTrue: CFTypeRef;
}

/// What an accessibility value has to be before it is read as one. Another application answers
/// these attributes, and it can answer with anything (nothing at all, or a value of another
/// kind): read as the wrong kind, a value is memory Kimochi does not have, and the private
/// `_AXUIElementGetWindow` and `AXValueGetValue` read it without checking (#379).
#[derive(Clone, Copy)]
enum Kind {
    Array,
    String,
    /// A boolean, or a number standing for one.
    Bool,
    Element,
    /// An `AXValue` holding this `AXValueType` (`AX_POINT`, `AX_SIZE`).
    Value(u32),
}

fn is_kind(value: CFTypeRef, kind: Kind) -> bool {
    if value.is_null() {
        return false;
    }
    unsafe {
        let id = CFGetTypeID(value);
        match kind {
            Kind::Array => id == CFArrayGetTypeID(),
            Kind::String => id == CFStringGetTypeID(),
            Kind::Bool => id == CFBooleanGetTypeID() || id == CFNumberGetTypeID(),
            Kind::Element => id == AXUIElementGetTypeID(),
            Kind::Value(of) => id == AXValueGetTypeID() && AXValueGetType(value) == of,
        }
    }
}

/// Attribute `name` of `element`, when it has one of `kind`; anything else is released unread.
fn attribute(element: &Owned, name: &NSString, kind: Kind) -> Option<Owned> {
    let mut value: CFTypeRef = std::ptr::null();
    let status = unsafe { AXUIElementCopyAttributeValue(element.0, (name as *const NSString).cast(), &mut value) };
    let value = Owned(value);
    (status == 0 && is_kind(value.0, kind)).then_some(value)
}

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}
/// `RTLD_DEFAULT` on Darwin: search every image already loaded.
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

#[repr(C)]
#[derive(Default)]
struct ProcessSerialNumber {
    high: u32,
    low: u32,
}

type GetProcessForPid = unsafe extern "C" fn(i32, *mut ProcessSerialNumber) -> i32;
type SetFrontProcess = unsafe extern "C" fn(*mut ProcessSerialNumber, u32, u32) -> i32;
type PostEventRecord = unsafe extern "C" fn(*mut ProcessSerialNumber, *mut u8) -> i32;
type GetWindow = unsafe extern "C" fn(CFTypeRef, *mut u32) -> i32;
type CreateWithRemoteToken = unsafe extern "C" fn(CFTypeRef) -> CFTypeRef;

struct Calls {
    process_for_pid: GetProcessForPid,
    set_front: SetFrontProcess,
    post_event: PostEventRecord,
}

fn find(name: &std::ffi::CStr) -> Option<*mut c_void> {
    let symbol = unsafe { dlsym(RTLD_DEFAULT, name.as_ptr()) };
    (!symbol.is_null()).then_some(symbol)
}

fn calls() -> Option<&'static Calls> {
    static CALLS: OnceLock<Option<Calls>> = OnceLock::new();
    CALLS
        .get_or_init(|| unsafe {
            Some(Calls {
                process_for_pid: std::mem::transmute::<*mut c_void, GetProcessForPid>(find(c"GetProcessForPID")?),
                set_front: std::mem::transmute::<*mut c_void, SetFrontProcess>(find(
                    c"_SLPSSetFrontProcessWithOptions",
                )?),
                post_event: std::mem::transmute::<*mut c_void, PostEventRecord>(find(c"SLPSPostEventRecordTo")?),
            })
        })
        .as_ref()
}

/// `_AXUIElementGetWindow`: the window-server id behind an accessibility window element.
fn element_window() -> Option<GetWindow> {
    static CALL: OnceLock<Option<GetWindow>> = OnceLock::new();
    *CALL.get_or_init(|| unsafe {
        find(c"_AXUIElementGetWindow").map(|f| std::mem::transmute::<*mut c_void, GetWindow>(f))
    })
}

/// `_AXUIElementCreateWithRemoteToken`: an accessibility element from its process and number.
fn remote_element() -> Option<CreateWithRemoteToken> {
    static CALL: OnceLock<Option<CreateWithRemoteToken>> = OnceLock::new();
    *CALL.get_or_init(|| unsafe {
        find(c"_AXUIElementCreateWithRemoteToken").map(|f| std::mem::transmute::<*mut c_void, CreateWithRemoteToken>(f))
    })
}

/// How many element numbers to try for a window on another Space. Window elements are created
/// early in an application's life and numbered from zero; the switcher AltTab looks this far.
const ELEMENT_SEARCH: u64 = 1000;

/// `kCPSUserGenerated`: as if the reader had clicked the window.
const USER_GENERATED: u32 = 0x200;
/// `kCPSNoWindows`: make the process frontmost without ordering any of its windows forward.
const NO_WINDOWS: u32 = 0x400;

/// Whether Kimochi may use Accessibility. A query: never prompts.
pub fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

/// Ask for Accessibility: macOS shows its own prompt (once per launch at most), which offers to
/// open Privacy & Security; the pane is opened as well, since the prompt does not reappear.
pub fn request() -> bool {
    let granted = objc2::rc::autoreleasepool(|_| unsafe {
        let key = ns_string!("AXTrustedCheckOptionPrompt");
        let value = NSNumber::new_bool(true);
        let options = NSDictionary::from_slices(&[key], &[&*value]);
        AXIsProcessTrustedWithOptions(Retained::as_ptr(&options).cast())
    });
    if !granted {
        let _ = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn();
    }
    granted
}

/// Owns one +1 Core Foundation reference.
struct Owned(CFTypeRef);
impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

/// The accessibility element of window `number` of process `pid`, when it has one: the
/// application must be on the Space that is showing for its windows to be listed.
fn window_element(pid: i32, number: u32) -> Option<Owned> {
    if !trusted() {
        return None;
    }
    let get_window = element_window()?;
    unsafe {
        let app = Owned(AXUIElementCreateApplication(pid));
        if app.0.is_null() {
            return None;
        }
        // An application that is not answering would otherwise hold the caller (the main
        // thread, for a click) for the default six seconds.
        AXUIElementSetMessagingTimeout(app.0, 0.5);
        let list = attribute(&app, ns_string!("AXWindows"), Kind::Array)?;
        let windows = &*(list.0 as *const NSArray<AnyObject>);
        for window in windows.iter() {
            let element: CFTypeRef = Retained::as_ptr(&window).cast();
            if !is_kind(element, Kind::Element) {
                continue;
            }
            let mut id = 0u32;
            if get_window(element, &mut id) == 0 && id == number {
                // Retained by the copy we return; `list` releases the array.
                let _ = Retained::into_raw(window);
                return Some(Owned(element));
            }
        }
        None
    }
}

/// The accessibility element of window `number` wherever it is, including on a Space that is not
/// showing, which `AXWindows` leaves out: a full-screen game's window, while the reader is on the
/// desktop with its application's other windows. Built from the process and each element number
/// in turn (`_AXUIElementCreateWithRemoteToken`) until one is that window.
fn window_element_anywhere(pid: i32, number: u32) -> Option<Owned> {
    if let Some(found) = window_element(pid, number) {
        return Some(found);
    }
    if !trusted() {
        return None;
    }
    let (create, get_window) = (remote_element()?, element_window()?);
    // The token: process id, zero, the "coco" tag, then the element number.
    let mut token = [0u8; 20];
    token[0..4].copy_from_slice(&pid.to_ne_bytes());
    token[8..12].copy_from_slice(&0x636f_636fi32.to_ne_bytes());
    let started = std::time::Instant::now();
    for element_id in 0..ELEMENT_SEARCH {
        // A click waits on this; an application slow to answer is not searched for long.
        if started.elapsed() > std::time::Duration::from_millis(400) {
            return None;
        }
        token[12..20].copy_from_slice(&element_id.to_ne_bytes());
        let found = objc2::rc::autoreleasepool(|_| unsafe {
            let data = NSData::with_bytes(&token);
            let element = Owned(create(Retained::as_ptr(&data).cast()));
            if !is_kind(element.0, Kind::Element) {
                return None;
            }
            AXUIElementSetMessagingTimeout(element.0, 0.1);
            let mut id = 0u32;
            // A window's parts answer with its id too; only the window itself is raised.
            (get_window(element.0, &mut id) == 0 && id == number && is_window(&element)).then_some(element)
        });
        if found.is_some() {
            return found;
        }
    }
    None
}

/// Whether an element's role is `AXWindow`.
fn is_window(element: &Owned) -> bool {
    attribute(element, ns_string!("AXRole"), Kind::String)
        .is_some_and(|role| unsafe { (*(role.0 as *const NSString)).to_string() } == "AXWindow")
}

/// `AXFullScreen` of the window, when Accessibility is allowed and the window is reachable.
pub fn is_full_screen(pid: i32, number: u32) -> Option<bool> {
    let element = window_element(pid, number)?;
    let value = attribute(&element, ns_string!("AXFullScreen"), Kind::Bool)?;
    // CFBoolean is an NSNumber, toll-free.
    Some(unsafe { (*(value.0 as *const NSNumber)).boolValue() })
}

/// What Accessibility tells about a window's title bar: the window's frame and its close
/// button's, both in global desktop points with a top-left origin (the space `CGWindowList` and
/// ScreenCaptureKit use). A window without a close button (borderless, a game drawing its own
/// window) has `close: None`.
pub struct TitleBar {
    pub window: kimochi_capture::Rect,
    pub close: Option<kimochi_capture::Rect>,
}

/// The title bar facts of window `number` of process `pid`, when Accessibility is allowed and the
/// window is on the Space that is showing (it was just chosen, so it normally is).
pub fn title_bar(pid: i32, number: u32) -> Option<TitleBar> {
    let element = window_element(pid, number)?;
    let window = frame(&element)?;
    let close = attribute(&element, ns_string!("AXCloseButton"), Kind::Element);
    Some(TitleBar { window, close: close.as_ref().and_then(frame) })
}

/// An element's `AXPosition` and `AXSize`.
fn frame(element: &Owned) -> Option<kimochi_capture::Rect> {
    let mut origin = [0f64; 2];
    let mut size = [0f64; 2];
    let read = |name: &NSString, kind: u32, out: *mut c_void| {
        attribute(element, name, Kind::Value(kind)).is_some_and(|value| unsafe { AXValueGetValue(value.0, kind, out) })
    };
    if !read(ns_string!("AXPosition"), AX_POINT, origin.as_mut_ptr().cast())
        || !read(ns_string!("AXSize"), AX_SIZE, size.as_mut_ptr().cast())
    {
        return None;
    }
    Some(kimochi_capture::Rect { x: origin[0], y: origin[1], width: size[0], height: size[1] })
}

/// A window of another application that Accessibility has raised, to raise again later.
pub struct Raised(Owned);

impl Raised {
    /// `AXRaise` once more; the AX error code, 0 for success.
    pub fn raise(&self) -> i32 {
        raise(&self.0)
    }
}

/// Raise window `number` of process `pid` through Accessibility, wherever it is: made its
/// application's main window and ordered to the front of it. `None` when Accessibility is not
/// allowed, the window has no element, or the raise was refused; then nothing has ordered the
/// window, and making its process frontmost will not either (`front_only` reorders nothing).
/// `report` says what each step answered, for the evidence log.
pub fn raise_window(pid: i32, number: u32, report: &mut serde_json::Map<String, serde_json::Value>) -> Option<Raised> {
    use serde_json::json;
    report.insert("trusted".into(), json!(trusted()));
    let element = window_element_anywhere(pid, number);
    report.insert("element".into(), json!(element.is_some()));
    let element = element?;
    unsafe {
        let main = ns_string!("AXMain");
        let main = AXUIElementSetAttributeValue(element.0, (main as *const NSString).cast(), kCFBooleanTrue);
        let raised = raise(&element);
        report.insert("main".into(), json!(main));
        report.insert("raise".into(), json!(raised));
        (raised == 0).then_some(Raised(element))
    }
}

/// Raise window `number` of process `pid` once more if it is on the Space that is showing; the
/// AX error code, `None` without an element. For after the activation has landed.
pub fn raise_again(pid: i32, number: u32) -> Option<i32> {
    window_element(pid, number).map(|element| raise(&element))
}

/// `AXRaise` on a window element; the AX error code, 0 for success.
fn raise(element: &Owned) -> i32 {
    let action = ns_string!("AXRaise");
    unsafe { AXUIElementPerformAction(element.0, (action as *const NSString).cast()) }
}

/// Make process `pid` frontmost with window `number` in front and key, through SkyLight
/// alone: none of its other windows move, where activating the application raises them all
/// (OpenEmu's library over its game; Kimochi's main window flashing over the game when the
/// controller menu takes the keyboard). False when SkyLight is missing or refused.
pub fn front_only(pid: i32, number: u32, report: &mut serde_json::Map<String, serde_json::Value>) -> bool {
    front_with(pid, number, USER_GENERATED, report)
}

/// Make process `pid` frontmost with none of its windows moving, and window `number` (already
/// where it should be, like the overlay above the game) key. For Kimochi taking the keyboard
/// for the controller menu: bringing the overlay forward still let its main window come up
/// over the game.
pub fn front_keeping_order(pid: i32, number: u32, report: &mut serde_json::Map<String, serde_json::Value>) -> bool {
    front_with(pid, number, NO_WINDOWS, report)
}

fn front_with(pid: i32, number: u32, mode: u32, report: &mut serde_json::Map<String, serde_json::Value>) -> bool {
    use serde_json::json;
    let Some(calls) = calls() else { return false };
    let mut psn = ProcessSerialNumber::default();
    unsafe {
        let process = (calls.process_for_pid)(pid, &mut psn);
        report.insert("process".into(), json!(process));
        if process != 0 {
            return false;
        }
        let front = (calls.set_front)(&mut psn, number, mode);
        report.insert("front".into(), json!(front));
        if front != 0 {
            return false;
        }
        make_key(calls, &mut psn, number);
    }
    true
}

/// The window server's "make key window" event record, posted as a press and a release.
/// The layout is undocumented; it is the one window managers on the platform use.
unsafe fn make_key(calls: &Calls, psn: &mut ProcessSerialNumber, number: u32) {
    let mut bytes = [0u8; 0xf8];
    bytes[0x04] = 0xf8;
    bytes[0x3a] = 0x10;
    bytes[0x3c..0x40].copy_from_slice(&number.to_ne_bytes());
    bytes[0x20..0x30].fill(0xff);
    bytes[0x08] = 0x01;
    (calls.post_event)(psn, bytes.as_mut_ptr());
    bytes[0x08] = 0x02;
    (calls.post_event)(psn, bytes.as_mut_ptr());
}
