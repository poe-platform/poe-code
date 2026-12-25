use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn compare(options: &str, old: &[u8], new: &[u8], expected: &[u8], status: i32) {
    let fs = MemoryVfs::new();
    for (name, bytes) in [("/old", old), ("/new", new)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(&format!("wdiff {options} old new")).unwrap();
    assert_eq!(result.exit_code, status, "{options}: {result:?}");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        expected,
        "{options}"
    );
    assert_eq!(result.stderr, "", "{options}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn printer_and_less_options_overstrike_changed_words() {
    // Retained GNU wdiff 1.2.2 option-p/l/printer/less-mode references, LC_ALL=C.
    for options in [
        "-p",
        "--printer",
        "-l",
        "--less-mode",
        "-pl",
        "-lp",
        "-l -p",
        "-pa",
        "--auto-pager --less-mode",
    ] {
        compare(
            options,
            b"a old z\n",
            b"a new z\n",
            b"a _\x08o_\x08l_\x08d n\x08ne\x08ew\x08w z\n",
            1,
        );
    }
}

#[test]
fn less_overstrikes_internal_whitespace_except_newlines() {
    // Retained GNU wdiff 1.2.2 less-whitespace reference.
    compare(
        "-l",
        b"_ a\nb",
        b"x y\nz",
        b"__\x08 _\x08a\n_\x08bx\x08x \x08 y\x08y\nz\x08z",
        1,
    );
    // Additional recorded GNU results: preserve leading/trailing whitespace;
    // printer leaves separators alone, less overstrikes all but LF.
    let old = b" \ta \t\r\x0b\x0c\nb_ \n";
    let new = b"\nx \t\r\x0b\x0c\ny_\t\n";
    compare(
        "-p",
        old,
        new,
        b" \t_\x08a \t\r\x0b\x0c\n_\x08b_\nx\x08x \t\r\x0b\x0c\ny\x08y_\x08_\t\n",
        1,
    );
    compare("-l", old, new, b" \t_\x08a_\x08 _\x08\t_\x08\r_\x08\x0b_\x08\x0c\n_\x08b_\nx\x08x \x08 \t\x08\t\r\x08\r\x0b\x08\x0b\x0c\x08\x0c\ny\x08y_\x08_\t\n", 1);
}

#[test]
fn overstrike_preserves_explicit_markers_in_either_option_order() {
    for options in [
        "-p -w '<' -x '>' -y '[' -z ']'",
        "-w '<' -x '>' -y '[' -z ']' --printer",
        "'-pw<' '-x>' '-y[' '-z]'",
    ] {
        compare(
            options,
            b"_ a\nb",
            b"x y\nz",
            b"<_ _\x08a\n_\x08b>[x\x08x y\x08y\nz\x08z]",
            1,
        );
    }
}

#[test]
fn overstrike_handles_insertions_deletions_and_equal_words() {
    compare("-p", b"a z", b"a x z", b"a x\x08x z", 1);
    compare("-l", b"a x z", b"a z", b"a _\x08x z", 1);
    compare("-l", b"a  b\n", b"a\tb ", b"a\tb ", 0);
    compare("-p", b"", b"", b"", 0);
}

#[test]
fn overstrike_operates_on_bytes_including_utf8() {
    compare(
        "-p",
        b"a \xff\xc3\xa9 z\n",
        b"a \xfe\xc3\xb1 z\n",
        b"a _\x08\xff_\x08\xc3_\x08\xa9 \xfe\x08\xfe\xc3\x08\xc3\xb1\x08\xb1 z\n",
        1,
    );
}

#[test]
fn overstrike_respects_output_selection_and_line_markers() {
    compare(
        "-p1",
        b"a old z\n",
        b"a new z\n",
        b"a n\x08ne\x08ew\x08w z\n",
        1,
    );
    compare("-l23", b"a old z\n", b"a new z\n", b"\n======================================================================\n old\n======================================================================\n", 1);
    compare("-pl123", b"a old z\n", b"a new z\n", b"", 1);
    compare(
        "-ln -w '<' -x '>' -y '[' -z ']'",
        b"_ a\nb",
        b"x y\nz",
        b"<__\x08 _\x08a>\n<_\x08b>[x\x08x \x08 y\x08y]\n[z\x08z]",
        1,
    );
}

#[test]
fn overstrike_flags_reject_attached_values() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in ["--printer=yes", "--less-mode=", "-p?", "-l?"] {
        let result = shell.exec(&format!("wdiff {option} old new")).unwrap();
        assert_eq!(result.exit_code, 2, "{option}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("wdiff:"));
        assert!(!result.used_typescript_bridge);
    }
}
