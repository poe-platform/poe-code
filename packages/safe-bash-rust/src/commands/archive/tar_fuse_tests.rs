use super::*;
use crate::vfs::MemoryVfs;

fn run(fs: &dyn FuseFileSystem, args: &[&str]) -> BuiltinOutcome {
    try_run_archive_command(
        "tar",
        &args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
        fs,
        &ExecutionBudget::default(),
    )
    .unwrap()
}

#[test]
fn tar_creation_publishes_readable_members_and_reports_each_missing_input() {
    for ignore in [false, true] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        write_operand(
            &fs,
            &ExecutionBudget::default(),
            "/good",
            b"payload",
            FuseCreateFlag::Write,
        )
        .unwrap();
        let mut args = vec!["-cf", "archive", "missing", "good", "absent"];
        if ignore {
            args.push("--ignore-failed-read");
        }
        let result = run(&fs, &args);
        let warning = if ignore { "Warning: " } else { "" };
        let mut expected = format!(
            "tar: missing: {warning}Cannot stat: No such file or directory\ntar: absent: {warning}Cannot stat: No such file or directory\n"
        );
        if !ignore {
            expected.push_str("tar: Exiting with failure status due to previous errors\n");
        }
        assert_eq!(result.exit_code, if ignore { 0 } else { 2 });
        assert_eq!(result.stderr, expected);
        assert_eq!(run(&fs, &["-tf", "archive"]).stdout, "good\n");
        assert_eq!(run(&fs, &["-xOf", "archive"]).stdout, "payload");
    }
}

#[test]
fn tar_keeps_missing_input_diagnostics_when_publication_hits_quota() {
    let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
        max_total_bytes: 16,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let budget = ExecutionBudget::default();
    write_operand(&fs, &budget, "/good", b"payload", FuseCreateFlag::Write).unwrap();
    let result = run(&fs, &["-cf", "archive", "missing", "good"]);
    assert_eq!(result.exit_code, 2);
    assert!(
        result
            .stderr
            .starts_with("tar: missing: Cannot stat: No such file or directory\ntar: "),
        "{}",
        result.stderr
    );
    assert!(result.stderr.contains("ENOSPC:"), "{}", result.stderr);
    assert!(operand_stat(&fs, &budget, "/archive", true).is_err());
    assert_eq!(collect_operand(&fs, &budget, "/good").unwrap(), b"payload");
}

#[test]
fn tar_all_missing_creation_still_publishes_a_valid_empty_archive() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let result = run(&fs, &["-cf", "archive", "missing"]);
    assert_eq!(result.exit_code, 2);
    assert_eq!(
        result.stderr,
        "tar: missing: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors\n"
    );
    let listed = run(&fs, &["-tf", "archive"]);
    assert_eq!(
        (listed.exit_code, listed.stdout, listed.stderr),
        (0, String::new(), String::new())
    );
}

#[test]
fn tar_creation_skips_a_missing_dereferenced_child_and_keeps_its_directory() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let directory = run_fuse_future(fs.mkdir(fs.root(), b"dir", None, &Default::default()))
        .unwrap()
        .entry;
    let link = run_fuse_future(fs.symlink(directory.ino, b"link", b"missing", &Default::default()))
        .unwrap();
    fs.forget(link.ino, 1).unwrap();
    fs.forget(directory.ino, 1).unwrap();
    let result = run(&fs, &["-chf", "archive", "dir"]);
    assert_eq!(result.exit_code, 2);
    assert_eq!(
        result.stderr,
        "tar: dir/link: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors\n"
    );
    assert_eq!(run(&fs, &["-tf", "archive"]).stdout, "dir/\n");
}

