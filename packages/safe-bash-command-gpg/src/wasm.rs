// Each synchronous operation owns its buffers until the JS adapter releases it.
pub struct Request {
    buffers: [Vec<u8>; 5],
    values: [f64; 3],
}

impl Drop for Request {
    fn drop(&mut self) {
        for byte in self.buffers.iter_mut().flatten() {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gpg_create() -> *mut Request {
    Box::into_raw(Box::new(Request {
        buffers: std::array::from_fn(|_| Vec::new()),
        values: [0.0; 3],
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_allocate(
    request: *mut Request,
    field: usize,
    length: usize,
) -> *mut u8 {
    let buffer = &mut unsafe { &mut *request }.buffers[field];
    buffer.resize(length, 0);
    buffer.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_data(request: *const Request, field: usize) -> *const u8 {
    unsafe { &*request }.buffers[field].as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_length(request: *const Request, field: usize) -> usize {
    unsafe { &*request }.buffers[field].len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_value(request: *const Request, field: usize) -> f64 {
    unsafe { &*request }.values[field]
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_sign(request: *mut Request, class: u8, time: u32) -> bool {
    let request = unsafe { &mut *request };
    let Ok(fp) = request.buffers[0].as_slice().try_into() else {
        return false;
    };
    let Ok(seed) = request.buffers[1].as_slice().try_into() else {
        return false;
    };
    request.buffers[4] = crate::sign(class, fp, time, seed, &request.buffers[2]);
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_certify(request: *mut Request, time: u32) -> bool {
    let request = unsafe { &mut *request };
    let Ok(uid) = std::str::from_utf8(&request.buffers[0]) else {
        return false;
    };
    let Ok(public) = request.buffers[1].as_slice().try_into() else {
        return false;
    };
    let Ok(seed) = request.buffers[2].as_slice().try_into() else {
        return false;
    };
    let (fp, bytes) = crate::certify(uid, public, seed, time);
    request.buffers[3] = fp.to_vec();
    request.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_read_certificate(request: *mut Request, offset: usize) -> usize {
    let request = unsafe { &mut *request };
    let Some(mut rest) = request.buffers[0].get(offset..) else {
        return 0;
    };
    let Some(cert) = crate::read_certificate(&mut rest) else {
        return 0;
    };
    let consumed = cert.bytes.len();
    request.values = [
        f64::from(cert.created),
        f64::from(cert.certified),
        cert.expires.unwrap_or(0) as f64,
    ];
    request.buffers[1] = cert.public.to_vec();
    request.buffers[2] = cert.fingerprint.to_vec();
    request.buffers[3] = cert.uid.into_bytes();
    request.buffers[4] = cert.bytes;
    consumed
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_verify(request: *mut Request) -> bool {
    let request = unsafe { &mut *request };
    let Ok(fp) = request.buffers[0].as_slice().try_into() else {
        return false;
    };
    let Ok(public) = request.buffers[1].as_slice().try_into() else {
        return false;
    };
    let Some(verified) =
        crate::verify_message(&request.buffers[3], fp, public, &request.buffers[2])
    else {
        return false;
    };
    request.values = [f64::from(verified.time), f64::from(verified.hash), 0.0];
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}
