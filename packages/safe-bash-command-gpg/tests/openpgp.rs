use safe_bash_command_gpg::{certify, read_certificate, sign, verify_message};

fn decode(value: &str) -> Vec<u8> {
    value
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn packets_preserve_portable_bytes_and_verified_metadata() {
    for line in include_str!("openpgp.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let parts: Vec<_> = line.split_whitespace().collect();
        let uid = String::from_utf8(decode(parts[0])).unwrap();
        let time = parts[1].parse::<u32>().unwrap();
        let seed: [u8; 32] = decode(parts[2]).try_into().unwrap();
        let public: [u8; 32] = decode(parts[3]).try_into().unwrap();
        let fp = decode(parts[4]);
        let bytes = decode(parts[5]);
        let payload = decode(parts[6]);
        let signature = decode(parts[7]);
        let generated = certify(&uid, &public, &seed, time);
        assert_eq!(generated.0.as_slice(), fp);
        assert_eq!(generated.1, bytes);
        let mut rest = bytes.as_slice();
        let cert = read_certificate(&mut rest).unwrap();
        assert!(rest.is_empty());
        assert_eq!(cert.uid, uid);
        assert_eq!(cert.public, public);
        assert_eq!(cert.fingerprint.as_slice(), fp);
        assert_eq!(cert.bytes, bytes);
        assert_eq!(
            (cert.created, cert.certified, cert.expires),
            (time, time, None)
        );
        assert_eq!(
            sign(0, &cert.fingerprint, time + 1, &seed, |hash| hash
                .update(&payload)),
            signature
        );
        let verified = verify_message(&signature, &cert.fingerprint, &public, |hash| {
            hash.update(&payload)
        })
        .unwrap();
        assert_eq!((verified.time, verified.hash), (time + 1, 8));
        assert!(
            verify_message(&signature, &cert.fingerprint, &public, |hash| hash
                .update(b"tampered"))
            .is_none()
        );
        for end in 0..bytes.len() {
            assert!(
                read_certificate(&mut &bytes[..end]).is_none(),
                "certificate prefix {end}"
            );
        }
        for end in 0..signature.len() {
            assert!(
                verify_message(&signature[..end], &cert.fingerprint, &public, |hash| hash
                    .update(&payload))
                .is_none(),
                "signature prefix {end}"
            );
        }
        let mut altered = bytes.clone();
        *altered.last_mut().unwrap() ^= 1;
        assert!(read_certificate(&mut altered.as_slice()).is_none());
    }
}
