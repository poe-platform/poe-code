use git_rust::{CliResult, MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    for (path, content) in [
        ("report", "approved\n"),
        ("forecast", "draft\n"),
        ("reports/annual.txt", "annual\n"),
        ("reports/nested/monthly.txt", "monthly\n"),
        ("reports-draft/private.txt", "private\n"),
        ("-report", "option-like\n"),
    ] {
        fs.write_str(&format!("/repo/{path}"), content);
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    fs.write_str("/repo/report", "uncommitted\n");
    fs.write_str("/repo/untracked", "not committed\n");
    fs
}

fn entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut entries = Vec::new();
    let mut offset = 0;
    while offset + 512 <= bytes.len() && bytes[offset] != 0 {
        let header = &bytes[offset..offset + 512];
        let name = std::str::from_utf8(&header[..100])
            .unwrap()
            .trim_end_matches('\0');
        let size = usize::from_str_radix(
            std::str::from_utf8(&header[124..136])
                .unwrap()
                .trim_matches(['\0', ' ']),
            8,
        )
        .unwrap();
        entries.push((
            name.to_string(),
            bytes[offset + 512..offset + 512 + size].to_vec(),
        ));
        offset += 512 + size.div_ceil(512) * 512;
    }
    entries
}

#[test]
fn archive_selects_only_the_committed_report_for_file_and_stdout() {
    let fs = repo();
    ok(
        &fs,
        &[
            "archive",
            "--format=tar",
            "-o",
            "release.tar",
            "HEAD",
            "report",
        ],
    );
    let bytes = fs.read("/repo/release.tar").unwrap();
    assert_eq!(
        entries(&bytes),
        vec![("report".into(), b"approved\n".to_vec())]
    );
    let result = ok(&fs, &["archive", "HEAD", "report"]);
    assert_eq!(
        result
            .stdout_bytes
            .unwrap_or_else(|| result.stdout.into_bytes()),
        bytes
    );
}

#[test]
fn archive_selects_directories_globs_and_multiple_paths_without_duplicates() {
    let fs = repo();
    for (paths, expected) in [
        (
            vec!["reports"],
            vec!["reports/annual.txt", "reports/nested/monthly.txt"],
        ),
        (
            vec!["reports/"],
            vec!["reports/annual.txt", "reports/nested/monthly.txt"],
        ),
        (vec!["./report"], vec!["report"]),
        (vec!["rep?rt"], vec!["report"]),
        (
            vec!["reports/*.txt"],
            vec!["reports/annual.txt", "reports/nested/monthly.txt"],
        ),
        (vec!["reports/n*"], vec!["reports/nested/monthly.txt"]),
        (
            vec!["report", "reports", "report"],
            vec!["report", "reports/annual.txt", "reports/nested/monthly.txt"],
        ),
        (vec!["--", "-report"], vec!["-report"]),
    ] {
        let mut args = vec!["archive", "--prefix=release/", "-o", "release.tar", "HEAD"];
        args.extend(&paths);
        ok(&fs, &args);
        assert_eq!(
            entries(&fs.read("/repo/release.tar").unwrap())
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>(),
            expected
                .into_iter()
                .map(|name| format!("release/{name}"))
                .collect::<Vec<_>>(),
            "{paths:?}",
        );
    }
}

#[test]
fn archive_without_paths_still_exports_the_whole_commit() {
    let fs = repo();
    for paths in [vec![], vec!["."], vec!["--"]] {
        let mut args = vec!["archive", "-o", "release.tar", "HEAD"];
        args.extend(paths);
        ok(&fs, &args);
        assert_eq!(entries(&fs.read("/repo/release.tar").unwrap()).len(), 6);
    }
}

#[test]
fn archive_paths_are_relative_to_the_current_directory() {
    let fs = repo();
    for (paths, expected) in [
        (vec![], vec!["annual.txt", "nested/monthly.txt"]),
        (vec!["annual.txt"], vec!["annual.txt"]),
    ] {
        let mut args = vec![
            "-C",
            "reports",
            "archive",
            "--format",
            "tar",
            "-o",
            "release.tar",
            "HEAD",
        ];
        args.extend(paths);
        ok(&fs, &args);
        assert_eq!(
            entries(&fs.read("/repo/reports/release.tar").unwrap())
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>(),
            expected,
        );
    }
}

#[test]
fn archive_rejects_unmatched_paths_before_writing_archive_bytes() {
    let fs = repo();
    for path in ["missing", "untracked", "reports/no-match*"] {
        fs.write_str("/repo/release.tar", "previous archive");
        for output in [vec![], vec!["-o", "release.tar"]] {
            let mut args = vec!["archive"];
            args.extend(output);
            args.extend(["HEAD", "report", path]);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 128, "{args:?}");
            assert_eq!(
                result.stderr,
                format!("fatal: pathspec '{path}' did not match any files\n")
            );
            assert!(result.stdout.is_empty());
            assert!(result.stdout_bytes.is_none());
            assert_eq!(
                fs.read_str("/repo/release.tar").unwrap(),
                "previous archive"
            );
        }
    }
}
