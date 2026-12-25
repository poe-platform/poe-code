use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn missing_operand_includes_the_gnu_help_hint() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in ["", "-p", "-P", "-pP", "--portability", "--", "-p --"] {
        let script = format!("pathchk {args}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 1, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        // Recorded GNU coreutils 9.7 and 9.10 missing-operand diagnostic.
        assert_eq!(
            result.stderr, "pathchk: missing operand\nTry 'pathchk --help' for more information.\n",
            "{script}"
        );
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
