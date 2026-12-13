use safe_bash_rust::vfs::fuse_runtime::*;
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
    use safe_bash_rust::Shell;
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.png",
        &input,
        &Default::default(),
    ))
    .unwrap();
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
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.png",
        &Default::default(),
    ))
    .unwrap();
    let decoded = terminal_png_rust::png::decode(&output, pixels * 2).unwrap();
    assert_eq!((decoded.width, decoded.height), (1023, 1023));
    assert!(decoded.pixels.iter().all(|pixel| *pixel == [255; 4]));

    let mut noise = vec![0; pixels];
    let mut seed = 12345u32;
    for byte in &mut noise {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/noise.png",
        &terminal_png_rust::png::encode(1024, 1024, &noise).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let baseline = LIVE.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let result = shell
        .exec("magick /noise.png -crop 1023x1023+1+1 +repage /crop.png")
        .unwrap();
    let working = PEAK.load(Relaxed) - baseline;
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        working <= pixels * 2 + 262144,
        "noisy crop retains compression buffers: {working}"
    );
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/crop.png",
        &Default::default(),
    ))
    .unwrap();
    let input = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/noise.png",
        &Default::default(),
    ))
    .unwrap();
    let input_len = input.len();
    let baseline = LIVE.load(Relaxed) - input.capacity();
    PEAK.store(LIVE.load(Relaxed), Relaxed);
    let direct = safe_bash_rust::commands::archive::crop_png(
        input,
        [1, 1, 1023, 1023],
        pixels * 2,
        pixels * 2,
    )
    .unwrap();
    let working = PEAK.load(Relaxed) - baseline;
    assert!(
        working <= input_len + pixels + 262144,
        "direct crop retained image copies: {working}"
    );
    assert_eq!(direct, output);
    eprintln!("direct crop peak: {working} bytes");
    let raw_length = 1023 * 1023 * 4 + 1023;
    assert!(
        output.len() <= raw_length + raw_length / 1000 + 1024,
        "excess PNG framing/compression overhead: {}",
        output.len()
    );
    let decoded = terminal_png_rust::png::decode(&output, pixels * 2).unwrap();
    for (y, row) in decoded.pixels.as_chunks::<1023>().0.iter().enumerate() {
        let start = ((y + 1) * 1024 + 1) * 4;
        assert_eq!(row.as_flattened(), &noise[start..start + 1023 * 4]);
    }
}
