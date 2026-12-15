use libbz2_rs_sys::*;
use std::alloc::{Layout, alloc, dealloc};
use std::ffi::{c_int, c_void};
use std::ptr;

#[derive(Default)]
pub(crate) struct Memory {
    pub(crate) used: usize,
    pub(crate) peak: usize,
    limit: usize,
}

#[repr(C, align(16))]
struct Allocation {
    size: usize,
}

unsafe extern "C" fn allocate(opaque: *mut c_void, count: c_int, size: c_int) -> *mut c_void {
    let Ok(count) = usize::try_from(count) else {
        return ptr::null_mut();
    };
    let Ok(size) = usize::try_from(size) else {
        return ptr::null_mut();
    };
    let Some(total) = count
        .checked_mul(size)
        .and_then(|size| size.checked_add(size_of::<Allocation>()))
    else {
        return ptr::null_mut();
    };
    let memory = unsafe { &mut *opaque.cast::<Memory>() };
    if total > memory.limit - memory.used {
        return ptr::null_mut();
    }
    let Ok(layout) = Layout::from_size_align(total, align_of::<Allocation>()) else {
        return ptr::null_mut();
    };
    let allocation = unsafe { alloc(layout).cast::<Allocation>() };
    if allocation.is_null() {
        return ptr::null_mut();
    }
    unsafe { allocation.write(Allocation { size: total }) };
    memory.used += total;
    memory.peak = memory.peak.max(memory.used);
    unsafe { allocation.add(1).cast() }
}

unsafe extern "C" fn release(opaque: *mut c_void, pointer: *mut c_void) {
    if pointer.is_null() {
        return;
    }
    let memory = unsafe { &mut *opaque.cast::<Memory>() };
    let allocation = unsafe { pointer.cast::<Allocation>().sub(1) };
    let size = unsafe { (*allocation).size };
    memory.used -= size;
    unsafe {
        dealloc(
            allocation.cast(),
            Layout::from_size_align_unchecked(size, align_of::<Allocation>()),
        )
    };
}

pub(crate) struct Stream {
    stream: Box<bz_stream>,
    pub(crate) memory: Box<Memory>,
    decode: bool,
}

impl Stream {
    pub(crate) fn new(
        decode: bool,
        level: u8,
        limit: usize,
        small: bool,
        verbosity: u8,
    ) -> Result<Self, (i32, usize)> {
        let mut memory = Box::new(Memory {
            limit,
            ..Memory::default()
        });
        let mut stream = Box::new(bz_stream::zeroed());
        stream.bzalloc = Some(allocate);
        stream.bzfree = Some(release);
        stream.opaque = ptr::from_mut(memory.as_mut()).cast();
        // Both addresses stay fixed while the library retains their pointers.
        let status = unsafe {
            if decode {
                BZ2_bzDecompressInit(stream.as_mut(), i32::from(verbosity), i32::from(small))
            } else {
                BZ2_bzCompressInit(stream.as_mut(), i32::from(level), i32::from(verbosity), 30)
            }
        };
        let result = Self {
            stream,
            memory,
            decode,
        };
        if status == BZ_OK {
            Ok(result)
        } else {
            Err((status, result.memory.peak))
        }
    }

    pub(crate) fn step(
        &mut self,
        input: &[u8],
        output: &mut [u8],
        action: i32,
    ) -> (usize, usize, i32) {
        let input_len = input.len().min(u32::MAX as usize) as u32;
        let output_len = output.len().min(u32::MAX as usize) as u32;
        self.stream.next_in = input.as_ptr().cast();
        self.stream.avail_in = input_len;
        self.stream.next_out = output.as_mut_ptr().cast();
        self.stream.avail_out = output_len;
        let status = unsafe {
            if self.decode {
                BZ2_bzDecompress(self.stream.as_mut())
            } else {
                BZ2_bzCompress(self.stream.as_mut(), action)
            }
        };
        self.stream.next_in = ptr::null();
        self.stream.next_out = ptr::null_mut();
        (
            (input_len - self.stream.avail_in) as usize,
            (output_len - self.stream.avail_out) as usize,
            status,
        )
    }

    fn close(&mut self) {
        if !self.stream.state.is_null() {
            unsafe {
                if self.decode {
                    BZ2_bzDecompressEnd(self.stream.as_mut());
                } else {
                    BZ2_bzCompressEnd(self.stream.as_mut());
                }
            }
        }
        debug_assert_eq!(self.memory.used, 0);
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.close();
    }
}

/// Encode a complete bzip2 stream with the reference encoder's block boundaries.
pub fn compress(mut input: &[u8], level: u8) -> Vec<u8> {
    let mut stream = Stream::new(false, level.clamp(1, 9), usize::MAX, false, 0)
        .expect("bzip2 encoder allocation failed");
    let mut output = Vec::new();
    let mut buffer = [0; 65536];
    loop {
        let action = if input.len() <= u32::MAX as usize {
            BZ_FINISH
        } else {
            BZ_RUN
        };
        let (read, written, status) = stream.step(input, &mut buffer, action);
        input = &input[read..];
        output.extend_from_slice(&buffer[..written]);
        if status == BZ_STREAM_END {
            return output;
        }
        assert!(
            matches!(status, BZ_RUN_OK | BZ_FINISH_OK),
            "bzip2 encoder failed: {status}"
        );
    }
}

#[cfg(test)]
#[path = "bzip2.test.rs"]
mod tests;
