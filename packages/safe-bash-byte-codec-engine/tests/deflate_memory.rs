use safe_bash_byte_codec_engine::deflate::deflate_chunks;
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
fn codec_working_storage_stays_bounded() {
    let mut input = vec![0; 4 * 1024 * 1024];
    let mut seed = 12345u32;
    for byte in &mut input {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let (mut written, mut finals) = (0, 0);
    deflate_chunks(&input, 6, |block, last| {
        assert_eq!(finals, 0);
        written += block.len();
        finals += usize::from(last);
    });
    let peak = PEAK.load(Relaxed) - baseline;
    assert_eq!(finals, 1);
    assert!(written > input.len());
    assert!(peak < 2 * 1024 * 1024, "compression working memory: {peak}");

    // Check the pinned inflater's allocation against its cooperative reservation.
    for bits in [-15i32, 15, 31, 47] {
        let baseline = LIVE.load(Relaxed);
        PEAK.store(baseline, Relaxed);
        let mut decoder = zlib_rs::Inflate::new(bits > 0, bits.unsigned_abs() as u8);
        if bits == -15 {
            let mut output = [0; 1];
            decoder.decompress(&[1, 1, 0, 254, 255, 65], &mut output, zlib_rs::InflateFlush::Finish).unwrap();
            assert_eq!(output, [65]);
        }
        decoder.reset(bits > 0);
        drop(decoder);
        let peak = PEAK.load(Relaxed) - baseline;
        assert!(peak <= 2 * 32768, "inflate arena uses {peak} bytes");
        assert_eq!(LIVE.load(Relaxed), baseline);
    }
}
