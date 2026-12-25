use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::vfs::bytes_to_stream_string;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn portable_character_diagnostics_match_recorded_gnu_quoting() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    // Space and apostrophe outputs were recorded from GNU coreutils 9.7 and 9.10.
    for (name, diagnostic) in [
        (
            "x y",
            "pathchk: non-portable character ' ' in file name 'x y'\n",
        ),
        (
            "x'y",
            "pathchk: non-portable character '\\'' in file name \"x'y\"\n",
        ),
        (
            "a/x'\"y",
            "pathchk: non-portable character '\\'' in file name 'a/x'\\''\"y'\n",
        ),
    ] {
        shell.set_env("NAME", name);
        for option in ["-p", "-pP", "--portability"] {
            let result = shell
                .exec(&format!("pathchk {option} -- \"$NAME\""))
                .unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, diagnostic, "{option}: {name:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell.exec("pathchk -p -- a/b-c_d.9").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn portable_character_diagnostics_preserve_bytes() {
    let fs = MemoryVfs::new().fuse();
    let env = [("LC_ALL".into(), "C".into())].into();
    // GNU's C-locale diagnostic reports the first non-portable byte and
    // preserves every byte in the quoted filename, including invalid UTF-8.
    for (name, character, filename) in [
        (b"x\xffy".as_slice(), r"'\377'", r"'x'$'\377''y'"),
        (b"x\xc3\xa9y".as_slice(), r"'\303'", r"'x'$'\303\251''y'"),
        (
            b"x\xee\x82\x80y".as_slice(),
            r"'\356'",
            r"'x'$'\356\202\200''y'",
        ),
    ] {
        let result = try_run_coreutil(
            "pathchk",
            &["-p".into(), "--".into(), bytes_to_stream_string(name)],
            "",
            "/",
            &env,
            &fs,
            &ExecutionBudget::new(ShellLimits::default(), None),
        )
        .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("pathchk: non-portable character {character} in file name {filename}\n"),
            "{name:?}"
        );
    }
}
