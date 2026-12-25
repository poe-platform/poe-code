use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn assert_fold(locale: &str, options: &str, inputs: &[&[u8]], expected: &[u8]) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut files = String::new();
    for (index, input) in inputs.iter().enumerate() {
        let path = format!("/input{index}");
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path.as_bytes(),
            input,
            &Default::default(),
        ))
        .unwrap();
        files.push(' ');
        files.push_str(&path);
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            env: [("LC_ALL".into(), locale.into())].into(),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("fold {options}{files} >/output"))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/output", &Default::default())).unwrap(),
        expected,
        "{locale} {options} {inputs:?}"
    );
}

#[test]
fn fold_backspace_matches_recorded_gnu_9_10_columns() {
    // Recorded GNU 9.10 outputs. GNU 9.7 counts UTF-8 bytes instead.
    for (input, expected) in [
        ("界\x08ABC\n", "界\x08ABC\n"),
        ("A\u{301}\x08BCD\n", "A\u{301}\x08BC\nD\n"),
        ("AB\0\x08CD\n", "AB\0\x08C\nD\n"),
    ] {
        assert_fold("C.UTF-8", "-w3", &[input.as_bytes()], expected.as_bytes());
    }
}

#[test]
fn fold_backspace_preserves_character_and_byte_modes() {
    for (input, characters, bytes) in [
        ("界\x08ABC\n", "界\x08ABC\n", "界\n\x08AB\nC\n"),
        (
            "A\u{301}\x08BCD\n",
            "A\u{301}\x08BC\nD\n",
            "A\u{301}\n\x08BC\nD\n",
        ),
        ("AB\0\x08CD\n", "AB\0\x08C\nD\n", "AB\0\n\x08CD\n"),
    ] {
        for (options, expected) in [("-cw3", characters), ("-bw3", bytes)] {
            assert_fold("C.UTF-8", options, &[input.as_bytes()], expected.as_bytes());
        }
    }
}

#[test]
fn fold_backspace_preserves_c_locale_byte_counting() {
    for (input, expected) in [
        ("界\x08ABC\n", "界\x08A\nBC\n"),
        ("A\u{301}\x08BCD\n", "A\u{301}\x08B\nCD\n"),
        ("AB\0\x08CD\n", "AB\0\x08C\nD\n"),
    ] {
        assert_fold("C", "-w3", &[input.as_bytes()], expected.as_bytes());
    }
}

#[test]
fn fold_backspace_keeps_width_through_controls_and_line_resets() {
    // Current engine contract: tabs, CR, LF and wrapping retain glyph width.
    for (options, input, expected) in [
        ("-w3", "界A\x08BCD", "界A\x08B\nCD"),
        ("-w3", "界\x08\x08ABC", "界\x08\x08ABC"),
        ("-w3", "\x08ABC", "\x08ABC"),
        ("-w7", "\t\x08ABC", "\t\n\x08ABC"),
        ("-w7", "界\t\x08ABCDE", "界\n\t\x08A\nBCDE"),
        ("-w7", "界\n\t\x08ABCDE", "界\n\t\x08A\nBCDE"),
        ("-w7", "界\r\t\x08ABCDE", "界\r\n\t\x08A\nBCDE"),
        ("-cw7", "界\t\x08ABCDE", "界\n\t\x08\nABCDE"),
        ("-bw7", "界\t\x08ABCDE", "界\t\x08AB\nCDE"),
    ] {
        assert_fold("C.UTF-8", options, &[input.as_bytes()], expected.as_bytes());
    }
}

#[test]
fn fold_backspace_keeps_width_across_files() {
    for first in ["界", "界\n"] {
        assert_fold(
            "C.UTF-8",
            "-w7",
            &[first.as_bytes(), b"", b"\t\x08ABCDE\n"],
            format!("{first}\t\x08A\nBCDE\n").as_bytes(),
        );
    }
}

#[test]
fn fold_backspace_rescans_retained_suffix_widths() {
    for (input, expected) in [
        ("a 界\x08xyzz", "a \n界\x08xyzz"),
        ("a a\u{301}\x08xyzz", "a \na\u{301}\x08xyz\nz"),
    ] {
        assert_fold("C.UTF-8", "-sw4", &[input.as_bytes()], expected.as_bytes());
    }
    assert_fold(
        "C.UTF-8",
        "-sw7",
        &["界\t\x08ABCDE".as_bytes()],
        "界\n\t\n\x08ABCDE".as_bytes(),
    );
}

#[test]
fn fold_backspace_keeps_width_across_reads() {
    let prefix = "x\n".repeat(32767);
    let input = format!("{prefix}界\x08ABC\n");
    assert_fold("C.UTF-8", "-w3", &[input.as_bytes()], input.as_bytes());
}
