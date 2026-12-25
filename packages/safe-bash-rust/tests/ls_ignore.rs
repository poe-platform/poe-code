use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir -p tree/sub tree/emptydir; printf z > tree/z; printf abc > tree/a; \
         touch tree/empty; printf x > tree/.hidden; printf b > tree/backup~; \
         printf 2 > tree/file2; printf 10 > tree/file10; printf 02 > tree/file02; \
         printf text > tree/a.txt; printf log > tree/b.log; printf deep > tree/sub/inner; \
         printf '#!\n' > tree/exec; chmod 755 tree/exec; chmod 640 tree/a; \
         ln -s a tree/link; ln -s sub tree/dirlink; ln -s absent tree/broken; ln tree/a tree/hard",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn ignore_matches_recorded_directory_selection_and_explicit_operands() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 issue fixture, LC_ALL=C; additional dotfile
    // and attached-option controls were also captured with GNU coreutils 9.4.
    let all = "a\na.txt\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n";
    for (args, expected) in [
        ("tree", all),
        ("--ignore='.*' tree", all),
        (
            "--ignore='*.txt' tree",
            "a\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n",
        ),
        (
            "-I '*.log' tree",
            "a\na.txt\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n",
        ),
        (
            "--ignore='*.txt' --ignore='*.log' tree",
            "a\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n",
        ),
        ("--ignore='*.txt' tree/a.txt", "tree/a.txt\n"),
        ("-I '*' -d tree", "tree\n"),
        ("-I '*' tree/sub", ""),
        ("--ignore '' tree", all),
        ("--ignore='tree/*' tree", all),
        ("-a --ignore='.*' tree", all),
        ("-aI '*' tree", ".\n..\n.hidden\n"),
        ("-AI'*' tree", ".hidden\n"),
        ("-AI'*' -I'.*' tree", ""),
        ("-aI '*' -I '[.]hidden' tree", ".\n..\n.hidden\n"),
        ("-aI '*' -I '\\.*' tree", ""),
        ("-BI '*' tree", ""),
        (
            "-I 'file[012]*' -I '*.*' -I '*~' tree",
            "a\nbroken\ndirlink\nempty\nemptydir\nexec\nhard\nlink\nsub\nz\n",
        ),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

#[test]
fn ignored_directories_are_not_traversed_and_ignored_links_are_not_inspected() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (args, expected) in [
        ("-R -I '*' tree", "tree:\n"),
        ("-R -I '*' tree/sub", "tree/sub:\n"),
        (
            "-LR -I broken -I dirlink -I sub -I emptydir -I '*.txt' -I '*.log' -I 'file*' -I '*~' tree",
            "tree:\na\nempty\nexec\nhard\nlink\nz\n",
        ),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn ignore_requires_a_pattern_and_preserves_resource_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for option in ["-I", "-aI", "--ignore"] {
        let result = shell.exec(&format!("ls {option}")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains("requires an argument"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ls -I '*.txt' tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ls -R -I '*' tree")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}
