use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn strip_rejects_final_cycles_and_preserves_lexical_paths() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("touch /file; ln -s loop /loop; ln -s b /a; ln -s a /b; ln -s missing /dangling; ln -s missing/child /deep; ln -s file/child /notdir; ln -s file /link").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");

    // Recorded GNU coreutils 9.7/9.10 status/stdout; retain native ELOOP diagnostics.
    for path in ["/loop", "/a"] {
        for flag in ["-s", "-Es", "-es", "--strip", "--no-symlinks"] {
            let command = format!("realpath {flag} {path}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert_eq!(
                result.stderr,
                if flag == "-es" {
                    "realpath: ELOOP: too many symbolic links\n".to_owned()
                } else {
                    format!("realpath: ELOOP: too many symbolic links encountered '{path}'\n")
                },
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
        let quiet = shell.exec(&format!("realpath -qs {path}")).unwrap();
        assert_eq!(
            (
                quiet.exit_code,
                quiet.stdout.as_str(),
                quiet.stderr.as_str()
            ),
            (1, "", "")
        );
        let missing = shell.exec(&format!("realpath -ms {path}")).unwrap();
        assert_eq!(missing.exit_code, 0);
        assert_eq!(missing.stdout, format!("{path}\n"));
        assert_eq!(missing.stderr, "");
    }
    for path in [
        "/missing",
        "/dangling",
        "/deep",
        "/notdir",
        "/link",
        "/file",
    ] {
        let result = shell.exec(&format!("realpath -s {path}")).unwrap();
        assert_eq!(result.exit_code, 0, "{path}: {result:?}");
        assert_eq!(result.stdout, format!("{path}\n"));
        assert_eq!(result.stderr, "");
    }
    let result = shell.exec("realpath -s /loop /link").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "/link\n");
    assert_eq!(
        result.stderr,
        "realpath: ELOOP: too many symbolic links encountered '/loop'\n"
    );

    // Preserve acyclic chains without imposing a new Linux lookup ceiling.
    for index in (0..=64).rev() {
        let target = if index == 64 {
            "file".into()
        } else {
            format!("chain{}", index + 1)
        };
        let result = shell
            .exec(&format!("ln -s {target} /chain{index}"))
            .unwrap();
        assert_eq!(result.exit_code, 0);
    }
    let result = shell.exec("realpath -s /chain0").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "/chain0\n");
    assert_eq!(result.stderr, "");
}
