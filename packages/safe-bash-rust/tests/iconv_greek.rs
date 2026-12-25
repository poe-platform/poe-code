use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, ExecutionBudget, MemoryVfs, Shell, ShellLimits,
    ShellOptions,
};
use std::sync::Arc;

fn shell(input: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn iconv_converts_greek_with_exact_native_bytes() {
    // Omega pairs recorded with Debian glibc 2.42 iconv.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "ISO-8859-7",
            b"\xce\xa9".as_slice(),
            b"\xd9".as_slice(),
        ),
        ("ISO-8859-7", "UTF-8", b"\xd9", b"\xce\xa9"),
        ("ISO-8859-7", "UTF-16LE", b"\xd9", b"\xa9\x03"),
        ("ISO-8859-7", "UTF-16", b"\xd9", b"\xff\xfe\xa9\x03"),
        ("UTF-16BE", "ISO-8859-7", b"\x03\xa9", b"\xd9"),
        ("ASCII", "ISO-8859-7", b"A\0\n", b"A\0\n"),
        ("ISO-8859-7", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-7", "UTF-8", b"", b""),
    ] {
        let mut shell = shell(input);
        for output in ["", "-o converted"] {
            let result = shell
                .exec(&format!("iconv -f {from} -t {to} {output} input"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{from} -> {to}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let stdout = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat converted").unwrap().stdout
            };
            assert_eq!(stream_string_to_bytes(&stdout), expected, "{from} -> {to}");
        }
    }
}

#[test]
fn iconv_greek_preserves_transliteration_and_binary_pipelines() {
    let mut shell = shell("Ω¼".as_bytes());
    for (command, expected) in [
        (
            "LC_ALL=C iconv -f UTF-8 -t ISO-8859-7//TRANSLIT input",
            b"\xd9 1/4 ".as_slice(),
        ),
        (
            "printf '\\331' | iconv -f ISO-8859-7 -t UTF-8",
            "Ω".as_bytes(),
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_greek_maps_all_defined_bytes_and_lists_aliases() {
    let bytes: Vec<u8> = (0..=255)
        .filter(|b| ![0xae, 0xd2, 0xff].contains(b))
        .collect();
    // ISO-8859-7:2003: 00..9f are unchanged; ae, d2 and ff are undefined.
    let unicode = (0..=0x9f).map(char::from).collect::<String>()
        + "\u{a0}‘’£€₯¦§¨©ͺ«¬\u{ad}―°±²³΄΅Ά·ΈΉΊ»Ό½ΎΏΐΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΪΫάέήίΰαβγδεζηθικλμνξοπρςστυφχψωϊϋόύώ";
    let mut decoder = shell(&bytes);
    let mut encoder = shell(unicode.as_bytes());
    let listed = decoder.exec("iconv -l").unwrap();
    for alias in ["ISO-8859-7", "ISO8859-7"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//")),
            "{listed:?}"
        );
        let result = decoder
            .exec(&format!(
                "iconv -f {} -t UTF-8 input",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, unicode);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let result = encoder
            .exec(&format!("iconv -f UTF-8 -t {alias} input"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), bytes);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_greek_rejects_undefined_bytes_and_unrepresentable_text() {
    for (from, to, input, expected, diagnostic) in [
        (
            "ISO-8859-7",
            "UTF-8",
            b"A\xaeB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-7",
            "UTF-8",
            b"A\xd2B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-7",
            "UTF-8",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-7",
            "ISO-8859-7",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-7",
            "ASCII",
            b"A\xd9B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-7",
            "ISO-8859-1",
            b"A\xd9B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-7",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-7",
            b"A\xce",
            b"A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "UTF-8",
            "ISO-8859-7",
            "Ωé".as_bytes(),
            b"\xd9",
            "illegal input sequence at position 2",
        ),
        (
            "UTF-8",
            "ISO-8859-7",
            "A😀".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        ("ISO-8859-7", "UTF-8//IGNORE", b"A\xae\xd2\xffB", b"AB", ""),
        (
            "UTF-8",
            "ISO-8859-7//IGNORE",
            "AéΩ".as_bytes(),
            b"A\xd9",
            "",
        ),
    ] {
        let result = shell(input)
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{from} -> {to}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        let stderr = if diagnostic.is_empty() {
            String::new()
        } else {
            format!("iconv: {diagnostic}\n")
        };
        assert_eq!(result.stderr, stderr);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_greek_respects_limits_and_cancellation() {
    let mut shell = shell(&[0xd9; 64]);
    let command = "iconv -f ISO-8859-7 -t UTF-8 input";
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 32,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 64,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 32,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec(command).unwrap().stdout, "Ω".repeat(64));
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(command, ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}

#[test]
fn iconv_releases_conversion_memory_without_releasing_the_callers_reservation() {
    let fs = MemoryVfs::new().fuse();
    for (maximum, expected_code) in [(640, 1), (1024, 0)] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: maximum,
                ..Default::default()
            },
            None,
        );
        budget.alloc_guard.try_reserve(512).unwrap();
        let result = safe_bash_rust::commands::coreutils::try_run_coreutil(
            "iconv",
            &[
                "-f".into(),
                "UTF-8".into(),
                "-t".into(),
                "ISO-8859-7".into(),
            ],
            &"Ω".repeat(32),
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, expected_code, "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 512);
        if expected_code == 0 {
            assert_eq!(stream_string_to_bytes(&result.stdout), [0xd9; 32]);
            assert_eq!(result.stderr, "");
        } else {
            assert!(
                result.stderr.contains("Memory budget exceeded"),
                "{result:?}"
            );
            assert!(budget.check_exceeded().is_err());
        }
    }
}
