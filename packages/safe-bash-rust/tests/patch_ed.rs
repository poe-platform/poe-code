use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(original: &[u8], script: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [(b"/target".as_slice(), original), (b"/script", script)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

// Recorded GNU patch 2.7.6 results, also covered by the TypeScript ed suite.
// No external editor or reference executable is used by these tests.
#[test]
fn ed_replacement_accepts_short_long_grouped_and_detected_formats() {
    for option in ["-e", "--ed", "-se", "", "-R"] {
        let (mut shell, fs) = fixture(b"head\nold\ntail\n", b"2c\nnew\n.\n");
        let result = shell
            .exec(&format!("patch --batch {option} target <script"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
            b"head\nnew\ntail\n"
        );
    }
}

#[test]
fn ed_applies_insertions_deletions_ranges_and_quoted_dots() {
    for (original, script, expected) in [
        (
            "head\nold\ntail\n",
            "1a\nnew\n.\n",
            "head\nnew\nold\ntail\n",
        ),
        ("head\nold\ntail\n", "2d\n", "head\ntail\n"),
        (
            "one\ntwo\nthree\nfour\n",
            "4d\n2,3c\nTWO\n.\n0a\nzero\n.\n",
            "zero\none\nTWO\n",
        ),
        (
            "one\ntwo\nthree\n",
            "2c\n..\n.\ns/.//\na\nMORE\n.\n",
            "one\n.\nMORE\nthree\n",
        ),
        ("", "0a\nnew\n.\n", "new\n"),
        ("one\n", "1d\n", ""),
        ("one\ntwo\nthree\n", "1,2d\n", "three\n"),
        ("one\ntwo", "2d\n", "one\n"),
        ("old\n", "1c\n..\n.\n", "..\n"),
    ] {
        let (mut shell, fs) = fixture(original.as_bytes(), script.as_bytes());
        let result = shell.exec("patch --batch -s -e target <script").unwrap();
        assert_eq!(result.exit_code, 0, "{script:?}: {result:?}");
        assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
            expected.as_bytes(),
            "{script:?}"
        );
    }
}

#[test]
fn malformed_ed_scripts_preserve_the_entire_namespace() {
    for script in [
        "0c\nnew\n.\n",
        "2,1d\n",
        "4d\n",
        "1c\nnew\n",
        "1c\nnew\n.\n!touch other\n",
        "1c\nnew\n.\n9d\n",
        "1c\nnew\n.\nw other\n",
        "1s/old/new/\n",
        "18446744073709551616d\n",
        "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n",
    ] {
        for options in ["", "--atomic -b", "-o output"] {
            let (mut shell, fs) = fixture(b"old\n\0\xff", script.as_bytes());
            shell.exec("printf sentinel >output").unwrap();
            let before = fs.export_entries().unwrap();
            let result = shell
                .exec(&format!("patch -e {options} target <script"))
                .unwrap();
            assert_eq!(result.exit_code, 2, "{script:?} {options}: {result:?}");
            assert_eq!(fs.export_entries().unwrap(), before, "{script:?} {options}");
        }
    }
}

#[test]
fn ed_preserves_raw_bytes_backups_and_output_routing() {
    let original = b"old\n\0\xff\r\ntail";
    let expected = b"\x80\0\n\0\xff\r\ntail";
    for options in ["", "--atomic", "-b", "-o output", "-o - >output"] {
        let (mut shell, fs) = fixture(original, b"1c\n\x80\0\n.\n");
        let result = shell
            .exec(&format!("patch --ed {options} target <script"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        let target = if options.starts_with("-o") {
            b"/output".as_slice()
        } else {
            b"/target"
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), target, &Default::default())).unwrap(),
            expected
        );
        if options.starts_with("-o") || options == "-b" {
            let source = if options == "-b" {
                b"/target.orig".as_slice()
            } else {
                b"/target"
            };
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), source, &Default::default())).unwrap(),
                original
            );
        }
    }
}

#[test]
fn ed_index_header_and_patch_input_file_use_the_virtual_filesystem() {
    let (mut shell, fs) = fixture(b"old\n", b"Index: target\n1c\nnew\n.\n");
    let result = shell.exec("patch --ed -i script -o output").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
        b"new\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
        b"old\n"
    );
}

#[test]
fn ed_publication_preserves_permissions_and_open_reader_bytes() {
    let (mut shell, _) = fixture(b"old\n", b"1c\nnew\n.\n");
    shell.exec("chmod 751 target").unwrap();
    let result = shell.exec("exec 3<target; patch -e target <script; status=$?; cat <&3; exec 3<&-; cat target; stat -c %a target; exit $status").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "old\nnew\n751\n");
    assert_eq!(result.stderr, "");
}
