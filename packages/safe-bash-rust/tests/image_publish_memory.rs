use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
struct Allocator;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
fn allocated(size: usize) {
    PEAK.fetch_max(LIVE.fetch_add(size, Relaxed) + size, Relaxed);
}
unsafe impl GlobalAlloc for Allocator {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        if !p.is_null() {
            allocated(l.size());
        }
        p
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc_zeroed(l) };
        if !p.is_null() {
            allocated(l.size());
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Relaxed);
        unsafe { System.dealloc(p, l) };
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        let q = unsafe { System.realloc(p, l, n) };
        if !q.is_null() {
            LIVE.fetch_sub(l.size(), Relaxed);
            allocated(n);
        }
        q
    }
}
#[global_allocator]
static ALLOCATOR: Allocator = Allocator;

#[test]
fn image_working_buffers_are_released_before_encoding_and_publishing() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let result = shell
        .exec("magick -size 512x512 'xc:#1155aaff' /output.tiff")
        .unwrap();
    let peak = PEAK.load(Relaxed) - baseline;
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    // The encoded result and filesystem copy overlap; the decoded image must not.
    assert!(peak < 512 * 512 * 4 * 5 / 2, "publishing used {peak} bytes");
    let encoded = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.tiff",
        &Default::default(),
    ))
    .unwrap();
    let decoded = terminal_png_rust::tiff::Tiff::parse(&encoded, 8 << 20)
        .unwrap()
        .decode()
        .unwrap();
    assert_eq!((decoded.width, decoded.height), (512, 512));
    assert!(decoded.pixels.iter().all(|p| *p == [17, 85, 170, 255]));

    let mut pixels = vec![0; 512 * 512 * 4];
    let mut seed = 12345u32;
    for byte in &mut pixels {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let source = terminal_png_rust::png::encode(512, 512, &pixels).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.png",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let result = shell
        .exec("magick /input.png -crop 511x511+1+1 +repage /crop.png")
        .unwrap();
    let peak = PEAK.load(Relaxed) - baseline;
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    eprintln!("crop peak: {peak} bytes");
    // Four image buffers plus the fixed compressor workspace fit at this size.
    assert!(peak <= pixels.len() * 4 + 131072, "crop used {peak} bytes");
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/crop.png",
        &Default::default(),
    ))
    .unwrap();
    let decoded = terminal_png_rust::png::decode(&output, 8 << 20).unwrap();
    assert_eq!((decoded.width, decoded.height), (511, 511));
    for y in 0..511 {
        assert_eq!(
            &decoded.pixels.as_flattened()[y * 511 * 4..(y + 1) * 511 * 4],
            &pixels[((y + 1) * 512 + 1) * 4..((y + 2) * 512) * 4]
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.png",
            &Default::default()
        ))
        .unwrap(),
        source
    );
}
