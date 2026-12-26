use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn text_export_honors_locale_encoding() {
    // Recorded LibreOffice 24.2.7 bytes; use its Latin-1 default on all runtimes.
    // A single paragraph keeps this independent of RTF paragraph spacing.
    for (source, unicode, latin) in [
        (br"{\rtf1\ansi Hello from LibreOffice.}".as_slice(), "Hello from LibreOffice.\n", b"Hello from LibreOffice.\n".as_slice()),
        (br"{\rtf1\ansi\ansicpg1252 caf\'e9 \u937? \u8212? \u8220?quote\u8221?.}".as_slice(), "café Ω — “quote”.\n", b"caf\xe9 ? - \"quote\".\n".as_slice()),
        (br"{\rtf1\ansi\ansicpg1252 \'e9\'a9\'ff \u8208?\u8209?\u8211?\u8212?\u8216?\u8217?\u8220?\u8221? \u8230?\u8722?\u8364?\u20013?}".as_slice(), "é©ÿ ‐‑–—‘’“” …−€中\n", b"\xe9\xa9\xff ----''\"\" ????\n".as_slice()),
    ] {
        for (env, filter, bom) in [
            ("LC_ALL=C", "txt:Text", false),
            ("LC_ALL=C.UTF-8", "txt:Text", true),
            ("LC_ALL=C.UTF-8 LC_CTYPE=C LANG=C", "txt:Text", true),
            ("LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8", "txt:Text", false),
            ("LC_ALL= LC_CTYPE=C LANG=C.UTF-8", "txt:Text", false),
            ("LANG=C", "txt:Text", false),
            ("LC_ALL=POSIX", "txt:Text", false),
            ("LC_ALL=C", "txt:Text:UTF8,LF", true),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/sample.rtf",
                source,
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!(
                    "{env} soffice --headless --convert-to {filter} sample.rtf"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/sample.txt",
                &Default::default(),
            ))
            .unwrap();
            let expected = if bom { format!("\u{feff}{unicode}").into_bytes() } else { latin.to_vec() };
            assert_eq!(output, expected, "{env} {filter}");
        }
    }
}
