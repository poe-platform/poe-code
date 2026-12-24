use crate::certificates::{CertificateDocument, CertificateParameters};
use crate::signatures::Key;
use rsa::pkcs8::der::{Decode, Encode};

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn random_bytes(pointer: *mut u8, length: usize) -> i32;
}

// The JS adapter owns each request, fills its buffers, then releases it in finally.
pub struct Request {
    key: Option<Key>,
    cipher: Option<crate::encryption::Cipher>,
    certificate: Option<CertificateDocument>,
    extensions: Vec<String>,
    buffers: [Vec<u8>; 5], // key DER, message, signature, host entropy, output/error
}

impl Drop for Request {
    fn drop(&mut self) {
        for buffer in &mut self.buffers {
            for byte in buffer {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn signature_create(key: usize) -> *mut Request {
    Box::into_raw(Box::new(Request {
        key: None,
        cipher: None,
        certificate: None,
        extensions: Vec::new(),
        buffers: [
            vec![0; key],
            Vec::new(),
            Vec::new(),
            vec![0; 32],
            Vec::new(),
        ],
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn base64_decode(request: *mut Request, no_newline: bool) {
    let request = unsafe { &mut *request };
    request.buffers[4] = crate::base64::decode(&request.buffers[0], no_newline);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn certificate_extension(request: *mut Request) -> i32 {
    let request = unsafe { &mut *request };
    match String::from_utf8(request.buffers[1].clone()) {
        Ok(value) => {
            request.extensions.push(value);
            1
        }
        Err(error) => {
            request.buffers[4] = error.to_string().into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn certificate_prepare(
    request: *mut Request,
    timestamp: f64,
    days: u32,
    digest: u32,
    csr: bool,
) -> i32 {
    let request = unsafe { &mut *request };
    let result: Result<_, String> = (|| {
        if !timestamp.is_finite() || timestamp < 0.0 || timestamp.fract() != 0.0 {
            return Err("invalid certificate timestamp".into());
        }
        let public_key = x509_cert::spki::SubjectPublicKeyInfoOwned::from_der(&request.buffers[0])
            .map_err(|error| error.to_string())?;
        let subject =
            std::str::from_utf8(&request.buffers[1]).map_err(|error| error.to_string())?;
        let digest = ["sha1", "sha256", "sha384", "sha512"]
            .get(digest as usize)
            .ok_or("unsupported signing digest")?;
        let mut serial = [0; 20];
        if !csr && unsafe { random_bytes(serial.as_mut_ptr(), serial.len()) } == 0 {
            return Err("secure randomness unavailable".into());
        }
        let document = CertificateDocument::prepare(
            CertificateParameters {
                subject,
                extensions: &request.extensions,
                timestamp: timestamp as u64,
                days: u64::from(days),
                request: csr,
                digest,
            },
            public_key,
            serial,
        )?;
        let bytes = document.signing_data()?;
        request.certificate = Some(document);
        Ok(bytes)
    })();
    match result {
        Ok(bytes) => {
            request.buffers[4] = bytes;
            1
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn certificate_issue(request: *mut Request, field: u32) -> i32 {
    let request = unsafe { &mut *request };
    let result = (|| {
        let document = request
            .certificate
            .as_mut()
            .ok_or("certificate is not initialized")?;
        document.issue(field, &request.buffers[1], &request.extensions)?;
        document.signing_data()
    })();
    match result {
        Ok(bytes) => {
            request.buffers[4] = bytes;
            1
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn certificate_finish(request: *mut Request, ecdsa: bool) -> i32 {
    let request = unsafe { &mut *request };
    let result: Result<_, String> = (|| {
        let document = request
            .certificate
            .as_mut()
            .ok_or("certificate is not initialized")?;
        let signature = &request.buffers[1];
        if ecdsa {
            use rsa::pkcs8::der::asn1::UintRef;
            #[derive(der::Sequence)]
            struct Signature<'a> {
                r: UintRef<'a>,
                s: UintRef<'a>,
            }
            if !matches!(signature.len(), 64 | 96 | 132) {
                return Err("invalid ECDSA signature size".into());
            }
            let (r, s) = signature.split_at(signature.len() / 2);
            let encoded = Signature {
                r: UintRef::new(r).map_err(|error| error.to_string())?,
                s: UintRef::new(s).map_err(|error| error.to_string())?,
            }
            .to_der()
            .map_err(|error| error.to_string())?;
            document.set_signature(&encoded)?;
        } else {
            document.set_signature(signature)?;
        }
        document.to_der()
    })();
    match result {
        Ok(bytes) => {
            request.buffers[4] = bytes;
            1
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_data(request: *mut Request, field: usize) -> *mut u8 {
    unsafe { &mut *request }.buffers[field].as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_length(request: *const Request) -> usize {
    unsafe { &*request }.buffers[4].len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_parse(request: *mut Request, public: bool) -> i32 {
    let request = unsafe { &mut *request };
    // The portable caller already admitted this DER through its input-byte budget.
    // Keep maxKeyBits generation-only; native callers retain their smaller bounds.
    let result: Result<Key, String> = (|| {
        // Portable input has already passed its byte budget. Drop legal PKCS#8
        // attributes before applying the native EC key-material size bound.
        if let Ok(info) = crate::pkcs8::decode(&request.buffers[0])
            && info.algorithm.oid.to_string() == "1.2.840.10045.2.1"
        {
            let encoded = info.to_der().map_err(|error| error.to_string())?;
            for byte in &mut request.buffers[0] {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
            request.buffers[0] = encoded;
        }
        let bytes = &request.buffers[0];
        let bits = bytes
            .len()
            .checked_mul(8)
            .ok_or("RSA key exceeds supported size")?;
        let key = Key::parse(bytes, bytes.len(), 0..=bits)?;
        if key.is_private() == public {
            return Err("incompatible key for operation".into());
        }
        Ok(key)
    })();
    match result {
        Ok(key) => {
            request.key = Some(key);
            1
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn key_normalize(request: *mut Request, public: bool) -> i32 {
    let request = unsafe { &mut *request };
    match crate::signatures::normalize_key(&request.buffers[0], public) {
        Ok((algorithm, bytes)) => {
            request.buffers[4] = bytes;
            algorithm
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn key_derive_legacy(request: *mut Request, length: usize) -> i32 {
    let [password, salt, algorithm, _, output] = &mut unsafe { &mut *request }.buffers;
    output.resize(length, 0);
    let result = std::str::from_utf8(algorithm).map_err(|e| e.to_string())
        .and_then(|algorithm| crate::evp_bytes_to_key(password, salt, output, algorithm));
    match result {
        Ok(()) => 1,
        Err(error) => { *output = error.into_bytes(); -1 }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn cipher_init(request: *mut Request, decrypt: bool) -> i32 {
    let request = unsafe { &mut *request };
    let result = std::str::from_utf8(&request.buffers[2]).map_err(|e| e.to_string())
        .and_then(|name| crate::encryption::Cipher::new(name, &request.buffers[0], &request.buffers[1], decrypt));
    match result {
        Ok(cipher) => { request.cipher = Some(cipher); 1 }
        Err(error) => { request.buffers[4] = error.into_bytes(); -1 }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn cipher_run(request: *mut Request) -> i32 {
    let request = unsafe { &mut *request };
    let result = request.cipher.as_mut().ok_or_else(|| "cipher is not initialized".to_string())
        .and_then(|cipher| cipher.transform(&mut request.buffers[1]));
    match result {
        Ok(()) => {
            for byte in &mut request.buffers[4] { unsafe { std::ptr::write_volatile(byte, 0) }; }
            request.buffers[4].clear();
            request.buffers.swap(1, 4);
            1
        }
        Err(error) => { request.buffers[4] = error.into_bytes(); -1 }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_resize(request: *mut Request, message: usize, signature: usize) {
    let request = unsafe { &mut *request };
    for (buffer, length) in request.buffers[1..3].iter_mut().zip([message, signature]) {
        for byte in buffer.iter_mut() {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
        buffer.resize(length, 0);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_run(request: *mut Request, digest: u32, sign: bool) -> i32 {
    let request = unsafe { &mut *request };
    let result = (|| {
        let digest = ["md5", "sha1", "sha256", "sha384", "sha512", "none"]
            .get(digest as usize)
            .ok_or("unsupported signing digest")?;
        let [_, message, signature, entropy, _] = &mut request.buffers;
        let key = request
            .key
            .as_ref()
            .ok_or("signing key is not initialized")?;
        if sign
            && !matches!(key, Key::Ed25519 { .. })
            && unsafe { random_bytes(entropy.as_mut_ptr(), entropy.len()) } == 0
        {
            return Err("secure randomness unavailable".into());
        }
        if sign {
            key.sign(digest, message, entropy.as_slice().try_into().unwrap())
                .map(|bytes| (1, bytes))
        } else {
            key.verify(digest, message, signature)
                .map(|valid| (i32::from(valid), Vec::new()))
        }
    })();
    match result {
        Ok((status, output)) => {
            request.buffers[4] = output;
            status
        }
        Err(error) => {
            request.buffers[4] = error.into_bytes();
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn signature_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkey_options(request: *mut Request, length: usize) -> *mut u8 {
    let buffer = &mut unsafe { &mut *request }.buffers[0];
    for byte in buffer.iter_mut() { unsafe { std::ptr::write_volatile(byte, 0) }; }
    buffer.resize(length, 0);
    buffer.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkey_run(request: *mut Request, operation: u32) -> i32 {
    let request = unsafe { &mut *request };
    let result: Result<_, String> = (|| {
        let [options, input, signature, entropy, _] = &mut request.buffers;
        let key = request.key.as_ref().ok_or("key is not initialized")?;
        if matches!(operation, 0 | 2 | 3)
            && !matches!(key, Key::Ed25519 { .. })
            && unsafe { random_bytes(entropy.as_mut_ptr(), entropy.len()) } == 0
        { return Err("secure randomness unavailable".into()); }
        crate::public_key::run(key, operation, input, signature,
            std::str::from_utf8(options).map_err(|error| error.to_string())?,
            entropy.as_slice().try_into().unwrap())
    })();
    match result {
        Ok((valid, bytes)) => { request.buffers[4] = bytes; i32::from(valid) }
        Err(error) => { request.buffers[4] = error.into_bytes(); -1 }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn key_manage(request: *mut Request, generate: bool, max_bits: usize, max_iterations: usize) -> i32 {
    let request = unsafe { &mut *request };
    let result: Result<Vec<u8>, String> = (|| {
        let options = std::str::from_utf8(&request.buffers[1]).map_err(|e| e.to_string())?;
        if generate {
            let mut seed = [0; 32];
            if unsafe { random_bytes(seed.as_mut_ptr(), seed.len()) } == 0 { return Err("secure randomness unavailable".into()); }
            crate::key_management::generate(&request.buffers[0], options, max_bits, max_iterations, seed)
        } else {
            crate::key_management::render(&request.buffers[0], options)
        }
    })();
    match result {
        Ok(bytes) => { request.buffers[4] = bytes; 1 }
        Err(error) => { request.buffers[4] = error.into_bytes(); -1 }
    }
}
