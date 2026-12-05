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
    pbkdf2_rounds(prf, iterations - 1, u, output);
    for byte in u {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
}

/// Continue an initialized block without retaining caller-owned buffers.
pub(crate) fn pbkdf2_rounds(prf: &Hmac, iterations: u32, u: &mut [u8], output: &mut [u8]) {
    assert_eq!(u.len(), prf.output_size());
    assert!(output.len() <= u.len());
    for _ in 0..iterations {
        let mut next = prf.clone();
        next.update(u);
        next.finish(u);
        for (byte, value) in output.iter_mut().zip(&*u) {
            *byte ^= value;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Digest;

    #[test]
    fn resumable_rounds_match_whole_blocks() {
        for algorithm in ["md5", "sha1", "sha256", "sha384", "sha512"] {
            let prf = Hmac::new(Digest::checksum(algorithm, 512).unwrap(), b"password");
            let mut salted = prf.clone();
            salted.update(b"salt");
            for iterations in [1, 2, 256, 257, 513] {
                for length in [7, prf.output_size()] {
                    let mut expected = vec![0; length];
                    pbkdf2_block(&prf, &salted, iterations, 3, &mut expected);
                    for batch in [1, 255, 256] {
                        let mut u = vec![0; prf.output_size()];
                        let mut first = salted.clone();
                        first.update(&3u32.to_be_bytes());
                        first.finish(&mut u);
                        let mut output = u[..length].to_vec();
                        let mut remaining = iterations - 1;
                        while remaining > 0 {
                            let count = remaining.min(batch);
                            pbkdf2_rounds(&prf, count, &mut u, &mut output);
                            remaining -= count;
                        }
                        assert_eq!(output, expected, "{algorithm}/{iterations}/{length}/{batch}");
                    }
                }
            }
        }
    }
}
