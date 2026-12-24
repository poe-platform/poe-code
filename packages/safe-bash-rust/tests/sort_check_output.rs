use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sort_rejects_check_with_output_before_touching_files() {
    // Recorded GNU coreutils diagnostics; no reference process is run by this test.
    for (check, flag) in [
        ("-c", 'c'),
        ("-C", 'C'),
        ("--check", 'c'),
        ("--check=quiet", 'C'),
    ] {
        for output_first in [false, true] {
            for destination in ["/dev/null", "/result", "/new-result"] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                assert_eq!(
                    shell
                        .exec("printf 'unchanged\\n' > /result")
                        .unwrap()
                        .exit_code,
                    0
                );
                let args = if output_first {
                    format!("-o {destination} {check}")
                } else {
                    format!("{check} -o {destination}")
                };
                let result = shell.exec(&format!("LC_ALL=C sort {args}")).unwrap();
                assert_eq!(result.exit_code, 2, "{args}: {result:?}");
                assert_eq!(result.stdout, "", "{args}");
                assert_eq!(
                    result.stderr,
                    format!("sort: options '-{flag}o' are incompatible\n"),
                    "{args}"
                );
                assert!(!result.used_typescript_bridge);
                let retained = shell.exec("cat /result").unwrap();
                assert_eq!(retained.exit_code, 0);
                assert_eq!(retained.stdout, "unchanged\n");
                assert_eq!(shell.exec("test ! -e /new-result").unwrap().exit_code, 0);
            }
        }
    }
}
