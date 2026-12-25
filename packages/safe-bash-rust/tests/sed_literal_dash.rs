use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_literal_dash_is_a_file_only_in_place() {
    // Recorded GNU sed 4.9, LC_ALL=C; no reference executable or host files.
    for (args, stdout, files) in [
        (
            "-i.bak 's/old/new/' -",
            "",
            "new\nold\n644\n644\n-\n-.bak\n",
        ),
        ("-i 's/old/new/' -", "", "new\n644\n-\n"),
        ("'s/old/new/' -", "stdin\n", "old\n644\n-\n"),
        ("-s 's/old/new/' -", "stdin\n", "old\n644\n-\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell
            .exec("mkdir /work; cd /work; printf 'old\\n' >./-; chmod 644 ./-")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some("stdin\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, stdout, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        let contents = shell.exec("cat ./-*; stat -c '%a' ./-*; ls -1A").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(contents.stdout, files, "{args}");
    }
}
