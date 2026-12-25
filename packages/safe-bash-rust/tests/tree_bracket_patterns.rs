use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn tree_brackets_treat_bang_literally_and_caret_as_negation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p r/empty; touch 'r/a!.txt' r/a01.txt r/a10.txt r/a2.txt r/az.txt")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Reduced reproduction and neighboring outputs captured with tree 2.1.1
    // in the C locale, agreeing with the tree 2.2.1 audit. No host tool in CI.
    let bang_and_digits = "r\n|-- a!.txt\n|-- a01.txt\n|-- a10.txt\n|-- a2.txt\n`-- empty\n\n2 directories, 4 files\n";
    let letter = "r\n|-- az.txt\n`-- empty\n\n2 directories, 1 file\n";
    let digits = "r\n|-- a01.txt\n|-- a10.txt\n|-- a2.txt\n`-- empty\n\n2 directories, 3 files\n";
    let non_digits = "r\n|-- a!.txt\n|-- az.txt\n`-- empty\n\n2 directories, 2 files\n";
    for (flags, expected) in [
        ("-P 'a[!0-9]*.txt'", bang_and_digits),
        ("-I 'a[!0-9]*.txt'", letter),
        ("-P 'a[^0-9]*.txt'", non_digits),
        ("-I 'a[^0-9]*.txt'", digits),
        ("-P 'a[0-9]*.txt'", digits),
        ("-I 'a[0-9]*.txt'", non_digits),
        ("--ignore-case -P 'A[!0-9]*.TXT'", bang_and_digits),
        (
            "-P 'a[!]*.txt'",
            "r\n|-- a!.txt\n`-- empty\n\n2 directories, 1 file\n",
        ),
        (
            "-P 'a\\!*.txt'",
            "r\n|-- a!.txt\n`-- empty\n\n2 directories, 1 file\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge, "{flags}");
    }

    // Shell pathname expansion still uses bang to negate a bracket expression.
    let result = shell.exec("printf '%s\\n' r/a[!0-9]*.txt").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "r/a!.txt\nr/az.txt\n");
    assert!(!result.used_typescript_bridge);

    let setup = shell
        .exec("mkdir -p 'd/a!.dir' d/a0.dir d/az.dir; touch 'd/a!.dir/file' d/a0.dir/file d/az.dir/file")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (flags, expected) in [
        (
            "--matchdirs --prune -P 'a[!0-9].dir/'",
            "d\n|-- a!.dir\n|   `-- file\n`-- a0.dir\n    `-- file\n\n3 directories, 2 files\n",
        ),
        (
            "-I 'a[!0-9].dir/'",
            "d\n`-- az.dir\n    `-- file\n\n2 directories, 1 file\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} d"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge, "{flags}");
    }
}
