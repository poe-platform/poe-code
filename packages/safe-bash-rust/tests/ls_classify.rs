use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec(
        "export LC_ALL=C TZ=UTC; mkdir -p tree/sub tree/emptydir; \
         printf z > tree/z; printf abc > tree/a; touch tree/empty; \
         printf x > tree/.hidden; printf b > tree/backup~; \
         printf 2 > tree/file2; printf 10 > tree/file10; printf 02 > tree/file02; \
         printf text > tree/a.txt; printf b > tree/b.log; printf deep > tree/sub/inner; \
         printf '#!\\n' > tree/exec; chmod 644 tree/*; chmod 755 tree tree/sub tree/emptydir tree/exec; \
         ln -s a tree/link; ln -s sub tree/dirlink; ln -s absent tree/broken; ln tree/a tree/hard; \
         ln -s tree tree-link; touch none ./--classify=always",
    ).unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn classify_modes_match_recorded_nonterminal_output_and_preserve_state() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    let inspect = "stat -c '%a %h %i' tree/a tree/hard tree/link tree/dirlink tree/broken; readlink tree/link tree/dirlink tree/broken";
    let links_before = shell.exec(inspect).unwrap();
    assert_eq!(
        (links_before.exit_code, links_before.stderr.as_str()),
        (0, "")
    );
    // Recorded GNU coreutils 9.10 output; reference tools never run in these tests.
    let classified = "a\na.txt\nb.log\nbackup~\nbroken@\ndirlink@\nempty\nemptydir/\nexec*\nfile02\nfile10\nfile2\nhard\nlink@\nsub/\nz\n";
    let plain = "a\na.txt\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n";
    let slash = "a\na.txt\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir/\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub/\nz\n";
    let file_type = "a\na.txt\nb.log\nbackup~\nbroken@\ndirlink@\nempty\nemptydir/\nexec\nfile02\nfile10\nfile2\nhard\nlink@\nsub/\nz\n";
    for (flags, expected) in [
        ("--classify=always", classified),
        ("--classi=always", classified),
        ("-F --classify=none", classified),
        ("-F", classified),
        ("--classify", classified),
        ("-F --indicator-style=none", plain),
        ("--classify=always -p", slash),
        ("-p --classify=always", classified),
        ("--classify=always --indicator-style=none", plain),
        ("--indicator-style=none --classify=always", classified),
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    // GNU when_args aliases and unambiguous prefixes, including equivalent 'n' aliases.
    for (modes, active) in [
        (&["always", "yes", "force", "al", "y", "f"][..], true),
        (
            &[
                "never", "no", "none", "n", "auto", "tty", "if-tty", "au", "t", "i",
            ][..],
            false,
        ),
    ] {
        for mode in modes {
            for (earlier, expected) in [
                ("", plain),
                ("-F", classified),
                ("-p", slash),
                ("--file-type", file_type),
            ] {
                let command = format!("ls {earlier} --classify={mode} tree");
                let result = shell.exec(&command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (0, ""),
                    "{command}"
                );
                assert_eq!(
                    result.stdout,
                    if active { classified } else { expected },
                    "{command}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(fs.export_entries().unwrap(), before);
            }
            let result = shell
                .exec(&format!("ls --classify={mode} tree-link"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, if active { "tree-link@\n" } else { plain });
            assert!(!result.used_typescript_bridge);
        }
    }
    let links_after = shell.exec(inspect).unwrap();
    assert_eq!(
        (links_after.exit_code, links_after.stderr.as_str()),
        (0, "")
    );
    assert_eq!(links_after.stdout, links_before.stdout);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn classify_optional_arguments_and_errors_do_not_consume_operands() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        ("ls --classify none", "none\n"),
        ("ls -- --classify=always", "--classify=always\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for (mode, kind) in [
        ("sometimes", "invalid"),
        ("ALWAYS", "invalid"),
        ("a", "ambiguous"),
        ("", "ambiguous"),
    ] {
        let result = shell
            .exec(&format!("ls --classify={mode} missing"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .contains(&format!("{kind} argument '{mode}' for '--classify'")),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn classify_retains_output_and_traversal_limits() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        for mode in ["always", "none", "auto"] {
            let result = shell.exec(&format!("ls --classify={mode} -R tree"));
            assert!(result.unwrap_err().contains(error), "{mode}: {error}");
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
