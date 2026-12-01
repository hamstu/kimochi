//! Read-only physical Deck input alongside Steam's profile-dependent virtual pad.
//! No grabs, feature/output reports, controller mode changes or input injection.
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::time::{Duration, Instant};

/// (byte, bit) of each button, per Linux hid-steam.c's Deck report: the 17 W3C standard
/// buttons in their order, then what only the Deck has, as 17–22: the back grips L4, R4, L5, R5
/// and the left and right trackpad clicks (named in frontend/bridge/useGamepad.ts).
const BUTTONS: [(usize, u8); 23] = [
    (8, 7),
    (8, 5),
    (8, 6),
    (8, 4),
    (8, 3),
    (8, 2),
    (8, 1),
    (8, 0),
    (9, 4),
    (9, 6),
    (10, 6),
    (11, 2),
    (9, 0),
    (9, 3),
    (9, 2),
    (9, 1),
    (9, 5),
    (13, 1),
    (13, 2),
    (9, 7),
    (10, 0),
    (10, 1),
    (10, 2),
];

#[derive(Clone, Debug)]
pub struct Sample {
    pub buttons: Vec<bool>,
    pub axes: Vec<f64>,
    pub system_menu: bool,
    /// Where a finger is on the left and right trackpad, in [-1, 1] with y positive up like the
    /// sticks, or `None` while that pad is not touched.
    pub pads: [Option<(f64, f64)>; 2],
}

/// A signed 16-bit report value at `offset`, in [-1, 1].
fn axis(report: &[u8], offset: usize) -> f64 {
    let value = i16::from_le_bytes([report[offset], report[offset + 1]]);
    (f64::from(value) / 32767.0).clamp(-1.0, 1.0)
}

// Protocol offsets correspond to Valve's Deck mapping in Linux hid-steam.c.
fn decode(report: &[u8]) -> Option<Sample> {
    if report.len() != 64 || report[..4] != [1, 0, 9, 64] {
        return None;
    }
    Some(Sample {
        system_menu: report[9] & (1 << 5) != 0 || report[14] & (1 << 2) != 0,
        buttons: BUTTONS.iter().map(|&(offset, bit)| report[offset] & (1 << bit) != 0).collect(),
        // HID stick Y is positive up, matching gilrs/navigation's convention.
        axes: [48, 50, 52, 54].into_iter().map(|offset| axis(report, offset)).collect(),
        // Byte 10's touch bits (3 left, 4 right), then each pad's X and Y; a pad's position is
        // only meaningful while it is touched. Unlike the sticks, a pad's Y grows toward the
        // bottom of the pad, so it is flipped: sliding a finger up moves the cursor up (#326).
        pads: [(3, 16), (4, 20)].map(|(bit, offset)| {
            (report[10] & (1 << bit) != 0).then(|| (axis(report, offset), -axis(report, offset + 2)))
        }),
    })
}

pub struct Reader {
    file: Option<File>,
    sample: Option<Sample>,
    received: Option<Instant>,
    retry: Instant,
    /// Read in Desktop Mode on a Steam Deck too, not only under Gamescope.
    desktop: bool,
}

impl Reader {
    pub fn connected(&self) -> bool {
        self.received.is_some_and(|time| time.elapsed() < Duration::from_millis(250)) && self.sample.is_some()
    }
    pub fn system_menu(&self) -> bool {
        self.connected() && self.sample.as_ref().is_some_and(|sample| sample.system_menu)
    }
    pub fn new() -> Self {
        Self { file: None, sample: None, received: None, retry: Instant::now(), desktop: false }
    }

    /// A reader that also works in Desktop Mode on a Steam Deck (the controller thread,
    /// `gamepad.rs`). There Steam's Desktop layout turns the buttons into keys and the trackpad
    /// into a mouse, and its virtual pad reports nothing while a desktop window has focus, so the
    /// Deck's own report is the only place the back grips (and every button) can be read.
    /// Read-only, like Gaming Mode: Steam keeps the controller.
    pub fn with_desktop() -> Self {
        Self { desktop: true, ..Self::new() }
    }

    fn wanted(&self) -> bool {
        super::gamescope::active() || (self.desktop && crate::steam_library::is_steam_deck())
    }