#[test]
fn tar_publication_preserves_existing_mode_and_hardlink_contents() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let budget = ExecutionBudget::default();
    write_operand(&fs, &budget, "/good", b"payload", FuseCreateFlag::Write).unwrap();
    write_operand(&fs, &budget, "/archive", b"original", FuseCreateFlag::Write).unwrap();
    let entry = fs
        .lookup(fs.root(), b"archive", &Default::default())
        .unwrap();
    run_fuse_future(fs.setattr(
        entry.ino,
        &FuseAttributes {
            mode: Some(0o640),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    let alias =
        run_fuse_future(fs.link(entry.ino, fs.root(), b"alias", &Default::default())).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert_eq!(run(&fs, &["-cf", "archive", "good"]).exit_code, 0);
    assert_eq!(
        operand_stat(&fs, &budget, "/archive", true)
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o640
    );
    assert_eq!(
        collect_operand(&fs, &budget, "/alias").unwrap(),
        b"original"
    );
    assert_eq!(run(&fs, &["-cf", "fresh", "good"]).exit_code, 0);
    assert_eq!(
        operand_stat(&fs, &budget, "/fresh", true)
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o666
    );
}

#[test]
fn tar_ordinary_reads_ignore_trailing_data_but_mutations_reject_it() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let budget = ExecutionBudget::default();
    write_operand(&fs, &budget, "/good", b"payload", FuseCreateFlag::Write).unwrap();
    assert_eq!(run(&fs, &["-cf", "archive", "good"]).exit_code, 0);
    let archive = collect_operand(&fs, &budget, "/archive").unwrap();
    for suffix in [b"trailing".as_slice(), &[0, 0, 0], archive.as_slice()] {
        let bytes = [archive.as_slice(), suffix].concat();
        write_operand(&fs, &budget, "/archive", &bytes, FuseCreateFlag::Write).unwrap();
        let listed = run(&fs, &["-tf", "archive"]);
        assert_eq!(
            (listed.exit_code, listed.stdout, listed.stderr),
            (0, "good\n".into(), String::new())
        );
        let extracted = run(&fs, &["-xOf", "archive"]);
        assert_eq!(
            (extracted.exit_code, extracted.stdout, extracted.stderr),
            (0, "payload".into(), String::new())
        );
        write_operand(&fs, &budget, "/clean", &archive, FuseCreateFlag::Write).unwrap();
        for args in [
            &["-rf", "archive", "good"][..],
            &["-uf", "archive", "good"],
            &["--delete", "-f", "archive", "good"],
            &["-Af", "archive", "clean"],
        ] {
            assert_eq!(run(&fs, args).exit_code, 2);
            assert_eq!(collect_operand(&fs, &budget, "/archive").unwrap(), bytes);
        }
    }
}

fn hardlink_archive(fs: &dyn FuseFileSystem, members: &[(&str, u8, &str, &[u8])]) {
    let mut bytes = Vec::new();
    for &(name, typeflag, linkname, content) in members {
        tar_format::write_member(
            &mut bytes,
            &TarEntry {
                name: name.into(),
                typeflag,
                linkname: linkname.into(),
                content: content.into(),
                mode: 0o644,
                mtime_ns: 0,
                atime_ns: None,
                uid: 0,
                gid: 0,
            },
            "ustar",
            ["", ""],
        )
        .unwrap();
    }
    bytes.resize(bytes.len() + 1024, 0);
    write_operand(
        fs,
        &ExecutionBudget::default(),
        "/archive",
        &bytes,
        FuseCreateFlag::Write,
    )
    .unwrap();
}

#[test]
fn tar_hardlink_existing_target_matches_recorded_gnu_135() {
    // Recorded GNU tar 1.35: alias -> target succeeds with a pre-existing
    // regular target, and both names retain its inode and PAYLOAD bytes.
    for (prefix, flags, extracted_prefix) in [
        ("", "", ""),
        ("dir/", "", "dir/"),
        ("dir/", "--strip-components=1", ""),
        ("dir/", "--transform=s/dir/other/", "other/"),
    ] {
        for selected_only in [false, true] {
            let storage = MemoryVfs::new();
            let fs = storage.fuse();
            let mut shell = crate::Shell::new(
                std::sync::Arc::new(storage.fuse()),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    mode: crate::BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            assert_eq!(shell.exec("mkdir -p out/dir out/other; printf PAYLOAD > out/other/target; printf PAYLOAD > out/target; printf PAYLOAD > out/dir/target; printf OLD > out/alias; printf OLD > out/dir/alias").unwrap().exit_code, 0);
            let target = format!("{prefix}target");
            let alias = format!("{prefix}alias");
            let mut members = vec![];
            if selected_only {
                members.push((target.as_str(), b'0', "", b"ARCHIVED".as_slice()));
            }
            members.push((alias.as_str(), b'1', target.as_str(), b"".as_slice()));
            hardlink_archive(&fs, &members);
            let base = format!("/out/{extracted_prefix}");
            let before = operand_stat(
                &fs,
                &ExecutionBudget::default(),
                &format!("{base}target"),
                false,
            )
            .unwrap();
            let result = shell
                .exec(&format!(
                    "tar -xf archive -C out {flags} {}",
                    if selected_only { &alias } else { "" }
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "")
            );
            assert!(!result.used_typescript_bridge);
            for name in ["target", "alias"] {
                let path = format!("{base}{name}");
                let stat = operand_stat(&fs, &ExecutionBudget::default(), &path, false).unwrap();
                assert_eq!(stat.metadata.identity, before.metadata.identity);
                assert_eq!(stat.metadata.nlink, Some(2));
                assert_eq!(
                    collect_operand(&fs, &ExecutionBudget::default(), &path).unwrap(),
                    b"PAYLOAD"
                );
            }
        }
    }
}

#[test]
fn tar_hardlinks_keep_backward_links_and_reject_missing_forward_links_and_cycles() {
    for (members, allowed) in [
        (
            vec![
                ("target", b'0', "", b"PAYLOAD".as_slice()),
                ("alias", b'1', "target", b"".as_slice()),
            ],
            true,
        ),
        (
            vec![
                ("alias", b'1', "target", b"".as_slice()),
                ("target", b'0', "", b"PAYLOAD".as_slice()),
            ],
            false,
        ),
        (vec![("alias", b'1', "alias", b"".as_slice())], false),
        (
            vec![
                ("alias", b'1', "target", b"".as_slice()),
                ("target", b'1', "alias", b"".as_slice()),
            ],
            false,
        ),
    ] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        hardlink_archive(&fs, &members);
        let result = run(&fs, &["-xf", "archive"]);
        assert_eq!(
            result.exit_code,
            if allowed { 0 } else { 2 },
            "{}",
            result.stderr
        );
        if allowed {
            assert_eq!(
                collect_operand(&fs, &ExecutionBudget::default(), "/alias").unwrap(),
                b"PAYLOAD"
            );
            assert_eq!(
                operand_stat(&fs, &ExecutionBudget::default(), "/target", false)
                    .unwrap()
                    .metadata
                    .identity,
                operand_stat(&fs, &ExecutionBudget::default(), "/alias", false)
                    .unwrap()
                    .metadata
                    .identity
            );
        } else {
            assert!(operand_stat(&fs, &ExecutionBudget::default(), "/alias", false).is_err());
        }
    }
}

#[test]
fn tar_hardlinks_reject_unsafe_existing_targets_without_replacing_destination() {
    for target in [
        "../outside/target",
        "escape/target",
        "symlink",
        "cycle",
        "directory",
    ] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let mut shell = crate::Shell::new(
            std::sync::Arc::new(storage.fuse()),
            crate::ShellOptions {
                cwd: Some("/".into()),
                mode: crate::BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("mkdir -p out/directory outside; printf PAYLOAD > outside/target; printf KEEP > out/alias; ln -s ../outside out/escape; ln -s ../outside/target out/symlink; ln -s cycle out/cycle").unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        hardlink_archive(&fs, &[("alias", b'1', target, b"")]);
        let result = run(&fs, &["-xf", "archive", "-C", "out"]);
        assert_eq!(result.exit_code, 2, "{target}: {}", result.stderr);
        assert_eq!(
            collect_operand(&fs, &ExecutionBudget::default(), "/out/alias").unwrap(),
            b"KEEP"
        );
        assert_eq!(
            operand_stat(&fs, &ExecutionBudget::default(), "/outside/target", false)
                .unwrap()
                .metadata
                .nlink,
            Some(1)
        );
    }
}

struct ChangedHardlinkFs {
    inner: crate::vfs::memory::MemoryFuse,
    change_parent: bool,
}

macro_rules! delegate_hardlink_fs {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}

impl FuseFileSystem for ChangedHardlinkFs {
    delegate_hardlink_fs! {
        root() -> FuseInode;
        destroy() -> FuseFuture<'_, ()>;
        lookup(parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn open_snapshot<'a>(
        &'a self,
        ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open_snapshot(ino, options)
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.unlink(parent, name, options)
    }
    fn link<'a>(
        &'a self,
        ino: FuseInode,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            if self.change_parent {
                rename_fuse_path(
                    &self.inner,
                    b"/out/dir",
                    b"/moved",
                    false,
                    &Default::default(),
                )
                .await?;
                symlink_fuse_path(&self.inner, b"../outside", b"/out/dir", &Default::default())
                    .await?;
            } else {
                rename_fuse_path(
                    &self.inner,
                    b"/out/dir/target",
                    b"/moved",
                    false,
                    &Default::default(),
                )
                .await?;
                write_fuse_file(
                    &self.inner,
                    b"/out/dir/target",
                    b"REPLACEMENT",
                    &Default::default(),
                )
                .await?;
            }
            self.inner.link(ino, parent, name, options).await
        })
    }
}

