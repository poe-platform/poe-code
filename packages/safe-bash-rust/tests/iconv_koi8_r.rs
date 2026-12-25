use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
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
fn iconv_koi8_r_converts_exact_bytes_natively() {
    // The Я pairs are recorded Debian glibc 2.42 iconv results.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "KOI8-R",
            b"\xd0\xaf".as_slice(),
            b"\xf1".as_slice(),
        ),
        ("KOI8-R", "UTF-8", b"\xf1", b"\xd0\xaf"),
        ("KOI8-R", "UTF-16LE", b"\xf1", b"\x2f\x04"),
        ("UTF-16BE", "KOI8-R", b"\x04\x2f", b"\xf1"),
        ("ASCII", "KOI8-R", b"A\0\n", b"A\0\n"),
        ("KOI8-R", "ASCII", b"A\0\n", b"A\0\n"),
        ("KOI8-R", "UTF-8", b"", b""),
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
fn iconv_koi8_r_maps_every_byte_and_lists_encoding() {
    let bytes: Vec<u8> = (0..=255).collect();
    // KOI8-R preserves ASCII; this literal records the upper half of RFC 1489.
    let unicode = (0..=0x7f).map(char::from).collect::<String>()
        + "─│┌┐└┘├┤┬┴┼▀▄█▌▐░▒▓⌠■∙√≈≤≥\u{a0}⌡°²·÷═║╒ё╓╔╕╖╗╘╙╚╛╜╝╞╟╠╡Ё╢╣╤╥╦╧╨╩╪╫╬©юабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ";
    let mut decoder = shell(&bytes);
    let result = decoder.exec("iconv -f koi8-r -t UTF-8 input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, unicode);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let result = shell(unicode.as_bytes())
        .exec("iconv -f UTF-8 -t KOI8-R input")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(stream_string_to_bytes(&result.stdout), bytes);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let listed = decoder.exec("iconv -l").unwrap();
    assert!(listed.stdout.lines().any(|line| line == "KOI8-R//"));
    let piped = decoder
        .exec("printf '\\361' | iconv -f KOI8-R -t UTF-8")
        .unwrap();
    assert_eq!(piped.exit_code, 0, "{piped:?}");
    assert_eq!(piped.stdout, "Я");
    assert!(!piped.used_typescript_bridge);
}

#[test]
fn iconv_koi8_r_rejects_invalid_or_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "UTF-8",
            "KOI8-R",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "KOI8-R",
            b"A\xd0",
            b"A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "UTF-8",
            "KOI8-R",
            "Я😀".as_bytes(),
            b"\xf1",
            "illegal input sequence at position 2",
        ),
        (
            "KOI8-R",
            "ASCII",
            b"A\xf1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "KOI8-R//IGNORE", "A€Я".as_bytes(), b"A\xf1", ""),
        ("UTF-8", "KOI8-R//IGNORE", b"A\xffB", b"AB", ""),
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
fn iconv_koi8_r_respects_limits_and_cancellation() {
    let mut shell = shell(&[0xf1; 64]);
    let command = "iconv -f KOI8-R -t UTF-8 input";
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
    ] {
        shell.set_limits(limits);
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(command, ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
