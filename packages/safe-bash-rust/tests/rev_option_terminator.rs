use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn option_terminators_after_operands_respect_posix_mode() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("unset POSIXLY_CORRECT; export LC_ALL=C.UTF-8; printf 'ABC\\n' > a; printf 'XYZ\\n' > b; printf 'LITERAL\\n' > ./--")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");

    // Recorded util-linux 2.41.5 output; no host rev executable is used.
    for (command, expected) in [
        ("rev a -- b", "CBA\nZYX\n"),
        ("rev a b --", "CBA\nZYX\n"),
        ("rev -- a b", "CBA\nZYX\n"),
        ("rev a -- -- b", "CBA\nLARETIL\nZYX\n"),
        ("rev -- a -- b", "CBA\nLARETIL\nZYX\n"),
        ("rev a ./-- b", "CBA\nLARETIL\nZYX\n"),
        ("POSIXLY_CORRECT=1 rev a -- b", "CBA\nLARETIL\nZYX\n"),
        ("POSIXLY_CORRECT= rev a -- b", "CBA\nLARETIL\nZYX\n"),
        ("POSIXLY_CORRECT=1 rev -- a b", "CBA\nZYX\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