#[test]
fn tar_hardlink_rechecks_source_identity_and_ancestry_at_commit() {
    for change_parent in [false, true] {
        let storage = MemoryVfs::new();
        let fs = ChangedHardlinkFs {
            inner: storage.fuse(),
            change_parent,
        };
        let mut shell = crate::Shell::new(
            std::sync::Arc::new(storage.fuse()),
            crate::ShellOptions {
                cwd: Some("/".into()),
                mode: crate::BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("mkdir -p out/dir outside; printf PAYLOAD > out/dir/target; printf KEEP > out/alias; printf OUTSIDE > outside/target").unwrap().exit_code, 0);
        hardlink_archive(&fs.inner, &[("alias", b'1', "dir/target", b"")]);
        let before =
            operand_stat(&fs.inner, &ExecutionBudget::default(), "/out/alias", false).unwrap();
        let result = run(&fs, &["-xf", "archive", "-C", "out"]);
        assert_eq!(result.exit_code, 2, "{}", result.stderr);
        assert!(result.stderr.contains("EAGAIN"), "{}", result.stderr);
        assert_eq!(
            operand_stat(&fs.inner, &ExecutionBudget::default(), "/out/alias", false)
                .unwrap()
                .revision,
            before.revision
        );
        assert_eq!(
            collect_operand(&fs.inner, &ExecutionBudget::default(), "/out/alias").unwrap(),
            b"KEEP"
        );
        assert_eq!(
            operand_stat(
                &fs.inner,
                &ExecutionBudget::default(),
                "/outside/target",
                false
            )
            .unwrap()
            .metadata
            .nlink,
            Some(1)
        );
    }
}
