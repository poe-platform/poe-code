use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

struct Allocator;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
fn allocated(size: usize) {
    PEAK.fetch_max(LIVE.fetch_add(size, Relaxed) + size, Relaxed);
}
unsafe impl GlobalAlloc for Allocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            allocated(layout.size());
        }
        ptr
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc_zeroed(layout) };
        if !ptr.is_null() {
            allocated(layout.size());
        }
        ptr
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Relaxed);
        unsafe { System.dealloc(ptr, layout) };
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let next = unsafe { System.realloc(ptr, layout, size) };
        if !next.is_null() {
            LIVE.fetch_sub(layout.size(), Relaxed);
            allocated(size);
        }
        next
    }
}
#[global_allocator]
static ALLOCATOR: Allocator = Allocator;

#[test]
fn magick_reuses_pixels_for_png_scanlines() {
    let pixels = 1024 * 1024 * 4;
    let input = terminal_png_rust::png::encode_owned(1024, 1024, vec![255; pixels]).unwrap();
    use safe_bash_rust::{SafeBashFs, Shell};
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/input.png", &input).unwrap();
    drop(input);
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let result = shell
        .exec("magick /input.png -crop 1023x1023+1+1 +repage /output.png")
        .unwrap();
    let working = PEAK.load(Relaxed) - baseline;
    assert!(
        working < pixels + pixels / 2,
        "crop retains another full pixel buffer: {working} bytes"
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let output = fs.read_file("/output.png").unwrap();
    let decoded = terminal_png_rust::png::decode(&output, pixels * 2).unwrap();
    assert_eq!((decoded.width, decoded.height), (1023, 1023));
    assert!(decoded.pixels.iter().all(|pixel| *pixel == [255; 4]));
}
