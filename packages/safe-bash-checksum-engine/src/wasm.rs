use crate::{Aes, BlowfishCfb, Digest, Hmac, Rc4, ZipCrypto, adler32, crc32, crc32_be, pbkdf2_block};

#[derive(Clone)]
pub struct Hash {
    inner: Digest,
    outer: Option<Box<Digest>>,
}

// Calls are synchronous and cannot re-enter this instance. Only the JS adapter
// owns live digest pointers and copies data through this fixed transfer buffer.
static mut BUFFER: [u8; 65536] = [0; 65536];
static mut CRYPT_ERROR_LENGTH: usize = 0;

#[unsafe(no_mangle)]
pub extern "C" fn checksum_buffer() -> *mut u8 {
    (&raw mut BUFFER).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn crypt_allocate(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_create(input: *mut u8, length: usize, password_length: usize, mode: u32) -> *mut crate::CryptPassword {
    let mut input = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(input, length)) };
    let mode = match mode { 1 => "1", 2 => "apr1", 5 => "5", 6 => "6", _ => unreachable!() };
    let state = crate::CryptPassword::new(mode, &input[..password_length], &input[password_length..]).unwrap();
    for byte in &mut *input { unsafe { std::ptr::write_volatile(byte, 0) }; }
    Box::into_raw(Box::new(state))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_release(input: *mut u8, length: usize) {
    let mut input = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(input, length)) };
    for byte in &mut *input { unsafe { std::ptr::write_volatile(byte, 0) }; }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_create_formatted(input: *mut u8, length: usize, password_length: usize, mode: u32, max_iterations: u32) -> *mut crate::CryptPassword {
    let mut input = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(input, length)) };
    let mode = match mode { 1 => "1", 2 => "apr1", 5 => "5", 6 => "6", _ => "" };
    let state = crate::CryptPassword::from_salt(mode, &input[..password_length], &input[password_length..], max_iterations);
    for byte in &mut *input { unsafe { std::ptr::write_volatile(byte, 0) }; }
    match state {
        Ok(state) => Box::into_raw(Box::new(state)),
        Err(error) => {
            let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), error.len()) };
            buffer.copy_from_slice(error.as_bytes());
            unsafe { CRYPT_ERROR_LENGTH = error.len(); }
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crypt_error_length() -> usize {
    unsafe { CRYPT_ERROR_LENGTH }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_advance(state: *mut crate::CryptPassword) -> usize {
    unsafe { (*state).advance(256) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_finish_formatted(state: *const crate::CryptPassword) -> usize {
    let result = unsafe { (*state).formatted() };
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), result.len()) };
    buffer.copy_from_slice(&result);
    result.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_rounds(state: *mut crate::CryptPassword, count: usize) {
    unsafe { (*state).rounds(count) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_finish(state: *const crate::CryptPassword) -> usize {
    let result = unsafe { (*state).encoded() };
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), result.len()) };
    buffer.copy_from_slice(result.as_bytes());
    result.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crypt_destroy(state: *mut crate::CryptPassword) {
    drop(unsafe { Box::from_raw(state) });
}

#[unsafe(no_mangle)]
pub extern "C" fn ed25519_public_key() {
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let public_key = crate::ed25519_pubkey_from_seed(buffer[..32].try_into().unwrap());
    buffer.fill(0);
    buffer[..32].copy_from_slice(&public_key);
}

#[unsafe(no_mangle)]
pub extern "C" fn ed25519_sign_create() -> *mut crate::ed25519::Signer {
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let signer = crate::ed25519::Signer::new(buffer[..32].try_into().unwrap());
    buffer.fill(0);
    Box::into_raw(Box::new(signer))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_sign_update(state: *mut crate::ed25519::Signer, length: usize) {
    assert!(length <= 65536);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*state).hash.update(buffer) };
    buffer.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_sign_challenge(state: *mut crate::ed25519::Signer) {
    unsafe { (*state).start_challenge() };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_sign_finish(state: *const crate::ed25519::Signer) {
    let signature = unsafe { (*state).finish() };
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 64) };
    buffer[..64].copy_from_slice(&signature);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_sign_destroy(state: *mut crate::ed25519::Signer) {
    let mut state = unsafe { Box::from_raw(state) };
    clear(&mut state.hash);
}

#[unsafe(no_mangle)]
pub extern "C" fn ed25519_verify_create() -> *mut crate::ed25519::Verifier {
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let verifier = crate::ed25519::Verifier::new(&buffer[..64], &buffer[64..96]);
    buffer.fill(0);
    verifier.map_or(std::ptr::null_mut(), |state| Box::into_raw(Box::new(state)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_verify_update(
    state: *mut crate::ed25519::Verifier,
    length: usize,
) {
    assert!(length <= 65536);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*state).hash.update(buffer) };
    buffer.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_verify_finish(state: *const crate::ed25519::Verifier) -> bool {
    unsafe { (*state).finish() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ed25519_verify_destroy(state: *mut crate::ed25519::Verifier) {
    let mut state = unsafe { Box::from_raw(state) };
    clear(&mut state.hash);
}

#[unsafe(no_mangle)]
pub extern "C" fn checksum_crc32(length: usize, previous: u32) -> u32 {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    let value = crc32(input, previous);
    input.fill(0);
    value
}

#[unsafe(no_mangle)]
pub extern "C" fn checksum_crc32_be(length: usize, previous: u32) -> u32 {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    let value = crc32_be(input, previous);
    input.fill(0);
    value
}

#[unsafe(no_mangle)]
pub extern "C" fn checksum_adler32(length: usize, previous: u32) -> u32 {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    let value = adler32(input, previous);
    input.fill(0);
    value
}

#[unsafe(no_mangle)]
pub extern "C" fn aes_create(length: usize) -> *mut Aes {
    if ![16, 24, 32].contains(&length) {
        return std::ptr::null_mut();
    }
    let key = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    let aes = Aes::new(key).unwrap();
    key.fill(0);
    Box::into_raw(Box::new(aes))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_zip_ctr(aes: *const Aes, length: usize, position: u64) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*aes).xor_zip_ctr(input, position) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_ctr(aes: *const Aes, length: usize) {
    assert!(length <= 65520);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let (input, counter) = buffer.split_at_mut(65520);
    unsafe { (*aes).xor_ctr(&mut input[..length], counter.try_into().unwrap()) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_cbc(aes: *const Aes, length: usize, decrypt: bool) {
    assert!(length <= 65520);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let mut iv: [u8; 16] = buffer[65520..].try_into().unwrap();
    let aes = unsafe { &*aes };
    if decrypt {
        aes.decrypt_cbc(&mut buffer[..length], &mut iv);
    } else {
        aes.encrypt_cbc(&mut buffer[..length], &mut iv);
    }
    buffer[65520..].copy_from_slice(&iv);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_gcm_create(aes: *const Aes) -> *mut crate::GcmAuthentication {
    let nonce = unsafe { std::slice::from_raw_parts(checksum_buffer(), 12) };
    Box::into_raw(Box::new(unsafe { (*aes).gcm_authentication(nonce.try_into().unwrap()) }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_gcm_update(state: *mut crate::GcmAuthentication, length: usize) -> bool {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts(checksum_buffer(), length) };
    unsafe { (*state).update(input) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_gcm_finish(state: *const crate::GcmAuthentication, verify: bool) -> bool {
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 16) };
    if verify {
        unsafe { (*state).verify((&*buffer).try_into().unwrap()) }
    } else {
        buffer.copy_from_slice(&unsafe { (*state).tag() });
        true
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_gcm_destroy(state: *mut crate::GcmAuthentication) {
    drop(unsafe { Box::from_raw(state) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aes_destroy(aes: *mut Aes) {
    drop(unsafe { Box::from_raw(aes) });
}

#[unsafe(no_mangle)]
pub extern "C" fn blowfish_create(
    length: usize,
    feedback_bytes: usize,
    decrypt: bool,
) -> *mut BlowfishCfb {
    assert!(length <= 56);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let cipher = BlowfishCfb::new(
        &buffer[..length],
        buffer[65528..].try_into().unwrap(),
        feedback_bytes,
        decrypt,
    ).unwrap();
    buffer[..length].fill(0);
    buffer[65528..].fill(0);
    Box::into_raw(Box::new(cipher))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn blowfish_transform(cipher: *mut BlowfishCfb, length: usize) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*cipher).transform(input) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn blowfish_destroy(cipher: *mut BlowfishCfb) {
    drop(unsafe { Box::from_raw(cipher) });
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_crypto_create() -> *mut ZipCrypto {
    Box::into_raw(Box::new(ZipCrypto::new(&[])))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_crypto_key(cipher: *mut ZipCrypto, length: usize) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*cipher).update_key(input) };
    input.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_crypto_transform(cipher: *mut ZipCrypto, length: usize, decode: bool) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*cipher).transform(input, decode) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_crypto_destroy(cipher: *mut ZipCrypto) {
    drop(unsafe { Box::from_raw(cipher) });
}

#[unsafe(no_mangle)]
pub extern "C" fn rc4_init(length: usize) {
    assert!(length <= 256);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let cipher = Rc4::new(&buffer[..length]);
    buffer[..length].fill(0);
    buffer[65280..].copy_from_slice(&cipher.s);
}

#[unsafe(no_mangle)]
pub extern "C" fn rc4_xor(length: usize, x: u8, y: u8) -> u32 {
    assert!(length <= 65280);
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), 65536) };
    let mut cipher = Rc4 { s: buffer[65280..].try_into().unwrap(), x, y };
    cipher.transform(&mut buffer[..length]);
    buffer[65280..].copy_from_slice(&cipher.s);
    u32::from(cipher.x) | (u32::from(cipher.y) << 8)
}

#[unsafe(no_mangle)]
pub extern "C" fn checksum_create(algorithm_length: usize, bits: usize) -> *mut Hash {
    if algorithm_length > 16 {
        return std::ptr::null_mut();
    }
    let input = unsafe { std::slice::from_raw_parts(checksum_buffer(), algorithm_length) };
    std::str::from_utf8(input)
        .ok()
        .and_then(|algorithm| Digest::checksum(algorithm, bits))
        .map_or(std::ptr::null_mut(), |digest| {
            Box::into_raw(Box::new(Hash {
                inner: digest,
                outer: None,
            }))
        })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_output_size(hash: *const Hash) -> usize {
    unsafe { (*hash).inner.output_size }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_block_size(hash: *const Hash) -> usize {
    unsafe { (*hash).inner.size }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_key(hash: *mut Hash, length: usize) {
    let hash = unsafe { &mut *hash };
    assert!(length <= hash.inner.size);
    let key = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    let Hmac { inner, outer } = Hmac::new(hash.inner.clone(), key);
    hash.inner = inner;
    hash.outer = Some(Box::new(outer));
    key.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_update(hash: *mut Hash, length: usize) {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), length) };
    unsafe { (*hash).inner.update(input) };
    input.fill(0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_clone(hash: *const Hash) -> *mut Hash {
    Box::into_raw(Box::new(unsafe { (*hash).clone() }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_finish(hash: *const Hash) {
    // Keep ownership with JS until its finally/destroy cleanup runs.
    let hash = unsafe { &*hash };
    let inner = hash.inner.clone();
    let output = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), inner.output_size) };
    if let Some(outer) = &hash.outer {
        Hmac {
            inner,
            outer: (**outer).clone(),
        }
        .finish(output);
    } else {
        inner.finish(output);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_derive(
    hash: *const Hash,
    salted: *const Hash,
    iterations: u32,
    index: u32,
) {
    let hash = unsafe { &*hash };
    let salted = unsafe { &*salted };
    let prf = Hmac {
        inner: hash.inner.clone(),
        outer: (**hash.outer.as_ref().unwrap()).clone(),
    };
    let prefix = Hmac {
        inner: salted.inner.clone(),
        outer: (**salted.outer.as_ref().unwrap()).clone(),
    };
    let output = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), prf.output_size()) };
    pbkdf2_block(&prf, &prefix, iterations, index, output);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_derive_rounds(hash: *const Hash, iterations: u32) {
    let hash = unsafe { &*hash };
    let prf = Hmac {
        inner: hash.inner.clone(),
        outer: (**hash.outer.as_ref().unwrap()).clone(),
    };
    let buffer = unsafe { std::slice::from_raw_parts_mut(checksum_buffer(), prf.output_size() * 2) };
    let (u, output) = buffer.split_at_mut(prf.output_size());
    crate::pbkdf2::pbkdf2_rounds(&prf, iterations, u, output);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checksum_destroy(hash: *mut Hash) {
    let mut hash = unsafe { Box::from_raw(hash) };
    clear(&mut hash.inner);
    if let Some(outer) = &mut hash.outer {
        clear(outer);
    }
}

fn clear(digest: &mut Digest) {
    // Volatile writes keep cleanup from being removed before deallocation.
    match &mut digest.state {
        crate::State::Crc(h)
        | crate::State::Crc32b(h)
        | crate::State::Bsd(h)
        | crate::State::Sysv(h) => unsafe { std::ptr::write_volatile(h, 0) },
        crate::State::Md5(h) => h
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Ripemd(h) => h
            .state
            .iter_mut()
            .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        crate::State::Murmur3(h) => h
            .0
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
