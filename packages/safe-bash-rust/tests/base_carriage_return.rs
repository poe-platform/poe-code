use safe_bash_rust::Shell;

#[test]
fn base_decoders_only_ignore_carriage_returns_with_ignore_garbage() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, encoded, expected) in [
        ("base64", "QQ==", "A"),
        ("base32", "IE======", "A"),
        ("basenc --base64", "QQ==", "A"),
        ("basenc --base64url", "QQ==", "A"),
        ("basenc --base32", "IE======", "A"),
        ("basenc --base32hex", "84======", "A"),
        ("basenc --base16", "41", "A"),
        ("basenc --base2msbf", "01000001", "A"),
        ("basenc --base2lsbf", "10000010", "A"),
        ("basenc --z85", "00000", "\0\0\0\0"),
    ] {
        for (suffix, flags, status) in [("\r", "-d", 1), ("\r", "-di", 0), ("\n", "-d", 0)] {
            let result = shell
                .exec(&format!(
                    "printf '%s' '{encoded}{suffix}' | {command} {flags}"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code, status,
                "{command} {flags} {suffix:?}: {result:?}"
            );
            assert_eq!(result.stdout, expected);
            assert_eq!(
                result.stderr,
                if status == 0 {
                    String::new()
                } else {
                    format!(
                        "{}: invalid input\n",
                        command.split_whitespace().next().unwrap()
                    )
                }
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
