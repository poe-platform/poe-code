use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn existing_relative_bases_must_be_directories() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p /work/d; touch file d/file; ln -s file file-link; ln -s d dir-link")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");

    // Recorded GNU coreutils 9.7/9.10 behavior; no host reference subprocesses.
    for option in ["--relative-to", "--relative-base"] {
        for base in ["file", "file-link"] {
            let command = format!("realpath -e {option}={base} d/file");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert_eq!(
                result.stderr,
                format!("realpath: {base}: Not a directory\n"),
                "{command}"
            );
            assert!(!result.used_typescript_bridge, "{command}");
        }
        for base in ["d", "dir-link"] {
            let command = format!("realpath -e {option}={base} d/file");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, "file\n", "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
        for mode in ["", "-E", "-m"] {
            let command = format!("realpath {mode} {option}=file d/file");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(
                result.stdout,
                if option == "--relative-to" {
                    "../d/file\n"
                } else {
                    "/work/d/file\n"
                },
                "{command}"
            );
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
    for options in [
        "--relative-to=d --relative-base=file",
        "--relative-to=file --relative-base=d",
    ] {
        let result = shell
            .exec(&format!("realpath -e {options} d/file"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert_eq!(
            result.stderr, "realpath: file: Not a directory\n",
            "{options}"
        );
        assert!(!result.used_typescript_bridge, "{options}");
    }
}
