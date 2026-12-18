use safe_bash_byte_codec_engine::*;

#[path = "../src/wasm.rs"]
mod wasm;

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
fn reset_reclaims_decoder_before_replacement_within_admission() {
    for bits in [-15, 15, 31, 47] {
        let baseline = LIVE.load(Relaxed);
        PEAK.store(baseline, Relaxed);
        let admitted = wasm::codec_inflate_memory_bytes();
        let session = wasm::codec_inflate_create(bits);
        let constructed = LIVE.load(Relaxed);
        assert!(constructed > baseline);
        for iteration in 0..128 {
            // The first reset is before input; later resets follow an error or a
            // dictionary request, with counters and decoder state to discard.
            if iteration > 0 {
                let input: &[u8] = if matches!(bits, 15 | 47) {
                    &[0x78, 0xbb, 0x00, 0x62, 0x00, 0x62]
                } else {
                    &[0xff, 0xff]
                };
                unsafe {
                    std::ptr::copy_nonoverlapping(input.as_ptr(), wasm::lzw_input(), input.len());
                    let status = wasm::codec_inflate_push(session, input.len(), 65536);
                    if matches!(bits, 15 | 47) {
                        assert_eq!(status, 2);
                        assert_eq!(wasm::codec_inflate_dictionary_id(session), 0x00620062);
                    } else {
                        assert_eq!(status, -3);
                        assert!(wasm::codec_inflate_message_length(session) > 0);
                    }
                    assert!(wasm::codec_inflate_read(session) > 0);
                }
            }
            unsafe { wasm::codec_inflate_reset(session) };
            assert_eq!(LIVE.load(Relaxed), constructed, "reset leaked storage");
            assert_eq!(unsafe { wasm::codec_inflate_read(session) }, 0);
            assert_eq!(unsafe { wasm::codec_inflate_written(session) }, 0);
            assert_eq!(unsafe { wasm::codec_inflate_message_length(session) }, 0);
            assert_eq!(unsafe { wasm::codec_inflate_dictionary_id(session) }, 0);
        }
        unsafe { wasm::codec_inflate_destroy(session) };
        let peak = PEAK.load(Relaxed) - baseline;
        assert_eq!(LIVE.load(Relaxed), baseline, "destroy leaked storage");
        assert!(peak <= admitted, "mode {bits}: peak {peak} exceeds admitted {admitted}");
    }
}
