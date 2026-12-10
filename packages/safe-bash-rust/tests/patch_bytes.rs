use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

const REPLACEMENT: &[u8] = b"--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";

#[test]
fn ascii_hunks_preserve_every_untouched_byte() {
    for command in [
        "patch -f -i input.patch target",
        "cat input.patch | patch -f target",
    ] {
        let (mut sh, fs) = shell();
        let tail: Vec<u8> = (0..=255).chain("\u{e080}\u{e0ff} 🦀".bytes()).collect();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/target";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &[b"old\n".as_slice(), &tail].concat(),
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.patch";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                REPLACEMENT,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/target",
                &Default::default()
            ))
            .unwrap(),
            [b"new\n".as_slice(), &tail].concat()
        );
    }
}

#[test]
fn all_patch_formats_preserve_hunk_bytes_reverse_and_rejects() {
    for patch in [
        b"--- target\n+++ target\n@@ -1 +1 @@\n-old\n+\0\xff\x80\xc0\n".as_slice(),
        b"1c1\n< old\n---\n> \0\xff\x80\xc0\n",
        b"*** target\n--- target\n***************\n*** 1 ****\n! old\n--- 1 ----\n! \0\xff\x80\xc0\n",
    ] {
        for (option, input, expected, status) in [
            ("", b"old\n".as_slice(), b"\0\xff\x80\xc0\n".as_slice(), 0),
            ("-R", b"\0\xff\x80\xc0\n", b"old\n", 0),
            ("", b"other\n", b"other\n", 1),
        ] {
            let (mut sh, fs) = shell();
            run_fuse_future(async { let fixture_fs = fs.fuse(); let fixture_path = "/work/target"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), input, &Default::default()).await }).unwrap();
            run_fuse_future(async { let fixture_fs = fs.fuse(); let fixture_path = "/work/input.patch"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), patch, &Default::default()).await }).unwrap();
            let result = sh.exec(&format!("patch -f {option} -i input.patch target")).unwrap();
            assert_eq!(result.exit_code, status, "{}", result.stderr);
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/work/target", &Default::default())).unwrap(), expected);
            if status == 1 {
                assert!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/work/target.rej", &Default::default())).unwrap().windows(5).any(|w| w == b"\0\xff\x80\xc0\n"));
            }
        }
    }
}

#[test]
fn patch_output_backup_and_reject_keep_raw_bytes() {
    for option in ["-b", "--atomic", "-o output", "-o - > output"] {
        let (mut sh, fs) = shell();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/target";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"old\n\0\xff\n",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/output";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"previous\0\xff",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.patch";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                REPLACEMENT,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let result = sh
            .exec(&format!("patch -f -i input.patch target {option}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                (if option.starts_with("-o") {
                    "/work/output"
                } else {
                    "/work/target"
                })
                .as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"new\n\0\xff\n"
        );
        if option == "-b" {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/work/target.orig",
                    &Default::default()
                ))
                .unwrap(),
                b"old\n\0\xff\n"
            );
        }
        if option.starts_with("-o") {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/work/target",
                    &Default::default()
                ))
                .unwrap(),
                b"old\n\0\xff\n"
            );
        }
    }
}

#[test]
fn raw_filename_bytes_are_rejected_without_replacing_targets() {
    for name in [
        b"bad\0name".as_slice(),
        b"bad\xff",
        b"\"bad\\377\"",
        b"\"bad\\000name\"",
    ] {
        let (mut sh, fs) = shell();
        let patch = [
            b"--- ".as_slice(),
            name,
            b"\n+++ target\n@@ -1 +1 @@\n-old\n+new\n",
        ]
        .concat();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/target";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"old\n",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.patch";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &patch,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let result = sh.exec("patch -f -i input.patch target").unwrap();
        assert_eq!(result.exit_code, 2, "{name:?}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/target",
                &Default::default()
            ))
            .unwrap(),
            b"old\n"
        );
    }
}

