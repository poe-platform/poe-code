use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn unsupported_conversions_fail_before_displaying_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for format in [
        r#"1/4 "%a\n""#,
        r#"1/8 "%a\n""#,
        r#"1/4 "%q""#,
        r#"1/4 "%A""#,
        r#"1/4 "%F""#,
        r#"1/4 "%n""#,
        r#"1/4 "%ld""#,
        r#"1/4 "%*x""#,
        r#"1/4 "%_q""#,
        r#"1/4 "%_au""#,
        r#"1/4 "%_AX""#,
        r#"1/4 "%""#,
        r#"1/4 "%_""#,
        r#"1/4 "%_a""#,
        r#"1/4 "%08.2q""#,
    ] {
        for input in [r"\000\000\000\000\000\000\370\077", ""] {
            let result = shell
                .exec(&format!(
                    "printf '{input}' | hexdump -e '1/1 \"%02x\"' -e '{format}'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{format}: {result:?}");
            assert_eq!(result.stdout, "", "{format}: {result:?}");
            assert_eq!(result.stderr, format!("hexdump: bad format: {format}\n"));
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell.exec(r#"printf abcd | hd -e '1/4 "%q"'"#).unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "hd: bad format: 1/4 \"%q\"\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn supported_conversion_codes_preserve_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (format, expected) in [
        (r#"1/1 "%d""#, "65"),
        (r#"1/1 "%i""#, "65"),
        (r#"1/1 "%o""#, "101"),
        (r#"1/1 "%u""#, "65"),
        (r#"1/1 "%x""#, "41"),
        (r#"1/1 "%X""#, "41"),
        (r#"1/1 "%c""#, "A"),
        (r#"1/1 "%s""#, "A"),
        (r#"1/1 "%_c""#, "A"),
        (r#"1/1 "%_p""#, "A"),
        (r#"1/1 "%_u""#, "A"),
        (r#""%_ad:" 1/1 "%c""#, "0:A"),
        (r#""%_ao:" 1/1 "%c""#, "0:A"),
        (r#""%_ax:" 1/1 "%c""#, "0:A"),
        (r#"1/1 "%c" "%_Ad""#, "A1"),
        (r#"1/1 "%c" "%_Ao""#, "A1"),
        (r#"1/1 "%c" "%_Ax""#, "A1"),
        (r#"1/1 "%%a:%c:%%q""#, "%a:A:%q"),
        (r#"1/1 "%#04x""#, "0x41"),
    ] {
        let result = shell
            .exec(&format!("printf A | hexdump -e '{format}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{format}"
        );
        assert!(!result.used_typescript_bridge);
    }
    // Floating-point rendering has its own focused suite; check admission here.
    for code in ["e", "E", "f", "g", "G"] {
        let result = shell
            .exec(&format!("hexdump -e '1/4 \"%{code}\"'"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{code}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn custom_conversions_preserve_stream_output_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    let command = r#"hexdump -e '1/1 "%02x"'"#;
    let result = shell
        .exec_with_stream(command, [Ok(vec![0]), Ok(vec![1])].into_iter())
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "0001", "")
    );
    assert!(!result.used_typescript_bridge);
    let error = shell
        .exec_with_stream(command, [Ok(vec![0]), Ok(vec![1, 2])].into_iter())
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
