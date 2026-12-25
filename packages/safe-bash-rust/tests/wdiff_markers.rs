use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(old: &[u8], new: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    for (name, bytes) in [("/old", old), ("/new", new), ("/-old", old), ("/-new", new)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn wdiff_accepts_short_long_attached_and_separate_markers() {
    // GNU wdiff 1.2.2: custom markers replace only the default delimiters.
    let mut shell = shell(b"a old z", b"a new z");
    for options in [
        "-w '<del>' -x '</del>' -y '<ins>' -z '</ins>'",
        "'-w<del>' '-x</del>' '-y<ins>' '-z</ins>'",
        "--start-delete '<del>' --end-delete '</del>' --start-insert '<ins>' --end-insert '</ins>'",
        "'--start-delete=<del>' '--end-delete=</del>' '--start-insert=<ins>' '--end-insert=</ins>'",
        "-w '<del>' '-x</del>' '--start-insert=<ins>' --end-insert '</ins>'",
    ] {
        let result = shell.exec(&format!("wdiff {options} old new")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(
            result.stdout, "a <del>old</del> <ins>new</ins> z",
            "{options}"
        );
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn wdiff_markers_preserve_binary_words_and_utf8_bytes() {
    let mut shell = shell(b"a \xff\0old z", b"a \xfe\0new z");
    let result = shell
        .exec("wdiff -w '«' -x '»' -y '【' -z '】' old new")
        .unwrap();
    let mut expected = "a «".as_bytes().to_vec();
    expected.extend_from_slice(b"\xff\0old");
    expected.extend_from_slice("» 【".as_bytes());
    expected.extend_from_slice(b"\xfe\0new");
    expected.extend_from_slice("】 z".as_bytes());
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(stream_string_to_bytes(&result.stdout), expected);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn wdiff_marker_values_can_be_empty_repeated_or_start_with_a_dash() {
    let mut shell = shell(b"a old z", b"a new z");
    for (command, expected) in [
        (
            "wdiff -w '' --end-delete= -y '' --end-insert= old new",
            "a old new z",
        ),
        (
            "wdiff -w ignored old -w '<' -x '>' new",
            "a <old> {+new+} z",
        ),
        ("wdiff -w -- -x -- old new", "a --old-- {+new+} z"),
        ("wdiff '-w=' -- -old -new", "a =old-] {+new+} z"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
    }
}

#[test]
fn wdiff_custom_markers_leave_equal_words_unchanged() {
    let mut shell = shell(b"a same z", b"a same z");
    let result = shell.exec("wdiff -w '<' -y '>' old new").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a same z");
    assert_eq!(result.stderr, "");
}

#[test]
fn wdiff_rejects_missing_marker_arguments_and_unknown_options() {
    let mut shell = shell(b"old", b"new");
    for option in [
        "-w",
        "-x",
        "-y",
        "-z",
        "--start-delete",
        "--end-delete",
        "--start-insert",
        "--end-insert",
        "--unknown",
        "--help=ignored",
        "--=ignored",
        "--no-deleted=1",
        "-q",
    ] {
        let result = shell.exec(&format!("wdiff old new {option}")).unwrap();
        assert_eq!(result.exit_code, 2, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert!(result.stderr.starts_with("wdiff:"), "{option}: {result:?}");
    }
}

#[test]
fn wdiff_custom_markers_combine_with_suppression_flags() {
    let mut shell = shell(b"a old z", b"a new z");
    for (options, expected) in [
        ("-1y'<' -z '>'", "a <new> z"),
        ("--no-inserted -w '<' -x '>'", "a <old> z"),
        ("-w '<' -2x'>'", "a <old> z"),
    ] {
        let result = shell.exec(&format!("wdiff {options} old new")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
    }
}
