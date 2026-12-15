use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/integer-crop.pdf");

fn extract(flags: &str, exit_code: i32, expected: &[u8]) {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/out.txt",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let entries = read_fuse_directory(&fuse, b"/", &Default::default()).unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("pdftotext -f 2 -l 2 {flags} /input.pdf /out.txt"))
        .unwrap();
    assert_eq!(result.exit_code, exit_code, "{flags}: {}", result.stderr);
    assert!(result.stdout.is_empty(), "{flags}");
    assert_eq!(result.stderr.is_empty(), exit_code == 0, "{flags}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap(),
        expected,
        "{flags}"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
        INPUT
    );
    assert_eq!(
        read_fuse_directory(&fuse, b"/", &Default::default()).unwrap(),
        entries
    );
}

#[test]
fn rejects_malformed_integer_crop_tokens_before_changing_files() {
    for flag in ["-x", "-y", "-W", "-H"] {
        for token in [
            "1.5",
            "1.0",
            "1oops",
            "1e2",
            "0x10",
            "NaN",
            "Infinity",
            "-Infinity",
            "",
            "+",
            "-",
            " 1",
            "1 ",
        ] {
            extract(&format!("-W 100 -H 50 {flag} '{token}'"), 99, b"KEEP");
        }
    }
}

#[test]
fn preserves_integer_crop_geometry() {
    // Recorded Poppler output for the second page's upper label.
    for origin in ["0", "1", "+1", "-1"] {
        extract(
            &format!("-x {origin} -y {origin} -W +100 -H 50"),
            0,
            b"TOP_TWO\n\n\x0c",
        );
    }
    for size in ["0", "-1"] {
        extract(
            &format!("-x 0 -y 0 -W {size} -H {size}"),
            0,
            b"TOP_TWO\n\nLOW_TWO\n\n\x0c",
        );
    }
}

#[test]
fn preserves_fractional_resolution() {
    extract("-r 72.5 -W 100 -H 50", 0, b"TOP_TWO\n\n\x0c");
}
