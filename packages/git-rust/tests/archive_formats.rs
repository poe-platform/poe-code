use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::io::{Cursor, Read};

fn ok(fs: &MemoryFs, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/report", "approved\n");
    fs.write_str("/repo/forecast", "draft\n");
    fs.write("/repo/nested/雪.bin", &[0, 255, 128, 10]);
    fs.write("/repo/empty", &[]);
    ok(&fs, &["add", "-A"]);
    ok(&fs, &["commit", "-m", "release"]);
    fs.write_str("/repo/report", "uncommitted\n");
    fs
}

fn assert_zip(bytes: &[u8], prefix: &str) {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).expect("readable ZIP directory");
    assert_eq!(archive.len(), 5 + usize::from(!prefix.is_empty()));
    assert!(archive.by_name(&format!("{prefix}nested/")).unwrap().is_dir());
    for (name, expected) in [
        ("report", b"approved\n".as_slice()),
        ("forecast", b"draft\n".as_slice()),
        ("nested/雪.bin", &[0, 255, 128, 10]),
        ("empty", &[]),
    ] {
        let mut entry = archive.by_name(&format!("{prefix}{name}")).unwrap();
        let mut content = Vec::new();
        entry
            .read_to_end(&mut content)
            .expect("valid entry checksum");
        assert_eq!(content, expected);
    }
}

#[test]
fn archive_writes_zip_for_explicit_format_and_inferred_output_extension() {
    let fs = repo();
    for args in [
        vec!["--format=zip", "-o", "release.zip"],
        vec!["--format", "zip", "--output", "release.zip"],
        vec!["--output=release.zip"],
        vec!["-o", "release.zip"],
        vec!["--format=zip", "--output=release.tar"],
    ] {
        let destination = if args.contains(&"--output=release.tar") {
            "release.tar"
        } else {
            "release.zip"
        };
        let mut command = vec!["archive", "--prefix=release/"];
        command.extend(args);
        command.push("HEAD");
        ok(&fs, &command);
        assert_zip(
            &fs.read(&format!("/repo/{destination}")).unwrap(),
            "release/",
        );
    }
}

#[test]
fn archive_zip_stdout_preserves_binary_bytes() {
    let fs = repo();
    let result = ok(&fs, &["archive", "--format=zip", "HEAD"]);
    let bytes = result
        .stdout_bytes
        .unwrap_or_else(|| result.stdout.into_bytes());
    assert_zip(&bytes, "");
    ok(
        &fs,
        &["archive", "--format=zip", "-o", "release.zip", "HEAD"],
    );
    assert_eq!(fs.read("/repo/release.zip").unwrap(), bytes);
}

#[test]
fn archive_tar_is_the_default_and_explicit_format_overrides_zip_extension() {
    let fs = repo();
    let result = ok(&fs, &["archive", "HEAD"]);
    let expected = result
        .stdout_bytes
        .unwrap_or_else(|| result.stdout.into_bytes());
    assert_eq!(&expected[257..262], b"ustar");
    for args in [
        vec!["-o", "release.tar"],
        vec!["--format=tar", "-o", "release.zip"],
        vec!["--format", "tar", "-o", "release.zip"],
        vec!["-o", "release.unknown"],
    ] {
        let destination = *args.last().unwrap();
        let mut command = vec!["archive", "HEAD"];
        command.extend(&args);
        ok(&fs, &command);
        assert_eq!(fs.read(&format!("/repo/{destination}")).unwrap(), expected);
    }
}

#[test]
fn archive_rejects_unsupported_formats_without_overwriting_output() {
    let fs = repo();
    fs.write_str("/repo/release.zip", "previous release");
    for format in ["--format=rar", "--format="] {
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["archive", format, "-o", "release.zip", "HEAD"],
        );
        assert_eq!(result.exit_code, 128);
        assert!(result.stderr.contains("Unknown archive format"));
        assert!(result.stdout.is_empty());
        assert!(result.stdout_bytes.is_none());
        assert_eq!(
            fs.read_str("/repo/release.zip").unwrap(),
            "previous release"
        );
    }
}

#[test]
fn archive_zip_supports_an_empty_commit() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["commit", "--allow-empty", "-m", "empty"]);
    let result = ok(&fs, &["archive", "--format=zip", "HEAD"]);
    let bytes = result
        .stdout_bytes
        .unwrap_or_else(|| result.stdout.into_bytes());
    assert!(zip::ZipArchive::new(Cursor::new(bytes)).unwrap().is_empty());
}

