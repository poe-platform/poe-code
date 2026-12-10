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
