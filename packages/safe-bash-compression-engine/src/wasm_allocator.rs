//! The host admits each linear-memory growth before Wasm allocates it.
use std::alloc::{GlobalAlloc, Layout};
use std::cell::UnsafeCell;
use std::ptr;

#[link(wasm_import_module = "compression_memory")]
unsafe extern "C" {
    fn grow(pages: usize) -> usize;
}

struct Pages;
unsafe impl dlmalloc::Allocator for Pages {
    fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
        let pages = size.div_ceil(65536);
        let previous = unsafe { grow(pages) };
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
// Each codec has a separate, single-threaded Wasm instance. The host's growth
// callback cannot re-enter the allocator.
unsafe impl Sync for Allocator {}
unsafe impl GlobalAlloc for Allocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe { (*self.0.get()).malloc(layout.size(), layout.align()) }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { (*self.0.get()).free(pointer, layout.size(), layout.align()) }
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        unsafe { (*self.0.get()).realloc(pointer, layout.size(), layout.align(), size) }
    }
}

#[global_allocator]
static ALLOCATOR: Allocator = Allocator(UnsafeCell::new(dlmalloc::Dlmalloc::new_with_allocator(
    Pages,
)));