#[test]
fn archive_zip_preserves_committed_symlink_types_and_targets() {
    let fs = repo();
    let target = "../nested/雪.bin";
    fs.mkdir("/repo/links").unwrap();
    fs.symlink(target, "/repo/links/report").unwrap();
    ok(&fs, &["add", "links/report"]);
    ok(&fs, &["commit", "-m", "link"]);
    assert!(ok(&fs, &["ls-tree", "-r", "HEAD"]).stdout.contains("120000 blob"));
    fs.unlink("/repo/links/report").unwrap();
    fs.symlink("changed", "/repo/links/report").unwrap();
    ok(&fs, &["add", "links/report"]);

    for prefix in ["", "release/"] {
        for explicit_format in [false, true] {
            let prefix_arg = format!("--prefix={prefix}");
            let mut args = vec!["archive", &prefix_arg, "-o", "release.zip", "HEAD"];
            if explicit_format {
                args.push("--format=zip");
            }
            ok(&fs, &args);
            let bytes = fs.read("/repo/release.zip").unwrap();
            let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
            assert_eq!(archive.len(), 7 + usize::from(!prefix.is_empty()));
            let mut entry = archive.by_name(&format!("{prefix}links/report")).unwrap();
            // unix_mode is read from the central directory's external attributes.
            assert_eq!(entry.unix_mode().unwrap() & 0o170000, 0o120000);
            let mut content = Vec::new();
            entry.read_to_end(&mut content).expect("valid ZIP CRC");
            assert_eq!(content, target.as_bytes());
        }
    }
}

#[test]
fn archive_preserves_committed_executable_bits() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    // Recorded with Git 2.56.1 and Python zipfile/tarfile: both formats
    // retain 0o111 for program (100755) and zero for document (100644).
    let files = [
        ("program", b"#!/bin/sh\nexit 0\n".as_slice(), 0o100755),
        ("document", &[0, 255, 128, 10], 0o100644),
    ];
    for (name, bytes, mode) in files {
        fs.write_with_mode(&format!("/repo/{name}"), bytes, mode);
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    let tree = ok(&fs, &["ls-tree", "HEAD"]).stdout;
    assert!(tree.contains("100755 blob"), "{tree}");
    assert!(tree.contains("100644 blob"), "{tree}");
    // The archive must use the commit, even after modes and bytes are staged.
    fs.write_with_mode("/repo/program", b"changed\n", 0o100644);
    fs.write_with_mode("/repo/document", b"changed\n", 0o100755);
    ok(&fs, &["add", "."]);

    for format in ["zip", "tar"] {
        for prefix in ["", "release/"] {
            for selected in [None, Some("program"), Some("document")] {
                let prefix_arg = format!("--prefix={prefix}");
                let mut args = vec!["archive", "--format", format, &prefix_arg, "HEAD"];
                args.extend(selected);
                let result = ok(&fs, &args);
                let bytes = result
                    .stdout_bytes
                    .unwrap_or_else(|| result.stdout.into_bytes());
                args.extend(["-o", "release.archive"]);
                ok(&fs, &args);
                assert_eq!(fs.read("/repo/release.archive").unwrap(), bytes);

                let mut entries = Vec::new();
                if format == "zip" {
                    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
                    for index in 0..archive.len() {
                        let mut entry = archive.by_index(index).unwrap();
                        if entry.is_dir() {
                            continue;
                        }
                        let mut content = Vec::new();
                        entry.read_to_end(&mut content).expect("valid ZIP CRC");
                        entries.push((
                            entry.name().to_string(),
                            content,
                            entry.unix_mode().unwrap() & 0o111,
                        ));
                    }
                } else {
                    let mut archive = tar::Archive::new(bytes.as_slice());
                    for entry in archive.entries().unwrap() {
                        let mut entry = entry.unwrap();
                        if !entry.header().entry_type().is_file() {
                            continue;
                        }
                        let mut content = Vec::new();
                        entry.read_to_end(&mut content).unwrap();
                        entries.push((
                            entry.path().unwrap().to_str().unwrap().to_string(),
                            content,
                            entry.header().mode().unwrap() & 0o111,
                        ));
                    }
                }
                let mut expected = files
                    .iter()
                    .filter(|(name, _, _)| selected.is_none_or(|selected| selected == *name))
                    .map(|(name, bytes, mode)| {
                        (format!("{prefix}{name}"), bytes.to_vec(), mode & 0o111)
                    })
                    .collect::<Vec<_>>();
                entries.sort();
                expected.sort();
                assert_eq!(entries, expected, "{args:?}");
            }
        }
    }
}
