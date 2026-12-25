use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn iconv_ignores_source_modifiers_without_enabling_target_options() {
    // The first two byte pairs record Debian glibc 2.42 iconv results.
    // Neighboring controls retain strict conversion and independent target options.
    for (from, to, input, expected, status, diagnostic) in [
        (
            "UTF-8//IGNORE",
            "ASCII",
            b"A".as_slice(),
            b"A".as_slice(),
            0,
            "",
        ),
        ("UTF-8//TRANSLIT", "ASCII", b"A", b"A", 0, ""),
        ("utf8//ignore//translit", "ASCII", b"A\0B", b"A\0B", 0, ""),
        ("ASCII//", "UTF-8", b"A\0B", b"A\0B", 0, ""),
        ("LATIN1//IGNORED", "UTF-8", b"\xe9", b"\xc3\xa9", 0, ""),
        ("UTF-8//IGNORE", "LATIN1", b"\xc3\xa9", b"\xe9", 0, ""),
        (
            "UTF-8//IGNORE",
            "ASCII",
            b"A\xffB",
            b"A",
            1,
            "iconv: illegal input sequence at position 1\n",
        ),
        (
            "UTF-8//TRANSLIT",
            "ASCII",
            b"A\xc3\xa9B",
            b"A",
            1,
            "iconv: illegal input sequence at position 1\n",
        ),
        (
            "UTF-8//IGNORE//TRANSLIT",
            "ASCII",
            b"A\xc3\xa9B",
            b"A",
            1,
            "iconv: illegal input sequence at position 1\n",
        ),
        (
            "UTF-8//IGNORE",
            "ASCII",
            b"A\xc3",
            b"A",
            1,
            "iconv: incomplete character or shift sequence at end of buffer\n",
        ),
        (
            "ASCII//IGNORE",
            "UTF-8",
            b"A\xffB",
            b"A",
            1,
            "iconv: illegal input sequence at position 1\n",
        ),
        (
            "UTF-8//TRANSLIT",
            "ASCII//IGNORE",
            b"A\xc3\xa9B",
            b"AB",
            1,
            "",
        ),
        (
            "UTF-8//IGNORE",
            "ASCII//TRANSLIT",
            b"A\xc3\xa9B",
            b"A?B",
            0,
            "",
        ),
        (
            "UNKNOWN//IGNORE",
            "ASCII",
            b"A",
            b"",
            1,
            "iconv: unsupported encoding: UNKNOWN\n",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, status, "{from} -> {to}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{from} -> {to}"
        );
        assert_eq!(result.stderr, diagnostic, "{from} -> {to}");
        assert!(!result.used_typescript_bridge);
    }
}
