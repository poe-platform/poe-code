use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_ignore_case_preserves_original_bytes() {
    for (old, new, expected, code) in [
        (
            b"A Old Z".as_slice(),
            b"a OLD z".as_slice(),
            b"a OLD z".as_slice(),
            0,
        ),
        (b"A\tOld\r\nZ ", b"a  OLD\nz\t", b"a  OLD\nz\t", 0),
        (b"A old Z", b"a new z", b"a [-old-] {+new+} z", 1),
        (b"A B C", b"a X b c", b"a {+X+} b c", 1),
        (b"A X B C", b"a b c", b"a [-X-] b c", 1),
        // C-locale comparison folds ASCII only, including inside non-UTF-8 words.
        (b"A \xc4 Z", b"a \xe4 z", b"a [-\xc4-] {+\xe4+} z", 1),
        (b"\xffA Z", b"\xffa z", b"\xffa z", 0),
        (
            "A Ä Z".as_bytes(),
            "a ä z".as_bytes(),
            "a [-Ä-] {+ä+} z".as_bytes(),
            1,
        ),
    ] {
        let fs = MemoryVfs::new();
        for (path, bytes) in [("/old", old), ("/new", new), ("/-i", old)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for command in [
            "wdiff -i old new",
            "wdiff --ignore-case old new",
            "wdiff old -i new",
            "wdiff old new --ignore-case",
            "wdiff -ii --ignore-case old new",
            "wdiff -i -- -i new",
            "cat old | wdiff -i - new",
            "cat new | wdiff --ignore-case old -",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, code, "{command}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{command}"
            );
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn wdiff_ignore_case_options_and_suppression() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell
        .exec("printf 'A Old Z' > old; printf 'a OLD z' > new; cp old ./-i")
        .unwrap();
    for (command, expected, code) in [
        ("wdiff old new", "[-A Old Z-]{+a OLD z+}", 1),
        ("wdiff -- -i new", "[-A Old Z-]{+a OLD z+}", 1),
        ("wdiff -i1 old new", "a OLD z", 0),
        ("wdiff -2i old new", "A Old Z", 0),
        ("wdiff -i123 old new", "", 0),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, code, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    for command in [
        "wdiff --ignore-case=yes old new",
        "wdiff -ix old new",
        "wdiff -i old",
        "wdiff -i - -",
        "wdiff -i old missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.stderr.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
