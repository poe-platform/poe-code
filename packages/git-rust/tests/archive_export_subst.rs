use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};

const CONTENT: &[u8] = b"\0\xffrevision=$Format:%H$\n$Format:%h|%T|%s|%an|%ae|%%|%n$\n$Format:$$Format:%H$\n$Format:%H";

fn ok(fs: &MemoryFs, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result
}

fn commit(fs: &MemoryFs, message: &str) -> String {
    ok(fs, &["add", "."]);
    ok(fs, &["commit", "-m", message]);
    ok(fs, &["rev-parse", "HEAD"]).stdout.trim().to_string()
}

fn repository() -> (MemoryFs, String) {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Archive Author"]);
    ok(&fs, &["config", "user.email", "archive@example.test"]);
    fs.write_str(
        "/repo/.gitattributes",
        "info.txt export-subst\nomit export-ignore export-subst\n",
    );
    fs.write("/repo/info.txt", CONTENT);
    fs.write("/repo/plain.txt", CONTENT);
    fs.write("/repo/omit", CONTENT);
    let oid = commit(&fs, "release");
    (fs, oid)
}

fn expanded(fs: &MemoryFs, oid: &str, subject: &str) -> Vec<u8> {
    let tree = ok(fs, &["rev-parse", &format!("{oid}^{{tree}}")]).stdout;
    [
        b"\0\xff".as_slice(),
        format!(
            "revision={oid}\n{}|{}|{subject}|Archive Author|archive@example.test|%|\n\n{oid}\n$Format:%H",
            &oid[..7], tree.trim()
        ).as_bytes(),
    ].concat()
}

fn archive(
    fs: &MemoryFs,
    format: &str,
    prefix: &str,
    revision: &str,
    paths: &[&str],
) -> BTreeMap<String, Vec<u8>> {
    let mut args = vec!["archive", "--format", format, "-o", "/out", revision];
    let prefix_arg = format!("--prefix={prefix}");
    args.push(&prefix_arg);
    args.extend(paths);
    ok(fs, &args);
    let bytes = fs.read("/out").unwrap();
    let mut entries = BTreeMap::new();
    if format == "zip" {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).unwrap();
            if entry.is_dir() {
                continue;
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).expect("valid ZIP CRC");
            entries.insert(entry.name().to_string(), content);
        }
    } else {
        for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
            let mut entry = entry.unwrap();
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).unwrap();
            entries.insert(entry.path().unwrap().to_str().unwrap().to_string(), content);
        }
    }
    entries
}

#[test]
fn archive_substitutes_committed_attributes_for_commits_and_tags() {
    let (fs, oid) = repository();
    ok(&fs, &["tag", "-a", "release", "-m", "annotated release"]);
    // Index and worktree changes must not affect archive contents or attributes.
    fs.write_str("/repo/.gitattributes", "plain.txt export-subst\n");
    fs.write_str("/repo/info.txt", "dirty\n");
    ok(&fs, &["add", "."]);
    for format in ["tar", "zip"] {
        for prefix in ["", "release/"] {
            for revision in [oid.as_str(), "HEAD", "release"] {
                for paths in [vec![], vec!["info.txt", "plain.txt"]] {
                    let entries = archive(&fs, format, prefix, revision, &paths);
                    assert_eq!(
                        entries[&format!("{prefix}info.txt")],
                        expanded(&fs, &oid, "release")
                    );
                    assert_eq!(entries[&format!("{prefix}plain.txt")], CONTENT);
                    assert!(!entries.contains_key(&format!("{prefix}omit")));
                    assert_eq!(entries.len(), if paths.is_empty() { 3 } else { 2 });
                }
            }
        }
    }
}

#[test]
fn archive_uses_selected_commits_attributes_and_leaves_trees_literal() {
    let (fs, initial) = repository();
    fs.write_str(
        "/repo/.gitattributes",
        "info.txt -export-subst\nplain.txt export-subst\nomit export-ignore\n",
    );
    let changed = commit(&fs, "changed");
    fs.write_str("/repo/.gitattributes", "");
    let absent = commit(&fs, "absent");
    for format in ["tar", "zip"] {
        for (revision, marked, subject) in [
            (initial.as_str(), Some("info.txt"), "release"),
            (changed.as_str(), Some("plain.txt"), "changed"),
            (absent.as_str(), None, "absent"),
        ] {
            for tree_only in [false, true] {
                let rev = if tree_only {
                    format!("{revision}^{{tree}}")
                } else {
                    revision.to_string()
                };
                let entries = archive(&fs, format, "", &rev, &["info.txt", "plain.txt"]);
                for path in ["info.txt", "plain.txt"] {
                    let expected = if !tree_only && marked == Some(path) {
                        expanded(&fs, revision, subject)
                    } else {
                        CONTENT.to_vec()
                    };
                    assert_eq!(entries[path], expected, "{format} {rev} {path}");
                }
            }
        }
    }
}

#[test]
fn archive_substitution_respects_independent_attribute_precedence() {
    let (fs, _) = repository();
    fs.write_str("/repo/.gitattributes", "*.txt export-subst\nplain.txt -export-subst\nnested/*.txt -export-subst\nomit export-ignore export-subst\n");
    fs.write_str("/repo/nested/.gitattributes", "*.txt export-subst\nkeep.txt -export-ignore\nreset.txt !export-subst\nvalued.txt export-subst=true\nunset.txt export-subst -export-subst\nlast.txt -export-subst export-subst\n");
    for name in ["keep", "reset", "valued", "unset", "last"] {
        fs.write_str(&format!("/repo/nested/{name}.txt"), "$Format:%H$");
    }
    let oid = commit(&fs, "precedence");
    for format in ["tar", "zip"] {
        let entries = archive(&fs, format, "release/", "HEAD", &["nested"]);
        for name in ["keep", "last"] {
            assert_eq!(
                entries[&format!("release/nested/{name}.txt")],
                oid.as_bytes()
            );
        }
        for name in ["reset", "valued", "unset"] {
            assert_eq!(
                entries[&format!("release/nested/{name}.txt")],
                b"$Format:%H$"
            );
        }
    }
}
