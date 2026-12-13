use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const PROFILES: [&str; 4] = ["memory", "mount", "overlay-lower", "overlay-upper"];

fn fixture(profile: &str, original: &str, patch: &str) -> (Shell, Arc<dyn FuseFileSystem>) {
    let storage = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(mkdir_fuse_path(
        storage.as_ref(),
        b"/work",
        &Default::default(),
    ))
    .unwrap();
    for (path, bytes) in [
        (b"/work/document".as_slice(), original),
        (b"/work/change", patch),
    ] {
        run_fuse_future(write_fuse_file(
            storage.as_ref(),
            path,
            bytes.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    run_fuse_future(setattr_fuse_path(
        storage.as_ref(),
        b"/work/document",
        &FuseAttributes {
            mode: Some(0o751),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
    let fs: Arc<dyn FuseFileSystem> = match profile {
        "memory" => storage,
        "mount" => Arc::new(
            MountFuse::new(vec![
                FuseMount {
                    path: "/".into(),
                    core: Arc::new(MemoryVfs::new().fuse()),
                    read_only: false,
                },
                FuseMount {
                    path: "/mounted".into(),
                    core: storage,
                    read_only: false,
                },
            ])
            .unwrap(),
        ),
        "overlay-lower" => {
            Arc::new(OverlayFuse::new(storage, Arc::new(MemoryVfs::new().fuse())).unwrap())
        }
        "overlay-upper" => {
            Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), storage).unwrap())
        }
        _ => unreachable!(),
    };
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some(
                if profile == "mount" {
                    "/mounted/work"
                } else {
                    "/work"
                }
                .into(),
            ),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn forward_and_reverse_patch_replace_the_path_but_retain_open_reader_bytes() {
    for profile in PROFILES {
        for (before, after, marker) in [
            ("beta\n", "GAMMA\n", ""),
            ("żółw 🦀\n", "東京 🐚\n", ""),
            ("beta", "GAMMA", "\\ No newline at end of file\n"),
        ] {
            let patch = format!(
                "--- document\n+++ document\n@@ -1 +1 @@\n-{}\n{marker}+{}\n{marker}",
                before.trim_end_matches('\n'),
                after.trim_end_matches('\n'),
            );
            for (direction, original, expected) in [("", before, after), ("-R", after, before)] {
                for atomic in ["", "--atomic"] {
                    let (mut shell, fs) = fixture(profile, original, &patch);
                    let result = shell
                        .exec(&format!(
                            "exec 3<document; patch -s {direction} {atomic} document <change; status=$?; cat <&3 >retained; exec 3<&-; exit $status"
                        ))
                        .unwrap();
                    assert_eq!(
                        result.exit_code, 0,
                        "{profile} {direction} {atomic}: {result:?}"
                    );
                    assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
                    assert_eq!(shell.exec("cat document").unwrap().stdout, expected);
                    let retained = shell.exec("cat retained").unwrap();
                    assert_eq!(retained.exit_code, 0, "{retained:?}");
                    assert_eq!(retained.stdout, original, "{profile} {direction} {atomic}");
                    assert_eq!(shell.exec("stat -c %a document").unwrap().stdout, "751\n");
                    assert_eq!(
                        shell.exec("ls -A").unwrap().stdout,
                        "change\ndocument\nretained\n"
                    );
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn separate_patch_output_and_ordinary_overwrite_keep_their_reader_semantics() {
    let patch = "--- document\n+++ document\n@@ -1 +1 @@\n-beta\n+GAMMA\n";
    for profile in PROFILES {
        for (command, expected_document, expected_reader) in [
            ("patch -s -o output document <change", "beta\n", "beta\n"),
            (
                "printf 'GAMMA\\n' >document",
                "GAMMA\n",
                if profile == "overlay-lower" {
                    "beta\n"
                } else {
                    "GAMMA\n"
                },
            ),
        ] {
            let (mut shell, fs) = fixture(profile, "beta\n", patch);
            let result = shell.exec(&format!("exec 3<document; {command}; status=$?; cat <&3 >retained; exec 3<&-; exit $status")).unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {command}: {result:?}");
            assert_eq!(
                shell.exec("cat document").unwrap().stdout,
                expected_document
            );
            assert_eq!(shell.exec("cat retained").unwrap().stdout, expected_reader);
            assert_eq!(shell.exec("stat -c %a document").unwrap().stdout, "751\n");
            if command.starts_with("patch") {
                assert_eq!(shell.exec("cat output").unwrap().stdout, "GAMMA\n");
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn cancelled_and_failed_atomic_patch_leave_paths_and_readers_unchanged() {
    let patch = "--- document\n+++ document\n@@ -1 +1 @@\n-beta\n+GAMMA\n\
                 --- document\n+++ document\n@@ -1 +1 @@\n-missing\n+replacement\n";
    for profile in PROFILES {
        let (mut shell, fs) = fixture(profile, "beta\n", patch);
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(
            shell
                .exec_cancellable("patch -s document <change", Default::default(), cancel)
                .unwrap_err()
                .contains("cancelled")
        );
        let result = shell.exec("exec 3<document; patch -s --atomic document <change; status=$?; cat <&3 >retained; exec 3<&-; exit $status").unwrap();
        assert_eq!(result.exit_code, 1, "{profile}: {result:?}");
        assert_eq!(shell.exec("cat document").unwrap().stdout, "beta\n");
        assert_eq!(shell.exec("cat retained").unwrap().stdout, "beta\n");
        assert_eq!(shell.exec("stat -c %a document").unwrap().stdout, "751\n");
        assert_eq!(
            shell.exec("ls -A").unwrap().stdout,
            "change\ndocument\nretained\n"
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
