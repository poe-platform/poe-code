use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn mv_rejects_repeated_target_directories_without_mutation() {
    for options in [
        "-t d -t e",
        "-t d -t d",
        "--target-directory=d --target-directory=e",
        "--target-directory=d --target-directory=d",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("mkdir d e; printf source >a; printf first >d/a; printf second >e/a")
            .unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = shell.exec("find . -print; cat a d/a e/a").unwrap();
        assert_eq!((before.exit_code, before.stderr.as_str()), (0, ""));
        let command = format!("mv {options} a");
        let result = shell.exec(&command).unwrap();
        // Recorded GNU coreutils 9.7 behavior; no host reference command.
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "mv: multiple target directories specified\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let after = shell.exec("find . -print; cat a d/a e/a").unwrap();
        assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
        assert_eq!(after.stdout, before.stdout, "{command}");
    }
}
