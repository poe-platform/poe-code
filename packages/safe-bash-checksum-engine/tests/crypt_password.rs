use safe_bash_checksum_engine::CryptPassword;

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
        ("6", 5000, "r6qPcj2UeIkfklWHvleGJk8OKTInFYR/fxyuwcC656IWiZBpIFZ9.hMRG2ZQnnyMFrKOe461f9iT9Ljn0wJ5l."),
    ] {
        let mut state = CryptPassword::new(mode, b"", b"salt").unwrap();
        state.rounds(rounds);
        assert_eq!(state.encoded(), expected);
    }
}
