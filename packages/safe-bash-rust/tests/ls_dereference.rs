use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn name_only_dereference_does_not_require_child_referents() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell
        .exec("mkdir tree; printf x > tree/good; chmod 644 tree/good; ln -s absent tree/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let inspect =
        "cat tree/good; stat -c '%a %h %i' tree tree/good tree/broken; readlink tree/broken";
    let before = shell.exec(inspect).unwrap();
    assert_eq!((before.exit_code, before.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.10 status/stdout; no host commands run here.
    for flags in ["-L", "-1L", "-rL"] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(
            result.stdout,
            if flags == "-rL" {
                "good\nbroken\n"
            } else {
                "broken\ngood\n"
            }
        );
        assert!(!result.used_typescript_bridge);
    }
    for flags in ["-lL", "-nL", "-SL", "-tL", "-iL", "-FL", "-pL", "-RL"] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert!(result.stderr.contains("/tree/broken"));
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("ls -L tree/broken").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("/tree/broken"));
    assert!(!result.used_typescript_bridge);
    let after = shell.exec(inspect).unwrap();
    assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
    assert_eq!(after.stdout, before.stdout);
}

#[test]
fn dereference_still_classifies_and_traverses_directory_links() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell
        .exec("mkdir -p tree/sub; touch tree/sub/leaf; ln -s sub tree/link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (flags, stdout) in [
        ("-pL", "link/\nsub/\n"),
        (
            "-RL",
            "tree:\nlink\nsub\n\ntree/link:\nleaf\n\ntree/sub:\nleaf\n",
        ),
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, stdout);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn name_only_dereference_retains_output_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("mkdir tree; touch tree/good; ln -s absent tree/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..ShellLimits::default()
    });
    let error = shell.exec("ls -L tree").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
