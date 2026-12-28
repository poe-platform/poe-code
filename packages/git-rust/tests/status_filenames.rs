use git_rust::{GitIndexManager, MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs
}

#[test]
fn status_quotes_unusual_filenames_without_changing_stored_paths() {
    for (name, quoted, unquoted) in [
        ("plain.txt", "plain.txt", "plain.txt"),
        ("space name.txt", "\"space name.txt\"", "\"space name.txt\""),
        ("tab\tname.txt", "\"tab\\tname.txt\"", "\"tab\\tname.txt\""),
        (
            "line\nname.txt",
            "\"line\\nname.txt\"",
            "\"line\\nname.txt\"",
        ),
        (
            "quote\"name.txt",
            "\"quote\\\"name.txt\"",
            "\"quote\\\"name.txt\"",
        ),
        (
            "back\\slash.txt",
            "\"back\\\\slash.txt\"",
            "\"back\\\\slash.txt\"",
        ),
        ("café.txt", "\"caf\\303\\251.txt\"", "café.txt"),
        (
            "\u{feff}lead.txt",
            "\"\\357\\273\\277lead.txt\"",
            "\u{feff}lead.txt",
        ),
        (
            "café \x01\x07\x08\x0b\x0c\r\x1b\x7f.txt",
            "\"caf\\303\\251 \\001\\a\\b\\v\\f\\r\\033\\177.txt\"",
            "\"café \\001\\a\\b\\v\\f\\r\\033\\177.txt\"",
        ),
    ] {
        let fs = repository();
        let path = format!("/repo/{name}");
        fs.write_str(&path, "old\n");
        ok(&fs, &["add", "."]);
        ok(&fs, &["commit", "-m", "base"]);
        fs.write_str(&path, "new\n");
        for (config, expected) in [("true", quoted), ("false", unquoted)] {
            ok(&fs, &["config", "core.quotePath", config]);
            for option in ["--porcelain", "--porcelain=v1", "--short", "-s"] {
                assert_eq!(
                    ok(&fs, &["status", option]),
                    format!(" M {expected}\n"),
                    "{name:?}"
                );
                assert_eq!(
                    ok(&fs, &["status", option, "-uno", "--", name]),
                    format!(" M {expected}\n")
                );
            }
            assert_eq!(
                ok(&fs, &["status", "--short", "--branch"]),
                format!("## main\n M {expected}\n")
            );
        }
        assert_eq!(fs.read_str(&path).as_deref(), Some("new\n"));
        ok(&fs, &["add", name]);
        assert_eq!(ok(&fs, &["status", "--short"]), format!("M  {unquoted}\n"));
        ok(&fs, &["commit", "-m", "changed"]);
        assert_eq!(ok(&fs, &["status", "--short"]), "");
    }
}

#[test]
fn status_quotes_each_rename_endpoint_and_unmerged_path() {
    let fs = repository();
    fs.write_str("/repo/old name", "base\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["mv", "old name", "new\nname"]);
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "R  \"old name\" -> \"new\\nname\"\n"
    );
    ok(&fs, &["commit", "-m", "rename"]);
    let oid = ok(&fs, &["rev-parse", "HEAD:new\nname"]);
    GitIndexManager::acquire(&fs, "/repo/.git", |index| {
        index.delete("new\nname");
        for stage in 1..=3 {
            index.insert("new\nname", None, oid.trim(), stage);
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(ok(&fs, &["status", "--short"]), "UU \"new\\nname\"\n");
}

#[test]
fn status_quotes_untracked_directories_ignored_files_and_cached_removals() {
    let fs = repository();
    fs.write_str("/repo/.gitignore", "ignored*\n");
    fs.write_str("/repo/tracked name", "base\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["rm", "--cached", "tracked name"]);
    fs.write_str("/repo/new dir/file\tname", "new\n");
    fs.write_str("/repo/ignored\tname", "ignored\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain", "--ignored"]),
        "D  \"tracked name\"\n?? \"new dir/\"\n?? \"tracked name\"\n!! \"ignored\\tname\"\n"
    );
    assert_eq!(
        ok(&fs, &["status", "--short", "-uall"]),
        "D  \"tracked name\"\n?? \"new dir/file\\tname\"\n?? \"tracked name\"\n"
    );
    assert_eq!(
        ok(&fs, &["status", "--short", "-uno"]),
        "D  \"tracked name\"\n"
    );
}
