use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// GNU pathchk rejects empty names in every mode, with a portability-specific diagnostic.
#[test]
fn empty_name_diagnostic_depends_on_portability_mode() {
    for options in ["", "-p", "-P", "-pP", "-Pp", "--portability"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let command = format!("pathchk {options} -- ''");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}: {result:?}");
        assert_eq!(
            result.stderr,
            if options.is_empty() {
                "pathchk: '': No such file or directory\n"
            } else {
                "pathchk: empty file name\n"
            },
            "{command}: {result:?}"
        );
        assert!(!result.used_typescript_bridge, "{command}: {result:?}");
    }
}