#[test]
fn literal_private_unicode_is_distinct_from_raw_bytes_in_paths_and_content() {
    let (mut sh, fs) = shell();
    let name = "\u{e080}🦀";
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = &format!("/work/{name}");
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            "\u{e080}\n".as_bytes(),
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let patch = format!("--- {name}\n+++ {name}\n@@ -1 +1 @@\n-\u{e080}\n+\u{e0ff}\n");
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.patch";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            patch.as_bytes(),
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = sh.exec("patch -f -i input.patch").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            (&format!("/work/{name}")).as_bytes(),
            &Default::default()
        ))
        .unwrap(),
        "\u{e0ff}\n".as_bytes()
    );
}

#[test]
fn binary_hunks_preserve_carriage_returns_and_missing_final_newlines() {
    for (option, input, patch, expected) in [
        ("--binary", b"old\r\n".as_slice(), b"--- target\r\n+++ target\r\n@@ -1 +1 @@\r\n-old\r\n+\0\xff\r\n".as_slice(), b"\0\xff\r\n".as_slice()),
        ("", b"old", b"--- target\n+++ target\n@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+\0\xff\n\\ No newline at end of file\n", b"\0\xff"),
    ] {
        let (mut sh, fs) = shell();
        run_fuse_future(async { let fixture_fs = fs.fuse(); let fixture_path = "/work/target"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), input, &Default::default()).await }).unwrap();
        run_fuse_future(async { let fixture_fs = fs.fuse(); let fixture_path = "/work/input.patch"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), patch, &Default::default()).await }).unwrap();
        let result = sh.exec(&format!("patch -f {option} -i input.patch target")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/work/target", &Default::default())).unwrap(), expected);
    }
}

#[test]
fn malformed_input_and_failed_publication_preserve_binary_target() {
    let (mut sh, fs) = shell();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/target";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"old\n\0\xff\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.patch";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert_eq!(
        sh.exec("patch -f -i input.patch target").unwrap().exit_code,
        0
    );
    for patch in [b"\0\xff".as_slice(), b"1c1\n< old\n---\n"] {
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.patch";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                patch,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        assert_eq!(
            sh.exec("patch -f -i input.patch target").unwrap().exit_code,
            2
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/target",
                &Default::default()
            ))
            .unwrap(),
            b"old\n\0\xff\n"
        );
    }
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: 8,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/target",
        b"old\n\0\xff\n",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = sh.exec("patch -f target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-old\n+too-long\nPATCH").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
        b"old\n\0\xff\n"
    );
}

#[test]
fn failed_atomic_preflight_preserves_all_files_and_directories() {
    for input in [b"other\n".as_slice(), b"bad\0text\n", b"\xff\xfe\n"] {
        for existing_reject in [false, true] {
            for first in [
                "--- first\n+++ first\n@@ -1 +1 @@\n-old\n+new\n",
                "--- /dev/null\n+++ nested/new\n@@ -0,0 +1 @@\n+new\n",
            ] {
                let (mut sh, fs) = shell();
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = "/work/first";
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        b"old\n",
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = "/work/first.orig";
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        b"previous backup\n",
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = "/work/second";
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        input,
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
                if existing_reject {
                    run_fuse_future(async {
                        let fixture_fs = fs.fuse();
                        let fixture_path = "/work/second.rej";
                        mkdir_fuse_path(
                            &fixture_fs,
                            dirname_posix_path(fixture_path).as_bytes(),
                            &FuseMkdirPathOptions {
                                recursive: true,
                                ..Default::default()
                            },
                        )
                        .await?;
                        write_fuse_file(
                            &fixture_fs,
                            fixture_path.as_bytes(),
                            b"keep previous rejects\n",
                            &Default::default(),
                        )
                        .await
                    })
                    .unwrap();
                }
                let patch = format!("{first}--- second\n+++ second\n@@ -1 +1 @@\n-old\n+new\n");
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = "/work/change";
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        patch.as_bytes(),
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
                let before = fs.export_entries().unwrap();
                let result = sh.exec("patch --atomic -b < change").unwrap();
                assert_eq!(result.exit_code, 1, "{}", result.stderr);
                assert_eq!(fs.export_entries().unwrap(), before);
                assert!(!result.stdout.contains("saving rejects"));
            }
        }
    }
}
