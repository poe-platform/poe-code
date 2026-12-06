use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use terminal_png_rust::png;

struct Allocator;
static FAIL_SIZE: AtomicUsize = AtomicUsize::new(usize::MAX);
static LIVE: AtomicUsize = AtomicUsize::new(0);
static OUTPUT_SIZE: AtomicUsize = AtomicUsize::new(usize::MAX);
static OUTPUT_ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
fn allocated(size: usize) {
    if size >= OUTPUT_SIZE.load(Relaxed) {
        OUTPUT_ALLOCATIONS.fetch_add(1, Relaxed);
    }
    PEAK.fetch_max(LIVE.fetch_add(size, Relaxed) + size, Relaxed);
}
unsafe impl GlobalAlloc for Allocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if layout.size() >= FAIL_SIZE.load(Relaxed) {
            return std::ptr::null_mut();
        }
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            allocated(layout.size());
        }
        ptr
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if layout.size() >= FAIL_SIZE.load(Relaxed) {
            return std::ptr::null_mut();
        }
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
        if size >= FAIL_SIZE.load(Relaxed) {
            return std::ptr::null_mut();
        }
        let next = unsafe { System.realloc(ptr, layout, size) };
        if !next.is_null() {
            LIVE.fetch_sub(layout.size(), Relaxed);
            if size < layout.size() {
                // Shrinking does not introduce another output-sized buffer.
                LIVE.fetch_add(size, Relaxed);
            } else {
                allocated(size);
            }
        }
        next
    }
}
#[global_allocator]
static ALLOCATOR: Allocator = Allocator;

#[test]
fn png_working_buffers_do_not_overlap_after_their_last_use() {
    let mut rgba = vec![0; 512 * 512 * 4];
    let mut seed = 12345u32;
    for byte in &mut rgba {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let encoded = png::encode(512, 512, &rgba).unwrap();
    let encoding = PEAK.load(Relaxed) - baseline;
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let decoded = png::decode(&encoded, 8 * 1024 * 1024).unwrap();
    let decoding = PEAK.load(Relaxed) - baseline;
    eprintln!("encoding peak: {encoding}; decoding peak: {decoding}");
    assert_eq!(decoded.pixels.as_flattened(), rgba);
    // Encoding compresses within its scanline storage, then reuses that
    // allocation for PNG framing. A single IDAT is borrowed from the input; RGBA8
    // decoding reuses scanlines for pixels. Completed buffers must not survive
    // into the next phase.
    // Include conservative expansion slack and the fixed compressor/decoder workspace.
    // Decoded scanline capacity stays within its exact output limit.
    assert!(
        encoding <= zlib_rs::compress_bound(rgba.len() + 512) + 512 * 1024
            && decoding <= rgba.len() + 131072,
        "encoding peak: {encoding}; decoding peak: {decoding}"
    );

    // A validated header does not guarantee the platform can reserve its pixels.
    // Allocation refusal must be a normal decode error, rather than an abort.
    FAIL_SIZE.store(rgba.len(), Relaxed);
    let refused = png::decode(&encoded, 8 * 1024 * 1024);
    FAIL_SIZE.store(usize::MAX, Relaxed);
    assert_eq!(refused.unwrap_err(), "image exceeds memory budget");

    // Incompressible pixels make the compressed output larger than scanlines.
    // Allow the compressor's output allocation, but no second output-sized copy
    // when adding PNG framing. Run again now that its exact size is known.
    assert_eq!(
        encoded.capacity(),
        encoded.len(),
        "PNG retains excess output capacity"
    );
    assert!(encoded.len() > rgba.len() + 512);
    OUTPUT_SIZE.store(encoded.len(), Relaxed);
    OUTPUT_ALLOCATIONS.store(0, Relaxed);
    let repeated = png::encode(512, 512, &rgba).unwrap();
    let allocations = OUTPUT_ALLOCATIONS.load(Relaxed);
    OUTPUT_SIZE.store(usize::MAX, Relaxed);
    assert_eq!(repeated, encoded);
    assert_eq!(
        allocations, 1,
        "output-sized encoding allocations: {allocations}"
    );
    drop(repeated);

    // Consuming the caller's pixels must not keep a second full RGBA buffer
    // alongside filtered scanlines and compressed output.
    let owned = rgba.clone();
    let baseline = LIVE.load(Relaxed) - owned.capacity();
    PEAK.store(LIVE.load(Relaxed), Relaxed);
    let consumed = png::encode_owned(512, 512, owned).unwrap();
    let consuming = PEAK.load(Relaxed) - baseline;
    assert_eq!(consumed, encoded);
    assert!(
        consuming <= encoding + 512,
        "consuming peak: {consuming}; borrowed working peak: {encoding}"
    );

    // Multiple IDATs must stream from the input without another compressed-data
    // allocation, even when a large first chunk precedes a short tail.
    let mut rgba = vec![0; 640 * 640 * 4];
    for byte in &mut rgba {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let encoded = png::encode(640, 640, &rgba).unwrap();
    let payload = &encoded[41..encoded.len() - 16];
    let mut split = encoded[..33].to_vec();
    let cut = payload.len() * 9 / 10;
    for part in [&payload[..cut], &payload[cut..]] {
        split.extend((part.len() as u32).to_be_bytes());
        let start = split.len();
        split.extend(b"IDAT");
        split.extend(part);
        split.extend(png::crc32(&split[start..]).to_be_bytes());
    }
    split.extend_from_slice(&encoded[encoded.len() - 12..]);
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let decoded = png::decode(&split, 8 * 1024 * 1024).unwrap();
    let decoding = PEAK.load(Relaxed) - baseline;
    assert_eq!(decoded.pixels.as_flattened(), rgba);
    assert!(
        decoding <= rgba.len() + 131072,
        "split decoding peak: {decoding}"
    );
}
