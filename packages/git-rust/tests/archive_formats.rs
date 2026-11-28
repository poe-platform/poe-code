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
    assert_eq!(archive.len(), 4);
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
