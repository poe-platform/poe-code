use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(profile: &str, input: &[u8]) -> (Shell, Arc<dyn FuseFileSystem>) {
    let storage = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        storage.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    let fs: Arc<dyn FuseFileSystem> = match profile {
        "memory" => storage,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: storage,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => {
            Arc::new(OverlayFuse::new(storage, Arc::new(MemoryVfs::new().fuse())).unwrap())
        }
        _ => unreachable!(),
    };
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

// Expected bytes follow recorded GNU head behavior: negative head seeks back
// over the excluded suffix on regular files, but consumes that suffix on pipes.
fn check_head(input: &[u8], flags: &str, offset: usize, end: usize, negative: bool) {
    for profile in ["memory", "mount", "overlay"] {
        for pipe in [false, true] {
            let (mut shell, fs) = fixture(profile, input);
            let command = if pipe {
                format!(
                    "cat input | {{ head -c {offset} >/dev/null && head {flags} >first && cat >rest; }}"
                )
            } else {
                format!(
                    "exec 3<input; head -c {offset} <&3 >/dev/null && head {flags} <&3 >first && cat <&3 >rest && exec 3<&-"
                )
            };
            let result = shell.exec(&command).unwrap();
            let label = format!(
                "{profile} pipe={pipe} {flags} offset={offset} len={}",
                input.len()
            );
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{label}"
            );
            assert!(!result.used_typescript_bridge, "{label}");
            let rest = if pipe && negative { input.len() } else { end };
            for (path, expected) in [
                ("/first", &input[offset..end]),
                ("/rest", &input[rest..]),
                ("/input", input),
            ] {
                let actual = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert!(
                    actual == expected,
                    "{label} {path}: got {} bytes, expected {}",
                    actual.len(),
                    expected.len()
                );
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn negative_byte_head_preserves_suffix_and_starting_offset() {
    for offset in [0, 1] {
        check_head(b"abc", "-c -1", offset, 2, true);
        check_head(b"abc", "-c -5", offset, offset, true);
    }
    check_head(b"", "-c -1", 0, 0, true);
}

#[test]
fn negative_line_head_preserves_complete_and_unterminated_records() {
    for offset in [0, 1] {
        check_head(b"A\nB\nC\n", "-n -1", offset, 4, true);
        check_head(b"A\nB\nC", "-n -1", offset, 4, true);
        check_head(b"A\nB\nC\n", "-n -5", offset, offset, true);
        check_head(b"A\0B\0C\0", "-z -n -1", offset, 4, true);
    }
}

#[test]
fn negative_head_preserves_binary_suffixes_across_read_chunks() {
    for size in [4097, 65537] {
        let input: Vec<u8> = (0..size).map(|i| [0, 255, b'\n', b'A'][i % 4]).collect();
        for offset in [0, 1] {
            for count in [1, 4096, 65536, 65537] {
                let end = offset + (size - offset).saturating_sub(count);
                check_head(&input, &format!("-c -{count}"), offset, end, true);
            }
        }
    }
    let mut input = vec![255; 65535];
    input.extend_from_slice(b"\n\0\nlast");
    check_head(&input, "-n -1", 1, 65538, true);
    check_head(&input, "-n -2", 1, 65536, true);
}

#[test]
fn positive_and_zero_head_keep_existing_file_and_pipe_consumption() {
    for offset in [0, 1] {
        check_head(b"abc", "-c 1", offset, offset + 1, false);
        check_head(b"abc", "-c 0", offset, offset, false);
        check_head(b"abc", "-c -0", offset, 3, true);
        check_head(b"A\nB\nC\n", "-n 1", offset, 2, false);
        check_head(b"A\nB\nC\n", "-n 0", offset, offset, false);
    }
}

#[test]
fn negative_head_seeks_shared_descriptors_and_rereads_changed_suffixes() {
    for profile in ["memory", "mount", "overlay"] {
        let (mut shell, fs) = fixture(profile, b"abc");
        let result = shell.exec("exec 3<>input; exec 4<&3; head -c -1 <&3; printf X >&4; cat <&3; exec 3<&-; exec 4<&-; cat input").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "ababX", ""),
            "{profile}"
        );
        let result = shell
            .exec("exec 3<input; head -q -c -1 - - <&3; cat <&3; exec 3<&-")
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "abX", ""),
            "{profile}"
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
