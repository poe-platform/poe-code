use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::io::Read;

#[test]
fn archive_preserves_committed_modes_and_symlinks() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_with_mode("/repo/bin/report", b"report\n", 0o100755);
    fs.write_str("/repo/document", "document\n");
    let long_target = "target/".repeat(20);
    for (name, target) in [("link", "document"), ("long-link", long_target.as_str())] {
        fs.symlink(target, &format!("/repo/{name}")).unwrap();
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    let tree = ok(&fs, &["ls-tree", "-r", "HEAD"]).stdout;
    assert!(tree.contains("100755 blob"), "{tree}");
    assert!(tree.contains("120000 blob"), "{tree}");
    fs.write_str("/repo/bin/report", "uncommitted\n");
    ok(&fs, &["add", "bin/report"]);
    for prefix in ["release/".to_string(), "long/".repeat(25)] {
        let prefix_arg = format!("--prefix={prefix}");
        ok(&fs, &["archive", &prefix_arg, "-o", "release.tar", "HEAD"]);
        let bytes = fs.read("/repo/release.tar").unwrap();
        let stdout = ok(&fs, &["archive", &prefix_arg, "HEAD"]);
        assert_eq!(
            stdout
                .stdout_bytes
                .unwrap_or_else(|| stdout.stdout.into_bytes()),
            bytes
        );
        let mut archive = tar::Archive::new(bytes.as_slice());
        let mut count = 0;
        for entry in archive.entries().unwrap() {
            let mut entry = entry.unwrap();
            if entry.header().entry_type().is_pax_global_extensions() || entry.header().entry_type().is_dir() {
                continue;
            }
            let path = entry.path().unwrap().to_string_lossy().into_owned();
            let name = path.strip_prefix(&prefix).unwrap();
            let mut content = String::new();
            entry.read_to_string(&mut content).unwrap();
            match name {
                "bin/report" | "document" => {
                    assert!(entry.header().entry_type().is_file());
                    assert_eq!(
                        entry.header().mode().unwrap(),
                        if name == "bin/report" { 0o755 } else { 0o644 }
                    );
                    assert_eq!(
                        content,
                        if name == "bin/report" {
                            "report\n"
                        } else {
                            "document\n"
                        }
                    );
                }
                "link" | "long-link" => {
                    assert!(entry.header().entry_type().is_symlink());
                    assert_eq!(entry.size(), 0);
                    assert!(content.is_empty());
                    assert_eq!(
                        entry.link_name().unwrap().unwrap().to_str().unwrap(),
                        if name == "link" {
                            "document"
                        } else {
                            &long_target
                        }
                    );
                }
                _ => panic!("unexpected entry {name}"),
            }
            count += 1;
        }
        assert_eq!(count, 4);
    }
}

#[test]
fn archive_preserves_long_names_and_payloads() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    let shared = format!("order-{}", "A".repeat(94));
    let files = [
        (format!("{shared}-east.txt"), "paid\n"),
        (format!("{shared}-west.txt"), "pending\n"),
        ("b".repeat(100), "boundary\n"),
        (format!("{}é.txt", "c".repeat(99)), "unicode\n"),
        (
            format!("{}nested/report.txt", "directory/".repeat(30)),
            "nested\n",
        ),
        ("short.txt".to_string(), "short\n"),
    ];
    for (name, content) in &files {
        fs.write_str(&format!("/repo/{name}"), content);
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    for prefix in ["", "release/"] {
        let prefix_arg = format!("--prefix={prefix}");
        ok(&fs, &["archive", &prefix_arg, "-o", "release.tar", "HEAD"]);
        let bytes = fs.read("/repo/release.tar").unwrap();
        let stdout = ok(&fs, &["archive", &prefix_arg, "HEAD"]);
        assert_eq!(
            stdout
                .stdout_bytes
                .unwrap_or_else(|| stdout.stdout.into_bytes()),
            bytes
        );
        let mut archive = tar::Archive::new(bytes.as_slice());
        let mut restored = archive
            .entries()
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().header().entry_type().is_file())
            .map(|entry| {
                let mut entry = entry.unwrap();
                let name = entry.path().unwrap().to_string_lossy().into_owned();
                let mut content = String::new();
                entry.read_to_string(&mut content).unwrap();
                (name, content)
            })
            .collect::<Vec<_>>();
        restored.sort();
        let mut expected = files
            .iter()
            .map(|(name, content)| (format!("{prefix}{name}"), content.to_string()))
            .collect::<Vec<_>>();
        expected.sort();
        assert_eq!(restored, expected);
    }
}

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
        if header[156] == b'0' {
            entries.push((
                name.to_string(),
                bytes[offset + 512..offset + 512 + size].to_vec(),
            ));
        }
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
