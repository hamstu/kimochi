//! Time the worker on PNGs, as Kimochi sends frames, and save what it read to compare two builds.
//!
//! cargo build --release --features worker
//! cargo run --release --example bench -- target/release/kimochi-screenai-worker <component dir> a.png b.png …
//!
//! Each read is timed from the frame's pixels to the library's answer: Kimochi's conversion to grey
//! (from RGBA, a captured frame; or from RGB with `SCREENAI_FROM=rgb`, Auto OCR's watcher), the
//! pipe and the library. `SCREENAI_FROM=rgba-colour` sends RGBA as it is.
//!
//! `SCREENAI_RUNS=n` timed reads per image after `SCREENAI_WARMUP=n` untimed ones (30 and 3);
//! `SCREENAI_LIGHT=1` uses the light model; `SCREENAI_DUMP=<dir>` writes each image's decoded
//! lines (`<name>.lines.txt`) and raw result (`<name>.pb`) there, for a parity check with `cmp`,
//! and the timed reads in milliseconds (`<name>.times.txt`), to pool several runs.
use kimochi_screenai::{client::Worker, proto, wire};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

fn env(name: &str, default: usize) -> usize {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    let rank = ((sorted.len() as f64 - 1.) * p).round() as usize;
    sorted[rank.min(sorted.len() - 1)]
}

fn main() {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let program = args.next().expect("worker path");
    let dir = args.next().expect("component directory");
    let runs = env("SCREENAI_RUNS", 30).max(1);
    let warmup = env("SCREENAI_WARMUP", 3);
    let light = if std::env::var_os("SCREENAI_LIGHT").is_some() { wire::FLAG_LIGHT } else { 0 };
    let from = std::env::var("SCREENAI_FROM").unwrap_or_else(|_| "rgba".into());
    let dump = std::env::var_os("SCREENAI_DUMP").map(PathBuf::from);
    let started = Instant::now();
    let mut worker = Worker::start(&program, &dir, Duration::from_secs(120), |_| {}).expect("start");
    println!("ready in {:.0} ms: Screen AI {}", started.elapsed().as_secs_f64() * 1e3, worker.ready.version());
    println!("{:34} {:>10} {:>8} {:>8} {:>8} {:>8} {:>6}", "image", "size", "first", "p50", "p95", "min", "lines");
    for path in args {
        let image = image::open(&path).expect("png");
        let (rgba, rgb) = (image.to_rgba8(), image.to_rgb8());
        let (w, h) = rgba.dimensions();
        let mut read = || {
            let t = Instant::now();
            let bytes = match from.as_str() {
                "rgba-colour" => {
                    let request = wire::Request { width: w, height: h, flags: light };
                    worker.recognize(request, rgba.as_raw().chunks_exact(w as usize * 4), Duration::from_secs(60))
                }
                source => {
                    let grey = match source {
                        "rgb" => wire::grey_pixels(rgb.as_raw(), w as usize, h as usize, w as usize * 3, 3),
                        _ => wire::grey_pixels(rgba.as_raw(), w as usize, h as usize, w as usize * 4, 4),
                    };
                    let request = wire::Request { width: w, height: h, flags: light | wire::FLAG_GREY };
                    worker.recognize(request, grey.chunks_exact(w as usize), Duration::from_secs(60))
                }
            };
            (t.elapsed().as_secs_f64() * 1e3, bytes.expect("recognize"))
        };
        let (first, bytes) = read();
        let lines = proto::decode(&bytes).expect("decode");
        for _ in 1..warmup {
            read();
        }
        let mut times: Vec<f64> = (0..runs)
            .map(|_| {
                let (ms, again) = read();
                assert_eq!(again, bytes, "the same image read differently");
                ms
            })
            .collect();
        times.sort_by(f64::total_cmp);
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        println!(
            "{name:34} {:>10} {first:>8.1} {:>8.1} {:>8.1} {:>8.1} {:>6}",
            format!("{w}x{h}"),
            percentile(&times, 0.5),
            percentile(&times, 0.95),
            times[0],
            lines.len()
        );
        if let Some(dump) = &dump {
            let text: String = lines.iter().map(|line| format!("{line:?}\n")).collect();
            std::fs::write(dump.join(format!("{name}.lines.txt")), text).expect("dump");
            std::fs::write(dump.join(format!("{name}.pb")), &bytes).expect("dump");
            let times: String = times
                .iter()
                .map(|t| {
                    format!(
                        "{t:.3}
"
                    )
                })
                .collect();
            std::fs::write(dump.join(format!("{name}.times.txt")), times).expect("dump");
        }
    }
}
