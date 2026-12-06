use safe_bash_checksum_engine::CryptPassword;

#[test]
fn formatted_password_hashes_preserve_native_salt_bytes_and_rounds() {
    let decode = |value: &str| {
        (0..value.len())
            .step_by(2)
            .map(|offset| u8::from_str_radix(&value[offset..offset + 2], 16).unwrap())
            .collect::<Vec<_>>()
    };
    for line in include_str!("fixtures/crypt-formatted.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let salt = decode(fields[1]);
        let expected = decode(fields[2]);
        for batch in [256, usize::MAX] {
            let mut hash =
                CryptPassword::from_salt(fields[0], b"password", &salt, 1_000_000).unwrap();
            while hash.advance(batch) != 0 {}
            assert_eq!(hash.formatted(), expected, "{line}");
        }
    }
}

#[test]
fn formatted_password_hashes_admit_rounds_before_hashing() {
    for salt in [
        b"rounds=1000001$salt".as_slice(),
        b"rounds=-1$salt",
        b"rounds=99999999999999999999999999999999$salt",
    ] {
        assert!(
            matches!(CryptPassword::from_salt("6", b"password", salt, 1_000_000), Err(error) if error == "password hash exceeds maximum iterations")
        );
    }
    for salt in [
        b"rounds=+0x1$salt".as_slice(),
        b"rounds=1000 $salt",
        b"rounds=1000",
        b"rounds=+$salt",
        b"rounds= $salt",
    ] {
        assert!(
            matches!(CryptPassword::from_salt("5", b"password", salt, 1_000_000), Err(error) if error == "invalid crypt rounds")
        );
    }
    assert!(CryptPassword::from_salt("1", b"password", b"salt", 999).is_err());
    assert!(CryptPassword::from_salt("5", b"password", b"salt", 4999).is_err());
}

#[test]
fn crypt_formats_match_openssl_and_resume_across_round_boundaries() {
    for (mode, rounds, expected) in [
        ("1", 1000, "qJH7.N4xYta3aEG/dfqo/0"),
        ("apr1", 1000, "Xxd1irWT9ycqoYxGFn4cb."),
        ("5", 5000, "Gcm6FsVtF/Qa77ZKD.iwsJlCVPY0XSMgLJL0Hnww/c1"),
        (
            "6",
            5000,
            "IxDD3jeSOb5eB1CX5LBsqZFVkJdido3OUILO5Ifz5iwMuTS4XMS130MTSuDDl3aCI6WouIL9AjRbLCelDCy.g.",
        ),
    ] {
        for batch in [1, 256, rounds] {
            let mut state = CryptPassword::new(mode, b"password", b"salt").unwrap();
            let mut remaining = rounds;
            while remaining > 0 {
                let count = remaining.min(batch);
                state.rounds(count);
                remaining -= count;
            }
            assert_eq!(state.encoded(), expected, "{mode}/{batch}");
        }
    }
}

#[test]
fn empty_passwords_match_libcrypt_vectors() {
    for (mode, rounds, expected) in [
        ("1", 1000, "UsdFqFVB.FsuinRDK5eE.."),
        ("5", 5000, "HrcUzzoef72uxM/YhTU5BAi419Fblqlq//zyM.rIOG0"),
        (
            "6",
            5000,
            "r6qPcj2UeIkfklWHvleGJk8OKTInFYR/fxyuwcC656IWiZBpIFZ9.hMRG2ZQnnyMFrKOe461f9iT9Ljn0wJ5l.",
        ),
    ] {
        let mut state = CryptPassword::new(mode, b"", b"salt").unwrap();
        state.rounds(rounds);
        assert_eq!(state.encoded(), expected);
    }
}
