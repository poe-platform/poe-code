use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn text_export_honors_locale_encoding() {
    // Recorded LibreOffice 24.2.7 / LibreOfficeDev 27.2 ASCII output.
    // A single paragraph keeps this independent of RTF paragraph spacing.
    for (env, filter, bom) in [
        ("LC_ALL=C", "txt:Text", false),
        ("LC_ALL=C.UTF-8", "txt:Text", true),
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
            br"{\rtf1\ansi Hello from LibreOffice.}",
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
        let expected = format!(
            "{}Hello from LibreOffice.\n",
            if bom { "\u{feff}" } else { "" }
        );
        assert_eq!(output, expected.as_bytes(), "{env}");
    }
}
