use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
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
fn image_pixels_are_released_before_publishing_the_encoded_file() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        fs.clone(),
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
    let encoded = fs.read_file("/output.tiff").unwrap();
    let decoded = terminal_png_rust::tiff::Tiff::parse(&encoded, 8 << 20)
        .unwrap()
        .decode()
        .unwrap();
    assert_eq!((decoded.width, decoded.height), (512, 512));
    assert!(decoded.pixels.iter().all(|p| *p == [17, 85, 170, 255]));
}
