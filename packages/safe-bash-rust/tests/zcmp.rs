use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// GNU gzip 1.12 / cmp 3.8 expectations. The stored gzip member contains
// newlines, NUL, and invalid UTF-8; tests never invoke a host comparator.
const PLAIN: &[u8] = b"hello\n\0\x80\xff\n";
const GZIP: &[u8] =
    b"\x1f\x8b\x08\0\0\0\0\0\0\xff\x01\x0a\0\xf5\xffhello\n\0\x80\xff\n\xbe\xd1\xca\xdd\x0a\0\0\0";

fn shell(files: &[(&str, &[u8])]) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    for (name, bytes) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, sh)
}

#[test]
fn zcmp_native_dispatch_and_recorded_binary_comparisons() {
    let (_, mut sh) = shell(&[
        ("/a", PLAIN),
        ("/b", PLAIN),
        ("/c", b"hello\n\0\x81\xff\n"),
        ("/a.gz", GZIP),
        ("/b.gz", GZIP),
    ]);
    for (command, code, stdout) in [
        ("command -v zcmp", 0, "zcmp\n"),
        ("zcmp a b", 0, ""),
        ("zcmp a.gz b", 0, ""),
        ("zcmp a b.gz", 0, ""),
        ("zcmp a.gz b.gz", 0, ""),
        ("zcmp a.gz", 0, ""),
        ("zcmp a c", 1, "a c differ: char 8, line 2\n"),
        ("zcmp a.gz c", 1, "- c differ: char 8, line 2\n"),
        ("zcmp -s a.gz c", 1, ""),
        ("zcmp -n 7 a.gz c", 0, ""),
        ("zcmp -i 8 a.gz c", 0, ""),
        ("zcmp -l a.gz c", 1, " 8 200 201\n"),
        ("zcmp a - < b.gz", 0, ""),
        ("zcmp - b < a.gz", 0, ""),
        ("zcmp - - < a.gz", 0, ""),
        ("cat a.gz | zcmp - b", 0, ""),
    ] {
        let result = sh.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(
            (
                result.exit_code,
                stream_string_to_bytes(&result.stdout),
                result.stderr
            ),
            (code, stdout.as_bytes().to_vec(), String::new()),
            "{command}"
        );
    }
}

#[test]
fn zcmp_selects_decoding_by_name_and_keeps_inputs_unchanged() {
    let files = [
        ("/a", PLAIN),
        ("/a.gz", GZIP),
        ("/a.bin", GZIP),
        ("/a.GZ", GZIP),
        ("/a.gz-backup", GZIP),
        ("/plain.gz", PLAIN),
    ];
    let (fs, mut sh) = shell(&files);
    for (command, code) in [
        ("zcmp -s a.bin a", 1),
        ("zcmp -s a.GZ a", 1),
        ("zcmp a.gz-backup a", 0),
        ("zcmp plain.gz a", 0),
        ("zcmp -s a.bin a.GZ", 0),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (code, String::new(), String::new()),
            "{command}"
        );
    }
    for (name, expected) in files {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                name.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            expected
        );
    }
}

#[test]
fn zcmp_obeys_cancellation_and_virtual_filesystem_authority() {
    let (fs, mut sh) = shell(&[("/a", PLAIN)]);
    let result = sh.exec("zcmp /etc/passwd a").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("ENOENT"), "{result:?}");
    let budget = safe_bash_rust::ExecutionBudget::new(Default::default(), None);
    budget.cancel_token.cancel();
    let result = safe_bash_rust::commands::text::try_run_text_command(
        "zcmp",
        &["a".into(), "a".into()],
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("cancelled"));
}
