use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn filesystem(profile: &str) -> Arc<dyn FuseFileSystem> {
    let backing = Arc::new(MemoryVfs::new().fuse());
    match profile {
        "memory" => backing,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: backing,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => {
            Arc::new(OverlayFuse::new(backing, Arc::new(MemoryVfs::new().fuse())).unwrap())
        }
        _ => unreachable!(),
    }
}

#[test]
fn grep_unicode_literals_agree_in_default_and_text_modes() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        shell.exec("export LC_ALL=C").unwrap();
        for literal in ["ab", "é", "資料", "🙂"] {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/patterns",
                format!("{literal}\n").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for (prefix, suffix) in [("x", "y"), ("", "")] {
                let input = format!("{prefix}{literal}{suffix}\n");
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/input",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                for mode in ["", "-a"] {
                    for pattern in [format!("'{literal}'"), "-f /patterns".into()] {
                        for (output, expected) in [
                            ("-ob", format!("{}:{literal}\n", prefix.len())),
                            ("-o", format!("{literal}\n")),
                            ("-n", format!("1:{input}")),
                        ] {
                            let script = format!("grep {mode} -F {output} {pattern} /input");
                            let result = shell.exec(&script).unwrap();
                            assert_eq!(result.exit_code, 0, "{profile}: {script}: {result:?}");
                            assert_eq!(
                                stream_string_to_bytes(&result.stdout),
                                expected.as_bytes(),
                                "{profile}: {script}"
                            );
                            assert_eq!(result.stderr, "", "{profile}: {script}");
                        }
                    }
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn grep_text_does_not_match_utf8_bytes_reencoded_as_latin1() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        for literal in ["é", "資料", "🙂"] {
            let mojibake: String = literal.bytes().map(char::from).collect();
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                format!("x{mojibake}y\n").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/patterns",
                literal.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for pattern in [format!("'{literal}'"), "-f /patterns".into()] {
                let script = format!("grep -a -F -ob {pattern} /input");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 1, "{profile}: {script}: {result:?}");
                assert_eq!(result.stdout, "", "{profile}: {script}");
                assert_eq!(result.stderr, "", "{profile}: {script}");
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn grep_text_preserves_binary_records_and_original_byte_offsets() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        let input = b"\xff\0x\xc3\xa9y\n\xc3\xa9\n";
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        for (options, pattern, expected) in [
            ("-a -F -ob", "é", "3:é\n7:é\n".as_bytes()),
            (
                "--text -F -n",
                "é",
                b"1:\xff\0x\xc3\xa9y\n2:\xc3\xa9\n".as_slice(),
            ),
            ("-a -E -ob", "[é]", "3:é\n7:é\n".as_bytes()),
            ("-a -F -ob", "x", b"2:x\n".as_slice()),
            ("-a -F -z -ob", "é", "3:é\x007:é\0".as_bytes()),
        ] {
            let script = format!("grep {options} '{pattern}' /input");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{profile}: {script}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{profile}: {script}"
            );
            assert_eq!(result.stderr, "", "{profile}: {script}");
        }
        // Explicit text mode continues to admit NUL patterns from a pattern file.
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/patterns",
            b"\0\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("grep -a -F -ob -f /patterns /input").unwrap();
        assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), b"1:\0\n");
        assert_eq!(result.stderr, "");
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn grep_text_keeps_unicode_matches_split_across_read_chunks() {
    let mut first = vec![b'x'; 4095];
    first.push(0xc3);
    let input = [first.as_slice(), b"\xa9\n"].concat();
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("grep -a -F -ob 'é' /input").unwrap();
        assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            "4095:é\n".as_bytes()
        );
        assert_eq!(result.stderr, "");
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_stream(
            "grep -a -F -ob 'é'",
            [Ok(first), Ok(b"\xa9\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        "4095:é\n".as_bytes()
    );
    assert_eq!(result.stderr, "");
}
