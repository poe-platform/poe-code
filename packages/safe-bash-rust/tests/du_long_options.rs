use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_long_abbreviations_match_recorded_gnu_output() {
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
            "mkdir -p tree/sub/deep; printf abc > tree/a; printf xy > tree/sub/b; \
             chmod 644 tree/a tree/sub/b; chmod 755 tree tree/sub tree/sub/deep; \
             ln tree/a hard; ln -s tree/a link; printf a > --app",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 projection: --app --block=1 prints 3 bytes.
    // Adjacent controls use apparent sizes/inode counts, not host allocation.
    for (options, expected) in [
        ("--apparent-size --block-size=1 tree/a", "3\ttree/a\n"),
        ("--app --block=1 tree/a", "3\ttree/a\n"),
        ("--app --block 1 tree/a", "3\ttree/a\n"),
        ("--inodes --max-depth=1 tree", "3\ttree/sub\n5\ttree\n"),
        ("--in --max-d=1 tree", "3\ttree/sub\n5\ttree\n"),
        ("--in --max-d 0 tree", "5\ttree\n"),
        ("--by --al --max-d=0 tree", "5\ttree\n"),
        ("--by --su --to tree", "5\ttree\n5\ttotal\n"),
        (
            "--by --sep tree",
            "0\ttree/sub/deep\n2\ttree/sub\n3\ttree\n",
        ),
        ("--by --th=4 tree/a", ""),
        ("--by --th 3 tree/a", "3\ttree/a\n"),
        ("--by --nu tree/a", "3\ttree/a\0"),
        ("--by --one tree/a", "3\ttree/a\n"),
        ("--by --hu tree/a", "3\ttree/a\n"),
        ("--by --si tree/a", "3\ttree/a\n"),
        ("--by --no-d link", "6\tlink\n"),
        ("--by --dereference link", "3\tlink\n"),
        ("--by --dereference-a link", "3\tlink\n"),
        ("--by tree/a hard", "3\ttree/a\n"),
        ("--by --cou tree/a hard", "3\ttree/a\n3\thard\n"),
        (
            "--by --exclude=a tree",
            "0\ttree/sub/deep\n2\ttree/sub\n2\ttree\n",
        ),
        (
            "--by --exclude-f=--app tree",
            "0\ttree/sub/deep\n2\ttree/sub\n2\ttree\n",
        ),
        ("--by -- --app", "1\t--app\n"),
        ("-b tree/a", "3\ttree/a\n"),
    ] {
        let result = shell.exec(&format!("du {options}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{options}"
        );
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{options}");
    }
    let help = shell.exec("du --he").unwrap();
    assert_eq!((help.exit_code, help.stderr.as_str()), (0, ""));
    assert!(help.stdout.starts_with("Usage: du "));
    assert!(!help.used_typescript_bridge);

    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("du --app --block=1 --max-d=0 tree").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn ambiguous_and_invalid_long_options_fail_before_filesystem_access() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    // GNU refuses these prefixes, unknown names, missing values and arguments
    // on switches. Unsupported GNU names still participate in ambiguity.
    for (options, diagnostic) in [
        ("--a", "ambiguous"),
        ("--b=1", "ambiguous"),
        ("--h", "ambiguous"),
        ("--s", "ambiguous"),
        ("--n", "ambiguous"),
        ("--derefer", "ambiguous"),
        ("--excl=a", "ambiguous"),
        ("--t=1", "ambiguous"),
        ("--tim", "ambiguous"),
        ("--unknown", "unrecognized"),
        ("--apparent-size-extra", "unrecognized"),
        ("--B=1", "unrecognized"),
        ("--max-d", "requires an argument"),
        ("--block", "requires an argument"),
        ("--th", "requires an argument"),
        ("--exclude-f", "requires an argument"),
        ("--app=1", "does not accept an argument"),
        ("--max-d=oops", "invalid maximum depth"),
        ("--block=0", "block size"),
    ] {
        let result = shell.exec(&format!("du missing {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(
            result.stderr.contains(diagnostic),
            "{options}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
