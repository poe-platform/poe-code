use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn assert_pathchk(args: &str, exit_code: i32, stderr: &str) {
    for posix in [None, Some(""), Some("1")] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                env: posix
                    .map(|value| ("POSIXLY_CORRECT".into(), value.into()))
                    .into_iter()
                    .collect(),
            },
        );
        let result = shell.exec(&format!("pathchk {args}")).unwrap();
        let context = format!("POSIXLY_CORRECT={posix:?}, pathchk {args}: {result:?}");
        assert_eq!(result.exit_code, exit_code, "{context}");
        assert_eq!(result.stdout, "", "{context}");
        assert_eq!(result.stderr, stderr, "{context}");
        assert!(!result.used_typescript_bridge, "{context}");
    }
}

// These four successful results were recorded with GNU coreutils 9.7 and 9.10.
// No reference executable is needed at test time.
#[test]
fn basic_portability_flag_after_a_filename_is_an_operand() {
    assert_pathchk("a -p 'a b'", 0, "");
}

#[test]
fn extra_portability_flag_after_a_filename_is_an_operand() {
    assert_pathchk("a -P -name", 0, "");
}

#[test]
fn unknown_long_option_after_a_filename_is_an_operand() {
    assert_pathchk("a --unknown", 0, "");
}

#[test]
fn unknown_short_option_after_a_filename_is_an_operand() {
    assert_pathchk("-p a -x", 0, "");
}

#[test]
fn every_kind_of_operand_ends_option_parsing() {
    for args in [
        "- -x",
        "-- -x",
        "a --help",
        "a --version",
        "a --portability 'a b'",
    ] {
        assert_pathchk(args, 0, "");
    }
    assert_pathchk("'' -x", 1, "pathchk: '': No such file or directory\n");
}

#[test]
fn preceding_options_still_validate_later_dash_names() {
    assert_pathchk(
        "-P a -p",
        1,
        "pathchk: leading '-' in a component of file name '-p'\n",
    );
    assert_pathchk(
        "-P a -- -p",
        1,
        "pathchk: leading '-' in a component of file name '--'\npathchk: leading '-' in a component of file name '-p'\n",
    );
    assert_pathchk("-x a", 1, "pathchk: invalid option -- 'x'\n");
    assert_pathchk(
        "-p a 'a b'",
        1,
        "pathchk: non-portable character ' ' in file name 'a b'\n",
    );
}
