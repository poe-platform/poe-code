use crate::Digest;

// Calls are synchronous and cannot re-enter this instance. Only the JS adapter
// owns live digest pointers and copies data through this fixed transfer buffer.
static mut BUFFER: [u8; 65536] = [0; 65536];

#[unsafe(no_mangle)]
pub extern "C" fn checksum_buffer() -> *mut u8 {
    (&raw mut BUFFER).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn checksum_create(algorithm_length: usize, bits: usize) -> *mut Digest {
    if algorithm_length > 16 {
        return std::ptr::null_mut();
    }
    let input = unsafe { std::slice::from_raw_parts(checksum_buffer(), algorithm_length) };
    std::str::from_utf8(input)
        .ok()
        .and_then(|algorithm| Digest::checksum(algorithm, bits))
        .map_or(std::ptr::null_mut(), |digest| {
            Box::into_raw(Box::new(digest))
        })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_output_size(digest: *const Digest) -> usize {
    unsafe { (*digest).output_size }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_block_size(digest: *const Digest) -> usize {
    unsafe { (*digest).size }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_update(digest: *mut Digest, length: usize) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*digest).update(input) };
    input.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_clone(digest: *const Digest) -> *mut Digest {
    Box::into_raw(Box::new(unsafe { (*digest).clone() }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_finish(digest: *const Digest) {
    // Keep ownership with JS until its finally/destroy cleanup runs.
    let digest = unsafe { (*digest).clone() };
    let output = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), digest.output_size) };
    digest.finish(output);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_destroy(digest: *mut Digest) {
    let mut digest = unsafe { Box::from_raw(digest) };
    // Volatile writes keep cleanup from being removed before deallocation.
    match &mut digest.state {
        crate::State::Crc(h)
        | crate::State::Crc32b(h)
        | crate::State::Bsd(h)
        | crate::State::Sysv(h) => unsafe { std::ptr::write_volatile(h, 0) },
        crate::State::Md5(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Sha1(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Sha256(h) | crate::State::Sm3(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Sha512(h) | crate::State::Blake2b(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Sha3(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
    }
    for byte in &mut digest.tail {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
}
