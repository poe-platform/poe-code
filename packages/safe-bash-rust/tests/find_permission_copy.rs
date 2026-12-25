use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn find_symbolic_permissions_copy_the_accumulated_mode() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir /tree; touch /tree/file").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Compact GNU findutils 4.9.0 expectations, recorded outside the test.
    // Cover ordered copies, each source class, and all operators.
    for (symbolic, numeric) in [
        ("u=r,g=u", "0440"),
        ("u+r,g=u", "0440"),
        ("u=r,g=u,o=g", "0444"),
        ("o=rw,u=o,g=u", "0666"),
        ("g=wx,u=g", "0330"),
        ("u=rwx,g=u,u-g", "0070"),
        ("u=rwx,g=u,g-w", "0750"),
        ("u=r,g=u+w", "0460"),
        ("u=r,g+u+u", "0440"),
        ("u=r,a=u", "0444"),
        ("u=rs,g=u", "4440"),
        ("u=rw,g=u,o=g,u=", "0066"),
        ("g=u,u=r", "0400"),
        ("u=r,u=u", "0400"),
    ] {
        let result = shell.exec(&format!("chmod {numeric} /tree/file")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        for mode in [symbolic, numeric] {
            let command = format!("find /tree -type f -perm {mode}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "/tree/file\n", ""),
                "{command}",
            );
            assert!(!result.used_typescript_bridge);
        }
    }

    let setup = shell.exec("chmod 0440 /tree/file; touch /tree/other; chmod 0640 /tree/other; ln -s /etc/passwd /tree/outside").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (args, expected) in [
        ("-type f -perm u=r,g=u -print0", "/tree/file\0"),
        ("-type f -perm -u=r,g=u", "/tree/file\n/tree/other\n"),
        ("-type f -perm /u=r,g=u", "/tree/file\n/tree/other\n"),
        ("-false -a -perm u=r,g=u -o -name other", "/tree/other\n"),
        ("-perm u=r,g=u -print -quit", "/tree/file\n"),
        ("-name file -prune -o -type f -perm u=r,g=u -print", ""),
    ] {
        let result = shell.exec(&format!("find /tree {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}",
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("find -L /tree/outside -type f -perm u=r,g=u")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );

    // A copy operand is one class, never mixed with literal bits or other copies.
    for mode in ["u=r,g=ur", "u=r,g=ru", "u=r,g=ug", "u=r,g=uu", "u=r,g=a"] {
        let result = shell.exec(&format!("find /tree -perm {mode}")).unwrap();
        assert_eq!(result.exit_code, 2, "{mode}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, format!("find: invalid mode: '{mode}'\n"));
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: "/tree/file\n".len() - 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find /tree -type f -perm u=r,g=u")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
