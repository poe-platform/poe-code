use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn rev_locale_keeps_encoding_errors() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in [":", "LC_ALL='' LC_CTYPE='' LANG=''", "LC_ALL=C.UTF-8"] {
        let result = shell
            .exec(&format!(
                "unset LC_ALL LC_CTYPE LANG; {locale}; printf 'ab\\377\\n' | rev"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{locale}");
        assert_eq!(result.stdout, "ba\n", "{locale}");
        assert_eq!(
            result.stderr, "rev: stdin: Illegal byte sequence\n",
            "{locale}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("LC_ALL=en_US.ISO-8859-1 rev").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "rev: unsupported character encoding locale: 'en_US.ISO-8859-1'\n"
    );
    assert!(!result.used_typescript_bridge);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn rev_locale_preserves_characters_bytes_and_file_identity() {
    for profile in ["memory", "mount", "overlay"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: upper.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap()),
            _ => upper.clone(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (locale, utf8) in [
            (":", true),
            ("LC_ALL='' LC_CTYPE='' LANG=''", true),
            ("LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8", false),
            ("LC_ALL=en_US.UTF-8 LC_CTYPE=C LANG=POSIX", true),
            ("LC_ALL='' LC_CTYPE=POSIX LANG=C.UTF-8", false),
            ("LC_ALL='' LC_CTYPE=C.UTF-8 LANG=C", true),
            ("LC_ALL='' LC_CTYPE='' LANG=C", false),
            ("LC_ALL='' LC_CTYPE='' LANG=C.UTF-8", true),
        ] {
            for (input, reversed) in [
                ("αβγ\n", "γβα\n"),
                ("aé\n", "éa\n"),
                ("漢🙂e\u{301}\n", "\u{301}e🙂漢\n"),
                ("abc\n", "cba\n"),
                ("aé\n\nαβγ", "éa\n\nγβα"),
            ] {
                let expected = if utf8 {
                    reversed.as_bytes().to_vec()
                } else {
                    input
                        .as_bytes()
                        .split_inclusive(|byte| *byte == b'\n')
                        .flat_map(|line| {
                            let (text, newline) = if line.ends_with(b"\n") {
                                (&line[..line.len() - 1], b"\n".as_slice())
                            } else {
                                (line, b"".as_slice())
                            };
                            text.iter().rev().chain(newline).copied()
                        })
                        .collect()
                };
                for source in ["rev input", "cat input | rev"] {
                    let name = format!("{profile}/{locale}/{input:?}/{source}");
                    run_fuse_future(write_fuse_file(
                        fs.as_ref(),
                        b"/input",
                        input.as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap();
                    let setup = shell.exec("unset LC_ALL LC_CTYPE LANG; chmod 640 input; ln input input.alias; printf old > report; chmod 660 report; ln report alias").unwrap();
                    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""), "{name}");
                    let before =
                        stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
                    let result = shell.exec(&format!("{locale}; exec 3< report; {source} > report; status=$?; cat <&3 > reader; exec 3<&-; test \"$status\" = 0")).unwrap();
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stdout.as_str(),
                            result.stderr.as_str()
                        ),
                        (0, "", ""),
                        "{name}"
                    );
                    assert!(!result.used_typescript_bridge, "{name}");
                    for (path, bytes, mode, links) in [
                        ("/input", input.as_bytes(), 0o640, 2),
                        ("/input.alias", input.as_bytes(), 0o640, 2),
                        ("/report", expected.as_slice(), 0o660, 2),
                        ("/alias", expected.as_slice(), 0o660, 2),
                        ("/reader", expected.as_slice(), 0o644, 1),
                    ] {
                        let actual = run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            path.as_bytes(),
                            &Default::default(),
                        ))
                        .unwrap();
                        assert_eq!(actual, bytes, "{name}/{path}");
                        let stat =
                            stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default())
                                .unwrap();
                        assert_eq!(
                            (stat.metadata.mode & 0o777, stat.metadata.nlink),
                            (mode, Some(links)),
                            "{name}/{path}"
                        );
                        if path == "/report" || path == "/alias" {
                            assert_eq!(
                                stat.metadata.identity, before.metadata.identity,
                                "{name}/{path}"
                            );
                        }
                    }
                    let cleanup = shell
                        .exec("rm input input.alias report alias reader; find . -type f")
                        .unwrap();
                    assert_eq!(
                        (
                            cleanup.exit_code,
                            cleanup.stdout.as_str(),
                            cleanup.stderr.as_str()
                        ),
                        (0, "", ""),
                        "{name}"
                    );
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}
