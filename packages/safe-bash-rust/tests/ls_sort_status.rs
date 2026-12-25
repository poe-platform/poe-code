use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sort_value_errors_match_recorded_gnu_status_without_mutating_files() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell.exec("mkdir tree; printf abc > tree/a; chmod 640 tree/a; ln tree/a tree/hard; ln -s a tree/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let inspect = "cat tree/a tree/hard; stat -c '%a %h %i' tree/a tree/hard; readlink tree/link";
    let before = shell.exec(inspect).unwrap();
    assert_eq!((before.exit_code, before.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.4 statuses; invalid values also verified on 9.7/9.10.
    // A bare --sort is missing its argument (2); --sort tree consumes tree (1).
    for (args, status, stdout) in [
        ("--sort=invalid tree", 1, ""),
        ("--sort tree", 1, ""),
        ("--sort=", 1, ""),
        ("--sort", 2, ""),
        ("--bad-option tree", 2, ""),
        ("--sort=invalid --bad-option", 1, ""),
        ("--bad-option --sort=invalid", 2, ""),
        ("--sort=size tree/a", 0, "tree/a\n"),
        ("--sort time tree/a", 0, "tree/a\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(result.exit_code, status, "{args}: {}", result.stderr);
        assert_eq!(result.stdout, stdout, "{args}");
        assert_eq!(result.stderr.is_empty(), status == 0, "{args}");
        assert!(!result.used_typescript_bridge);
        let after = shell.exec(inspect).unwrap();
        assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
        assert_eq!(after.stdout, before.stdout, "{args}");
    }
}