    fn open(&mut self) {
        if !self.wanted() || Instant::now() < self.retry {
            return;
        }
        self.retry = Instant::now() + Duration::from_secs(1);
        let Ok(entries) = fs::read_dir("/sys/class/hidraw") else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(info) = fs::read_to_string(entry.path().join("device/uevent")) else {
                continue;
            };
            // Match the Deck's raw controller interface, never keyboard/mouse or
            // an arbitrary hidraw index. Steam already owns this shared interface.
            if !info.lines().any(|l| l == "HID_ID=0003:000028DE:00001205")
                || !info.lines().any(|l| l.starts_with("HID_PHYS=") && l.ends_with("/input2"))
            {
                continue;
            }
            if let Ok(file) = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(std::path::Path::new("/dev").join(entry.file_name()))
            {
                self.file = Some(file);
                break;
            }
        }
    }

    pub fn poll(&mut self) -> Option<Sample> {
        if self.file.is_none() {
            self.open();
        }
        let mut report = [0; 128];
        let mut disconnected = false;
        if let Some(file) = self.file.as_mut() {
            // Bound work even if reports arrive faster than this polling loop.
            for _ in 0..256 {
                match file.read(&mut report) {
                    Ok(0) => {
                        disconnected = true;
                        break;
                    }
                    Ok(size) => {
                        if let Some(sample) = decode(&report[..size]) {
                            self.sample = Some(sample);
                            self.received = Some(Instant::now());
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                    Err(_) => {
                        disconnected = true;
                        break;
                    }
                }
            }
        }
        if disconnected {
            self.file = None;
            self.sample = None;
            self.received = None;
        }
        self.received.filter(|time| time.elapsed() < Duration::from_millis(250)).and(self.sample.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn steam_and_quick_access_request_system_handoff() {
        let mut r = report();
        assert!(!decode(&r).unwrap().system_menu);
        r[9] = 1 << 5;
        assert!(decode(&r).unwrap().system_menu);
        r[9] = 0;
        r[14] = 1 << 2;
        let sample = decode(&r).unwrap();
        assert!(sample.system_menu);
        assert!(!sample.buttons.contains(&true));
    }
    fn report() -> [u8; 64] {
        let mut r = [0; 64];
        r[..4].copy_from_slice(&[1, 0, 9, 64]);
        r
    }

    #[test]
    fn rejects_truncated_and_other_report_types() {
        for length in 0..64 {
            assert!(decode(&report()[..length]).is_none());
        }
        let mut r = report();
        r[2] = 1;
        assert!(decode(&r).is_none());
        let mut r = report();
        r[3] = 63;
        assert!(decode(&r).is_none());
    }

    #[test]
    fn physical_buttons_match_standard_order_and_release() {
        for (index, &(offset, bit)) in BUTTONS.iter().enumerate() {
            let mut r = report();
            r[offset] |= 1 << bit;
            let sample = decode(&r).unwrap();
            assert_eq!(sample.buttons.iter().position(|b| *b), Some(index));
            assert_eq!(sample.buttons.iter().filter(|b| **b).count(), 1);
        }
        assert!(!decode(&report()).unwrap().buttons.contains(&true));
    }

    #[test]
    fn sticks_preserve_up_and_bound_signed_extremes() {
        let mut r = report();
        for (offset, value) in [(48, i16::MIN), (50, i16::MAX), (52, 0), (54, -16384)] {
            r[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
        }
        let axes = decode(&r).unwrap().axes;
        assert_eq!(axes[..3], [-1.0, 1.0, 0.0]);
        assert!((axes[3] + 0.5).abs() < 0.001);
    }

    #[test]
    fn a_trackpad_reads_only_while_touched() {
        let mut r = report();
        for (offset, value) in [(16, i16::MAX), (18, -16384), (20, i16::MIN), (22, 0)] {
            r[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
        }
        // Coordinates left over from the last touch are not a touch.
        assert_eq!(decode(&r).unwrap().pads, [None, None]);
        r[10] = 1 << 3;
        let [left, right] = decode(&r).unwrap().pads;
        let (x, y) = left.unwrap();
        assert_eq!(x, 1.0);
        // The pad reports -16384 toward its top half: y is up, like the sticks.
        assert!((y - 0.5).abs() < 0.001);
        assert_eq!(right, None);
        r[10] = 1 << 4;
        assert_eq!(decode(&r).unwrap().pads, [None, Some((-1.0, 0.0))]);
    }

    #[test]
    fn sliding_up_a_trackpad_reads_as_up() {
        // The pad's raw Y falls as a finger slides toward its top edge; the sample's y rises.
        let mut r = report();
        r[10] = (1 << 3) | (1 << 4);
        let mut ys = Vec::new();
        for raw in [8000i16, 0, -8000] {
            for offset in [18, 22] {
                r[offset..offset + 2].copy_from_slice(&raw.to_le_bytes());
            }
            let [left, right] = decode(&r).unwrap().pads;
            assert_eq!(left.unwrap().1, right.unwrap().1);
            ys.push(left.unwrap().1);
        }
        assert!(ys[0] < ys[1] && ys[1] < ys[2], "{ys:?}");
        // A touch is not a click: the pad click buttons stay up.
        assert!(!decode(&r).unwrap().buttons.contains(&true));
    }
}
