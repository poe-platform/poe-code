use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::io::{Cursor, Read};

fn ok(fs: &MemoryFs, cwd: &str, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, cwd, args);
    assert_eq!(result.exit_code, 0, "{cwd} {args:?}: {}", result.stderr);
    result
}

fn entries(bytes: &[u8], format: &str) -> Vec<(String, bool, Vec<u8>)> {
    let mut entries = Vec::new();
    if format == "zip" {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            let directory = entry.is_dir();
            if directory {
                assert_eq!(entry.unix_mode().unwrap() & 0o170000, 0o040000);
                assert_eq!(entry.size(), 0);
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).expect("valid ZIP CRC");
            entries.push((entry.name().to_string(), directory, content));
        }
    } else {
        for entry in tar::Archive::new(bytes).entries().unwrap() {
            let mut entry = entry.unwrap();
            if entry.header().entry_type().is_pax_global_extensions() {
                continue;
            }
            let directory = entry.header().entry_type().is_dir();
            if directory {
                assert_eq!(entry.size(), 0);
                assert_eq!(entry.header().mode().unwrap(), 0o755);
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).unwrap();
            entries.push((
                entry.path().unwrap().to_str().unwrap().to_string(),
                directory,
                content,
            ));
        }
    }
    entries
}

#[test]
fn archives_preserve_selected_directories_before_filtering_children() {
    let fs = MemoryFs::new();
    ok(&fs, "/repo", &["init", "-b", "main"]);
    let attributes =
        "emptydir/.keep export-ignore\nomit/ export-ignore\nomit/file -export-ignore\n";
    for (path, content) in [
        (".gitattributes", attributes),
        ("emptydir/.keep", "placeholder"),
        ("nested/deep/file", "content"),
        ("omit/file", "ignored"),
    ] {
        fs.write_str(&format!("/repo/{path}"), content);
    }
    ok(&fs, "/repo", &["add", "."]);
    ok(&fs, "/repo", &["commit", "-m", "release"]);
    // Archives must use the committed tree and attributes.
    fs.write_str("/repo/.gitattributes", "* export-ignore\n");
    fs.write_str("/repo/nested/deep/file", "dirty");
    ok(&fs, "/repo", &["add", "."]);

    // Names and directory types verified against native Git tar and ZIP exports.
    for (cwd, revision, paths, names) in [
        (
            "/repo",
            "HEAD",
            vec![],
            vec![
                ".gitattributes",
                "emptydir/",
                "nested/",
                "nested/deep/",
                "nested/deep/file",
            ],
        ),
        ("/repo", "HEAD", vec!["emptydir"], vec!["emptydir/"]),
        ("/repo", "HEAD", vec!["emptydir/.keep"], vec!["emptydir/"]),
        (
            "/repo",
            "HEAD",
            vec!["nested/deep/file"],
            vec!["nested/", "nested/deep/", "nested/deep/file"],
        ),
        (
            "/repo",
            "HEAD",
            vec!["nested", "nested/deep/file"],
            vec!["nested/", "nested/deep/", "nested/deep/file"],
        ),
        ("/repo", "HEAD", vec!["omit"], vec![]),
        ("/repo", "HEAD", vec!["omit/file"], vec![]),
        ("/repo/nested", "HEAD", vec![], vec!["deep/", "deep/file"]),
        ("/repo", "HEAD:nested", vec![], vec!["deep/", "deep/file"]),
        ("/repo", "HEAD^{tree}", vec!["emptydir"], vec!["emptydir/"]),
    ] {
        for format in ["tar", "zip"] {
            for prefix in [
                "",
                "release/",
                "outer/release/",
                "release-",
                "outer/release-",
            ] {
                let prefix_arg = format!("--prefix={prefix}");
                let mut args = vec!["archive", "--format", format, &prefix_arg, revision];
                args.extend(&paths);
                let result = ok(&fs, cwd, &args);
                let bytes = result
                    .stdout_bytes
                    .unwrap_or_else(|| result.stdout.into_bytes());
                let mut expected = Vec::new();
                if prefix.ends_with('/') {
                    expected.push((prefix.to_string(), true, vec![]));
                }
                expected.extend(names.iter().map(|name| {
                    let content = match *name {
                        ".gitattributes" => attributes.as_bytes().to_vec(),
                        "nested/deep/file" | "deep/file" => b"content".to_vec(),
                        _ => vec![],
                    };
                    (format!("{prefix}{name}"), name.ends_with('/'), content)
                }));
                assert_eq!(entries(&bytes, format), expected, "{cwd} {args:?}");
                args.extend(["-o", "/repo/release.archive"]);
                ok(&fs, cwd, &args);
                assert_eq!(fs.read("/repo/release.archive").unwrap(), bytes);
            }
        }
    }
}
