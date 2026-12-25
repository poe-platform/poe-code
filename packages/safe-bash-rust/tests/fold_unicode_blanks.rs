use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn assert_fold(locale: &str, options: &str, input: &[u8], expected: &[u8]) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            env: [("LC_ALL".into(), locale.into())].into(),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("fold {options} /input >/output"))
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
        "{locale} {options} {input:?}"
    );
}

#[test]
fn fold_breaks_at_unicode_blanks_preserving_the_separator_bytes() {
    // Recorded GNU 9.10 UTF-8 outputs; GNU 9.7 instead wraps the encoded bytes.
    for (input, expected) in [
        ("ab\u{2002}cde\n", "ab\u{2002}\ncde\n"),
        ("ab\u{2003}cde\n", "ab\u{2003}\ncde\n"),
        ("ab\u{2009}cde\n", "ab\u{2009}\ncde\n"),
    ] {
        assert_fold("C.UTF-8", "-sw4", input.as_bytes(), expected.as_bytes());
    }
}

#[test]
fn fold_supports_breakable_blanks_in_all_utf8_width_modes() {
    for cp in [
        0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2008, 0x2009, 0x200a,
        0x205f, 0x3000,
    ] {
        let blank = char::from_u32(cp).unwrap();
        let input = format!("a{blank}bcd");
        let expected = format!("a{blank}\nbcd");
        for options in [if cp == 0x3000 { "-sw4" } else { "-sw3" }, "-scw3", "-sbw5"] {
            assert_fold("C.UTF-8", options, input.as_bytes(), expected.as_bytes());
        }
    }
}

#[test]
fn fold_preserves_retained_suffixes() {
    for (input, expected) in [
        ("a\u{2003}bc\u{2003}defgh", "a\u{2003}\nbc\u{2003}\ndefg\nh"),
        ("a\u{2003}b\u{2007}cdef", "a\u{2003}\nb\u{2007}cd\nef"),
    ] {
        assert_fold("C.UTF-8", "-sw4", input.as_bytes(), expected.as_bytes());
    }
}

#[test]
fn fold_preserves_nonbreaking_spaces_and_ascii_blanks() {
    for (input, expected) in [
        ("ab\u{a0}cde\n", "ab\u{a0}c\nde\n"),
        ("ab\u{2007}cde\n", "ab\u{2007}c\nde\n"),
        ("ab\u{202f}cde\n", "ab\u{202f}c\nde\n"),
        ("ab cde\n", "ab \ncde\n"),
        ("ab\tcde\n", "ab\n\t\ncde\n"),
    ] {
        assert_fold("C.UTF-8", "-sw4", input.as_bytes(), expected.as_bytes());
    }
}

#[test]
fn fold_preserves_plain_wrapping_and_c_locale_byte_boundaries() {
    for blank in ['\u{2002}', '\u{2003}', '\u{2009}'] {
        let input = format!("ab{blank}cde\n");
        let plain = format!("ab{blank}c\nde\n");
        assert_fold("C.UTF-8", "-w4", input.as_bytes(), plain.as_bytes());
        // GNU 9.7's byte-oriented UTF-8 output remains the C-locale behavior.
        let mut bytes = input.as_bytes()[..4].to_vec();
        bytes.push(b'\n');
        bytes.extend_from_slice(&input.as_bytes()[4..]);
        for options in ["-sw4", "-sbw4", "-scw4"] {
            assert_fold("C", options, input.as_bytes(), &bytes);
        }
    }
}

#[test]
fn fold_recognizes_a_blank_split_across_input_reads() {
    let prefix = "x\n".repeat(32766);
    let input = format!("{prefix}ab\u{2003}cde\n");
    let expected = format!("{prefix}ab\u{2003}\ncde\n");
    assert_fold("C.UTF-8", "-sw4", input.as_bytes(), expected.as_bytes());
}

#[test]
fn fold_preserves_invalid_utf8_bytes() {
    assert_fold("C.UTF-8", "-sw4", b"ab\xe2\x80cde\n", b"ab\xe2\x80\ncde\n");
}
