//! All Rust heap storage belongs to the host invocation, including codec buffers.
use std::alloc::{GlobalAlloc, Layout};
use std::cell::UnsafeCell;
use std::ptr;

#[link(wasm_import_module = "git_host")]
unsafe extern "C" {
    // Refusal throws in the host before allocation. A trapped instance must be
    // discarded, since Rust cannot unwind a WebAssembly host exception.
    fn reserve_memory(bytes: usize);
    fn release_memory(bytes: usize);
    fn grow_memory(pages: usize) -> usize;
}

struct Pages;
unsafe impl dlmalloc::Allocator for Pages {
    fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
        let pages = size.div_ceil(65536);
        let previous = unsafe { grow_memory(pages) };
        if previous == usize::MAX {
            return (ptr::null_mut(), 0, 0);
        }
        let base = previous * 65536;
        let size = pages * 65536;
        (
            base as *mut u8,
            if base.wrapping_add(size) == 0 {
                size - 16
            } else {
                size
            },
            0,
        )
    }
    fn remap(&self, _: *mut u8, _: usize, _: usize, _: bool) -> *mut u8 {
        ptr::null_mut()
    }
    fn free_part(&self, _: *mut u8, _: usize, _: usize) -> bool {
        false
    }
    fn free(&self, _: *mut u8, _: usize) -> bool {
        false
    }
    fn can_release_part(&self, _: u32) -> bool {
        false
    }
    fn allocates_zeros(&self) -> bool {
        true
    }
    fn page_size(&self) -> usize {
        65536
    }
}

struct Allocator(UnsafeCell<dlmalloc::Dlmalloc<Pages>>);
// A portable instance is single-threaded. Host memory callbacks cannot reenter it.
unsafe impl Sync for Allocator {}
unsafe impl GlobalAlloc for Allocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe {
            reserve_memory(layout.size());
            let pointer = (*self.0.get()).malloc(layout.size(), layout.align());
            if pointer.is_null() {
                release_memory(layout.size());
            }
            pointer
        }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe {
            (*self.0.get()).free(pointer, layout.size(), layout.align());
            release_memory(layout.size());
        }
    }
    // GlobalAlloc's default realloc admits the new buffer before copying and
    // retiring the old one, so their overlapping lifetime is fully accounted.
}

#[global_allocator]
static ALLOCATOR: Allocator = Allocator(UnsafeCell::new(dlmalloc::Dlmalloc::new_with_allocator(
    Pages,
)));
