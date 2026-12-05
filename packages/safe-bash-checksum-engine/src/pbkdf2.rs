use crate::Hmac;

/// Derive one PBKDF2 block, reusing the keyed PRF and its salt prefix.
pub fn pbkdf2_block(prf: &Hmac, salted: &Hmac, iterations: u32, index: u32, output: &mut [u8]) {
    assert!(iterations > 0 && index > 0);
    assert!(output.len() <= prf.output_size());
    assert_eq!(salted.output_size(), prf.output_size());
    let mut u = [0u8; 64];
    let u = &mut u[..prf.output_size()];
    let mut first = salted.clone();
    first.update(&index.to_be_bytes());
    first.finish(u);
    output.copy_from_slice(&u[..output.len()]);
    for _ in 1..iterations {
        let mut next = prf.clone();
        next.update(u);
        next.finish(u);
        for (byte, value) in output.iter_mut().zip(&*u) {
            *byte ^= value;
        }
    }
    for byte in u {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
}
