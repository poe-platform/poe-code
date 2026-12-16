// Each synchronous operation owns its buffers until the JS adapter releases it.
pub struct Request {
    buffers: [Vec<u8>; 9],
    values: [f64; 10],
    hash: Option<safe_bash_checksum_engine::Digest>,
    certificate: Option<crate::Certificate>,
}

impl Drop for Request {
    fn drop(&mut self) {
        if let Some(hash) = &mut self.hash {
            hash.clear();
        }
        for byte in self.buffers.iter_mut().flatten() {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gpg_create() -> *mut Request {
    Box::into_raw(Box::new(Request {
        buffers: std::array::from_fn(|_| Vec::new()),
        values: [0.0; 10],
        hash: None,
        certificate: None,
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
pub unsafe extern "C" fn gpg_signature_info(request: *mut Request) -> bool {
    let r = unsafe { &mut *request };
    let parsed = (|| {
        let mut rest = r.buffers[0].as_slice();
        let body = crate::take_packet(&mut rest, 2)?;
        if !rest.is_empty() || body.first() != Some(&4) || *body.get(1)? > 1 {
            return None;
        }
        let length = usize::from(u16::from_be_bytes(body.get(4..6)?.try_into().ok()?));
        let (head, tail) = body.split_at_checked(6 + length)?;
        let (length, tail) = tail.split_at_checked(2)?;
        let (unhashed, tail) = tail.split_at_checked(usize::from(u16::from_be_bytes(length.try_into().ok()?)))?;
        tail.get(..2)?;
        let mut time = 0;
        let mut key_id = [0; 8];
        let mut fingerprint = Vec::new();
        // Hashed issuer metadata takes precedence, but never establishes validity.
        for (hashed, subs) in [(false, unhashed), (true, &head[6..])] {
            for (tag, data) in crate::subpackets(subs)? {
                match tag & 127 {
                    2 if hashed => time = u32::from_be_bytes(data.try_into().ok()?),
                    16 => key_id.copy_from_slice(<&[u8; 8]>::try_from(data).ok()?),
                    33 if data.len() == 21 && data[0] == 4 => fingerprint = data[1..].to_vec(),
                    _ => {}
                }
            }
        }
        if !fingerprint.is_empty() {
            key_id.copy_from_slice(&fingerprint[12..]);
        }
        Some((key_id, fingerprint, time, head[1], head[2], head[3]))
    })();
    let Some((key_id, fingerprint, time, class, algorithm, hash)) = parsed else {
        return false;
    };
    r.buffers[1] = key_id.to_vec();
    r.buffers[2] = fingerprint;
    r.values[0] = f64::from(time);
    r.values[1] = f64::from(class);
    r.values[2] = f64::from(algorithm);
    r.values[3] = f64::from(hash);
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_prepare(
    request: *mut Request,
    class: u8,
    time: u32,
    verify: bool,
) -> bool {
    let request = unsafe { &mut *request };
    request.hash = if verify {
        let mut bytes = request.buffers[2].as_slice();
        let Some(body) = crate::take_packet(&mut bytes, 2) else {
            return false;
        };
        if !bytes.is_empty() {
            return false;
        }
        request.values[2] = f64::from(*body.get(1).unwrap_or(&255));
        crate::signature_hash(body)
    } else {
        let Ok(fp) = request.buffers[0].as_slice().try_into() else {
            return false;
        };
        let mut head = crate::header(class, fp, time);
        if !request.buffers[2].is_empty() {
            head[3] = crate::keys::signing_hash(&request.buffers[2]);
        }
        crate::signature_hash(&head)
    };
    request.hash.is_some()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_update(request: *mut Request, length: usize) {
    let request = unsafe { &mut *request };
    request
        .hash
        .as_mut()
        .unwrap()
        .update(&request.buffers[3][..length]);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_sign(request: *mut Request, class: u8, time: u32) -> bool {
    let request = unsafe { &mut *request };
    let Ok(fp) = request.buffers[0].as_slice().try_into() else {
        return false;
    };
    let Some(hash) = &request.hash else {
        return false;
    };
    request.buffers[4] = if request.buffers[2].is_empty() {
        let Ok(seed) = request.buffers[1].as_slice().try_into() else {
            return false;
        };
        crate::sign(class, fp, time, seed, |state| *state = hash.clone())
    } else {
        let Ok(entropy) = request.buffers[5].as_slice().try_into() else {
            return false;
        };
        let Some(bytes) = crate::sign_imported(
            class,
            fp,
            time,
            &request.buffers[2],
            &request.buffers[1],
            entropy,
            |state| *state = hash.clone(),
        ) else {
            return false;
        };
        bytes
    };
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
        f64::from(crate::keys::algorithm(&cert.public)),
        f64::from(crate::keys::bits(&cert.public)),
        f64::from(cert.revoked),
        0.0,
        0.0,
        0.0,
        0.0,
    ];
    request.buffers[1] = cert.public.to_vec();
    request.buffers[2] = cert.fingerprint.to_vec();
    request.buffers[3] = cert.uid.as_bytes().to_vec();
    request.buffers[4] = cert.bytes.clone();
    request.buffers[5] = cert
        .encryption
        .as_ref()
        .map_or_else(Vec::new, |key| key.fingerprint.to_vec());
    request.buffers[8].clear();
    for uid in &cert.uids {
        request.buffers[8].extend_from_slice(&(uid.len() as u32).to_be_bytes());
        request.buffers[8].extend_from_slice(uid.as_bytes());
    }
    request.certificate = Some(cert);
    consumed
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_read_signer(request: *mut Request, index: usize) -> bool {
    let r = unsafe { &mut *request };
    let Some(key) = r.certificate.as_ref().and_then(|c| c.signers.get(index)) else {
        return false;
    };
    r.buffers[6] = key.public.clone();
    r.buffers[7] = key.fingerprint.to_vec();
    r.values[6] = f64::from(key.created);
    r.values[7] = key.expires.unwrap_or(0) as f64;
    r.values[8] = f64::from(key.revoked);
    r.values[9] = f64::from(crate::keys::signing_hash(&key.public));
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_signature_length(request: *mut Request, offset: usize) -> usize {
    let r = unsafe { &mut *request };
    let Some(bytes) = r.buffers[0].get(offset..) else {
        return 0;
    };
    let mut rest = bytes;
    if crate::take_packet(&mut rest, 2).is_none() {
        return 0;
    }
    bytes.len() - rest.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_add_encryption(request: *mut Request, time: u32) -> bool {
    let r = unsafe { &mut *request };
    let (Ok(seed), Ok(secret)) = (
        r.buffers[1].as_slice().try_into(),
        r.buffers[2].as_slice().try_into(),
    ) else {
        return false;
    };
    let Some(bytes) = crate::encryption::add_subkey(&r.buffers[0], seed, secret, time) else {
        return false;
    };
    r.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_encrypt(request: *mut Request, time: u32) -> bool {
    let r = unsafe { &mut *request };
    let Ok(random) = r.buffers[2].as_slice().try_into() else {
        return false;
    };
    let Some(bytes) = crate::encryption::encrypt(&r.buffers[0], &r.buffers[1], random, time) else {
        return false;
    };
    r.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_decrypt(request: *mut Request, limit: usize) -> bool {
    let r = unsafe { &mut *request };
    let Ok(secret) = r.buffers[1].as_slice().try_into() else {
        return false;
    };
    let Some(bytes) = crate::encryption::decrypt(&r.buffers[0], secret, &r.buffers[2], limit)
    else {
        return false;
    };
    r.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_import_secret(request: *mut Request) -> bool {
    let r = unsafe { &mut *request };
    let Some(key) = crate::import_secret(&r.buffers[0]) else {
        return false;
    };
    r.buffers[4] = key.certificate;
    r.buffers[5] = key.seed.to_vec();
    r.buffers[6] = key.encryption_secret.to_vec();
    r.buffers[8] = key.signing_secrets.to_vec();
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_verify(request: *mut Request) -> bool {
    let request = unsafe { &mut *request };
    let Ok(fp) = request.buffers[0].as_slice().try_into() else {
        return false;
    };
    let public = request.buffers[1].as_slice();
    let Some(hash) = &request.hash else {
        return false;
    };
    let Some(verified) = crate::verify_message(&request.buffers[2], fp, public, |state| {
        *state = hash.clone()
    }) else {
        return false;
    };
    request.values[0] = f64::from(verified.time);
    request.values[1] = f64::from(verified.hash);
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_merge_certificates(request: *mut Request) -> bool {
    let r = unsafe { &mut *request };
    let Some(bytes) = crate::merge_certificates(&r.buffers[0], &r.buffers[1]) else {
        return false;
    };
    r.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_attach(request: *mut Request, time: u32) -> bool {
    let r = unsafe { &mut *request };
    let Some(bytes) = crate::signed_message::attach(&r.buffers[0], &r.buffers[1], time) else {
        return false;
    };
    r.buffers[4] = bytes;
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpg_read_message(request: *mut Request, limit: usize) -> bool {
    let r = unsafe { &mut *request };
    let Some((signatures, payload)) = crate::signed_message::read(&r.buffers[0], limit, 0) else {
        return false;
    };
    r.buffers[4] = signatures;
    r.buffers[5] = payload;
    true
}
