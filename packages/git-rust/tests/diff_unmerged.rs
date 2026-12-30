// Expected bytes recorded from native Git 2.56.1; no host process is used by tests.
use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    if args.first() == Some(&"diff") {
        assert_eq!(result.stderr, "", "{args:?}");
    }
    result.stdout
}

fn write(fs: &MemoryFs, contents: Option<&str>) {
    if let Some(contents) = contents {
        fs.write_str("/repo/clash", contents);
        ok(fs, &["add", "clash"]);
    } else {
        ok(fs, &["rm", "clash"]);
    }
}

fn conflict(base: bool, ours: Option<&str>, theirs: Option<&str>) -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    fs.write_str("/repo/stable", "stable\n");
    if base {
        fs.write_str("/repo/clash", "base\n");
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["branch", "topic"]);
    write(&fs, ours);
    ok(&fs, &["commit", "-m", "ours"]);
    ok(&fs, &["checkout", "topic"]);
    write(&fs, theirs);
    ok(&fs, &["commit", "-m", "theirs"]);
    ok(&fs, &["checkout", "main"]);
    assert_eq!(execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code, 1);
    fs
}

fn check_conflict(base: bool, ours: Option<&str>, theirs: Option<&str>) {
    let fs = conflict(base, ours, theirs);
    let files: Vec<_> = fs.readdir_deep("/repo").into_iter()
        .map(|path| { let bytes = fs.read(&path); (path, bytes) }).collect();
    let raw = if ours.is_some() {
        ":100644 000000 b19a1e9 0000000 U\tclash\n"
    } else {
        ":000000 000000 0000000 0000000 U\tclash\n"
    };
    for alias in ["--cached", "--staged"] {
        for (extra, expected) in [
            (vec![], "* Unmerged path clash\n"),
            (vec!["HEAD"], "* Unmerged path clash\n"),
            (vec!["--", "clash"], "* Unmerged path clash\n"),
            (vec!["--", "stable"], ""),
            (vec!["--", ":(exclude)clash"], ""),
            (vec!["--", "cl*"], "* Unmerged path clash\n"),
            (vec!["--name-only"], "clash\n"),
            (vec!["--name-status"], "U\tclash\n"),
            (vec!["--raw"], raw),
            (vec!["-R", "--raw"], raw),
            (vec!["--stat"], " clash | Unmerged\n 0 files changed\n"),
            (vec!["--numstat"], "0\t0\tclash\n"),
            (vec!["--shortstat"], " 0 files changed\n"),
            (vec!["--dirstat"], ""),
            (vec!["--check"], ""),
        ] {
            let mut args = vec!["diff", alias];
            args.extend(extra);
            assert_eq!(ok(&fs, &args), expected, "{args:?}");
        }
        for flag in ["--quiet", "--exit-code"] {
            let result = execute_git_cli(&fs, "/repo", &["diff", alias, flag]);
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, if flag == "--quiet" { "" } else { "* Unmerged path clash\n" });
            assert_eq!(ok(&fs, &["diff", alias, flag, "--", "stable"]), "");
        }
    }
    for (path, bytes) in files {
        assert_eq!(fs.read(&path), bytes, "diff changed {path}");
    }

    write(&fs, Some("resolved\n"));
    let (patch, raw, status) = if ours.is_some() {
        ("diff --git a/clash b/clash\nindex b19a1e9..2ab19ae 100644\n--- a/clash\n+++ b/clash\n@@ -1 +1 @@\n-ours\n+resolved\n",
         ":100644 100644 b19a1e9 2ab19ae M\tclash\n", "M\tclash\n")
    } else {
        ("diff --git a/clash b/clash\nnew file mode 100644\nindex 0000000..2ab19ae\n--- /dev/null\n+++ b/clash\n@@ -0,0 +1 @@\n+resolved\n",
         ":000000 100644 0000000 2ab19ae A\tclash\n", "A\tclash\n")
    };
    assert_eq!(ok(&fs, &["diff", "--cached"]), patch);
    assert_eq!(ok(&fs, &["diff", "--cached", "--raw"]), raw);
    assert_eq!(ok(&fs, &["diff", "--staged", "--name-status"]), status);
    ok(&fs, &["commit", "-m", "resolved"]);
    for flag in ["--raw", "--stat", "--quiet", "--name-status"] {
        assert_eq!(ok(&fs, &["diff", "--cached", flag]), "");
    }
}

#[test]
fn cached_diff_modify_modify() {
    check_conflict(true, Some("ours\n"), Some("theirs\n"));
}

#[test]
fn cached_diff_add_add() {
    check_conflict(false, Some("ours\n"), Some("theirs\n"));
}

#[test]
fn cached_diff_delete_modify() {
    check_conflict(true, None, Some("theirs\n"));
}

#[test]
fn cached_diff_modify_delete() {
    check_conflict(true, Some("ours\n"), None);
}

#[test]
fn cached_diff_mixes_unmerged_and_ordinary_changes() {
    let fs = conflict(true, Some("ours\n"), Some("theirs\n"));
    fs.write_str("/repo/stable", "changed\n");
    ok(&fs, &["add", "stable"]);
    for (flag, expected) in [
        ("--name-status", "U\tclash\nM\tstable\n"),
        ("--stat", " clash  | Unmerged\n stable | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n"),
        ("--shortstat", " 1 file changed, 1 insertion(+), 1 deletion(-)\n"),
        ("--numstat", "0\t0\tclash\n1\t1\tstable\n"),
        ("--raw", ":100644 000000 b19a1e9 0000000 U\tclash\n:100644 100644 2bf5ad0 5ea2ed4 M\tstable\n"),
    ] {
        assert_eq!(ok(&fs, &["diff", "--cached", flag]), expected, "{flag}");
    }
    ok(&fs, &["merge", "--abort"]);
    assert_eq!(ok(&fs, &["diff", "--cached"]), "");
}
