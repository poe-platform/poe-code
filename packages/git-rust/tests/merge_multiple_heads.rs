use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout.trim().to_string()
}

fn topics() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Audit"]);
    ok(&fs, &["config", "user.email", "audit@example.invalid"]);
    fs.write_str("/repo/base", "start\n");
    ok(&fs, &["add", "base"]);
    ok(&fs, &["commit", "-m", "base"]);
    for (branch, file, contents) in [("rates", "rate", "Rate\n"), ("fees", "fee", "Fee\n")] {
        ok(&fs, &["switch", "-c", branch]);
        fs.write_str(&format!("/repo/{file}"), contents);
        ok(&fs, &["add", file]);
        ok(&fs, &["commit", "-m", branch]);
        ok(&fs, &["switch", "main"]);
    }
    fs
}

#[test]
fn merge_includes_every_named_branch_and_parent() {
    for no_ff in [false, true] {
        let fs = topics();
        let main = ok(&fs, &["rev-parse", "main"]);
        let rates = ok(&fs, &["rev-parse", "rates"]);
        let fees = ok(&fs, &["rev-parse", "fees"]);
        let mut args = vec!["merge", "-m", "integrate", "rates", "fees"];
        if no_ff {
            args.push("--no-ff");
        }
        ok(&fs, &args);
        assert_eq!(
            ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
            "base\nfee\nrate"
        );
        assert_eq!(fs.read_str("/repo/rate").as_deref(), Some("Rate\n"));
        assert_eq!(fs.read_str("/repo/fee").as_deref(), Some("Fee\n"));
        let parents = if no_ff {
            format!("{main} {rates} {fees}")
        } else {
            format!("{rates} {fees}")
        };
        assert_eq!(ok(&fs, &["show", "-s", "--format=%P", "HEAD"]), parents);
        assert_eq!(ok(&fs, &["show", "-s", "--format=%s", "HEAD"]), "integrate");
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
    }
}

#[test]
fn invalid_later_head_and_ff_only_do_not_merge_the_first_head() {
    for args in [
        vec!["merge", "rates", "missing"],
        vec!["merge", "--ff-only", "rates", "fees"],
    ] {
        let fs = topics();
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        let index = fs.read("/repo/.git/index");
        assert_ne!(execute_git_cli(&fs, "/repo", &args).exit_code, 0);
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
        assert_eq!(fs.read("/repo/.git/index"), index);
        assert!(!fs.exists("/repo/rate"));
        assert!(!fs.exists("/repo/fee"));
        assert!(!fs.exists("/repo/.git/MERGE_HEAD"));
    }
}

#[test]
fn stopped_merges_stage_all_heads_and_commit_with_the_right_parents() {
    for squash in [false, true] {
        let fs = topics();
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        let rates = ok(&fs, &["rev-parse", "rates"]);
        let fees = ok(&fs, &["rev-parse", "fees"]);
        ok(
            &fs,
            &[
                "merge",
                if squash { "--squash" } else { "--no-commit" },
                "rates",
                "fees",
            ],
        );
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
        assert!(fs.exists("/repo/rate"));
        assert!(fs.exists("/repo/fee"));
        ok(&fs, &["commit", "-m", "integrate"]);
        assert_eq!(
            ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
            "base\nfee\nrate"
        );
        let parents = if squash {
            head
        } else {
            format!("{head} {rates} {fees}")
        };
        assert_eq!(ok(&fs, &["show", "-s", "--format=%P", "HEAD"]), parents);
    }
}

#[test]
fn conflicting_later_head_leaves_no_partial_merge() {
    let fs = topics();
    ok(&fs, &["switch", "fees"]);
    fs.write_str("/repo/rate", "conflicting rate\n");
    ok(&fs, &["add", "rate"]);
    ok(&fs, &["commit", "-m", "conflict"]);
    ok(&fs, &["switch", "main"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]);
    let index = fs.read("/repo/.git/index");
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["merge", "rates", "fees"]).exit_code,
        0
    );
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
    assert_eq!(fs.read("/repo/.git/index"), index);
    assert!(!fs.exists("/repo/rate"));
    assert!(!fs.exists("/repo/fee"));
    assert!(!fs.exists("/repo/.git/MERGE_HEAD"));
}

#[test]
fn multiple_heads_preserve_local_work_and_reject_overwrites() {
    for path in ["fee", "rate", "local"] {
        let fs = topics();
        fs.write_str(&format!("/repo/{path}"), "local edits\n");
        ok(&fs, &["add", path]);
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        let index = fs.read("/repo/.git/index");
        let result = execute_git_cli(&fs, "/repo", &["merge", "rates", "fees"]);
        if path == "local" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
                "base\nfee\nrate"
            );
            assert_eq!(ok(&fs, &["status", "--porcelain"]), "A  local");
        } else {
            assert_ne!(result.exit_code, 0, "{path}: {result:?}");
            assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
            assert_eq!(fs.read("/repo/.git/index"), index);
        }
        assert_eq!(
            fs.read_str(&format!("/repo/{path}")).as_deref(),
            Some("local edits\n")
        );
    }
}

#[test]
fn duplicate_and_ancestor_heads_fast_forward_to_the_tip() {
    let fs = topics();
    let rates = ok(&fs, &["rev-parse", "rates"]);
    ok(&fs, &["merge", "--ff-only", "main", "rates", "rates"]);
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), rates);
}

#[test]
fn three_topics_merge_into_a_diverged_main() {
    let fs = topics();
    for branch in ["taxes", "main"] {
        if branch == "taxes" {
            ok(&fs, &["switch", "-c", branch]);
        } else {
            ok(&fs, &["switch", branch]);
        }
        fs.write_str(&format!("/repo/{branch}"), branch);
        ok(&fs, &["add", branch]);
        ok(&fs, &["commit", "-m", branch]);
    }
    let parents = ["main", "rates", "fees", "taxes"]
        .map(|branch| ok(&fs, &["rev-parse", branch]))
        .join(" ");
    ok(&fs, &["merge", "rates", "fees", "taxes"]);
    assert_eq!(
        ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
        "base\nfee\nmain\nrate\ntaxes"
    );
    assert_eq!(ok(&fs, &["show", "-s", "--format=%P", "HEAD"]), parents);
}

#[test]
fn abort_restores_the_tree_after_staging_multiple_heads() {
    let fs = topics();
    let head = ok(&fs, &["rev-parse", "HEAD"]);
    ok(&fs, &["merge", "--no-commit", "rates", "fees"]);
    ok(&fs, &["merge", "--abort"]);
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
    assert!(!fs.exists("/repo/rate"));
    assert!(!fs.exists("/repo/fee"));
    assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
}

#[test]
fn sdk_merges_all_heads_without_changing_the_single_head_api() {
    let fs = topics();
    let report = git_rust::merge_many(
        &fs,
        Some("/repo"),
        "/repo/.git",
        &["rates".into(), "fees".into()],
        true,
        false,
        false,
        Some("integrate"),
        None,
        None,
        false,
    )
    .unwrap();
    assert!(report.merge_commit);
    assert_eq!(
        ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
        "base\nfee\nrate"
    );
}
