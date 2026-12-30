use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::io::Cursor;

fn ok(fs: &MemoryFs, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result
}

fn commit_id(bytes: &[u8], format: &str) -> Option<String> {
    if format == "zip" {
        let archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        return (!archive.comment().is_empty())
            .then(|| String::from_utf8(archive.comment().to_vec()).unwrap());
    }
    for entry in tar::Archive::new(bytes).entries().unwrap() {
        let mut entry = entry.unwrap();
        if entry.header().entry_type().is_pax_global_extensions() {
            for extension in entry.pax_extensions().unwrap().unwrap() {
                let extension = extension.unwrap();
                if extension.key().unwrap() == "comment" {
                    return Some(extension.value().unwrap().to_string());
                }
            }
        }
    }
    None
}

#[test]
fn archives_identify_the_selected_commit_including_tags_and_path_filters() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/report", "approved\n");
    fs.write_str("/repo/dir/nested", "nested\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    let first = ok(&fs, &["rev-parse", "HEAD"]).stdout.trim().to_string();
    ok(&fs, &["tag", "lightweight"]);
    ok(&fs, &["tag", "-a", "annotated", "-m", "release"]);
    ok(&fs, &["commit", "--allow-empty", "-m", "next"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]).stdout.trim().to_string();
    assert_ne!(first, head);

    // Git records the commit, not the tag or tree ID, even for an unchanged tree.
    for format in ["tar", "zip"] {
        for (revision, expected) in [
            ("HEAD", &head),
            ("HEAD~1", &first),
            (first.as_str(), &first),
            ("lightweight", &first),
            ("annotated", &first),
        ] {
            for prefix in ["", "release/"] {
                for selection in [None, Some("report"), Some("dir")] {
                    let prefix_arg = format!("--prefix={prefix}");
                    let mut args = vec!["archive", "--format", format, &prefix_arg, revision];
                    args.extend(selection);
                    let result = ok(&fs, &args);
                    let bytes = result
                        .stdout_bytes
                        .unwrap_or_else(|| result.stdout.into_bytes());
                    assert_eq!(
                        commit_id(&bytes, format).as_ref(),
                        Some(expected),
                        "{args:?}"
                    );
                    args.extend(["-o", "release.archive"]);
                    ok(&fs, &args);
                    assert_eq!(fs.read("/repo/release.archive").unwrap(), bytes);
                }
            }
        }
    }
}

#[test]
fn tree_only_archives_have_no_commit_id_but_empty_commits_do() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/dir/report", "approved\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    let tree = ok(&fs, &["rev-parse", "HEAD^{tree}"])
        .stdout
        .trim()
        .to_string();
    ok(&fs, &["tag", "-a", "tree-tag", &tree, "-m", "tree"]);
    for format in ["tar", "zip"] {
        for revision in ["HEAD^{tree}", "HEAD:dir", tree.as_str(), "tree-tag"] {
            let result = ok(
                &fs,
                &["archive", "--format", format, "--prefix=release/", revision],
            );
            let bytes = result
                .stdout_bytes
                .unwrap_or_else(|| result.stdout.into_bytes());
            assert_eq!(commit_id(&bytes, format), None, "{format} {revision}");
        }
    }

    ok(&fs, &["rm", "-r", "dir"]);
    ok(&fs, &["commit", "-m", "empty tree"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]).stdout.trim().to_string();
    for format in ["tar", "zip"] {
        let result = ok(&fs, &["archive", "--format", format, "HEAD"]);
        let bytes = result
            .stdout_bytes
            .unwrap_or_else(|| result.stdout.into_bytes());
        assert_eq!(commit_id(&bytes, format), Some(head.clone()));
    }
}
