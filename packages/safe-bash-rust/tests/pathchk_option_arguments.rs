use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn portability_rejects_attached_arguments_with_the_gnu_diagnostic() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for environment in ["unset POSIXLY_CORRECT;", "POSIXLY_CORRECT=1"] {
        for value in ["1", ""] {
            let script = format!("{environment} pathchk --portability={value} a");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 1, "{script}: {result:?}");
            assert_eq!(result.stdout, "", "{script}");
            // Recorded GNU coreutils 9.7 and 9.10 output.
            assert_eq!(result.stderr, "pathchk: option '--portability' doesn't allow an argument\nTry 'pathchk --help' for more information.\n", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
        for args in ["--portability a", "a --portability=1", "-- --portability=1"] {
            let result = shell
                .exec(&format!("{environment} pathchk {args}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
