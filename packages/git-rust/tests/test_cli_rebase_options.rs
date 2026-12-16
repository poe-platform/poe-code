use git_rust::{MemoryFs, execute_git_cli};
fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}
fn save(fs: &MemoryFs, path: &str, text: &str, message: &str) -> String {
    fs.write_str(&format!("/repo/{path}"), text);
    ok(fs, &["add", path]);
    ok(fs, &["commit", "-m", message]);
    ok(fs, &["rev-parse", "HEAD"]).trim().into()
}
fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Configured"]);
    ok(&fs, &["config", "user.email", "configured@example.com"]);
    save(&fs, "base", "base\n", "base");
    ok(&fs, &["checkout", "-b", "topic"]);
    fs
}
#[test]
fn interactive_editor_reorders_drops_and_stops_for_edit() {
    let fs = repo();
    let first = save(&fs, "first", "first\n", "first");
    let dropped = save(&fs, "dropped", "dropped\n", "dropped");
    let last = save(&fs, "last", "last\n", "last");
    fs.write_str(
        "/repo/.git/editor",
        &format!("printf 'pick {last}\\nedit {first}\\ndrop {dropped}\\n' > \"$1\"\n"),
    );
    ok(&fs, &["config", "sequence.editor", "/repo/.git/editor"]);
    ok(&fs, &["rebase", "-i", "main"]);
    assert!(fs.exists("/repo/.git/rebase-merge"));
    assert_eq!(ok(&fs, &["log", "-2", "--format=%s"]), "first\nlast\n");
    assert!(!fs.exists("/repo/dropped"));
    save(&fs, "first", "amended\n", "extra");
    ok(&fs, &["rebase", "--continue"]);
    assert_eq!(ok(&fs, &["branch", "--show-current"]), "topic\n");
    assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
}
#[test]
fn autosquash_moves_fixups_next_to_target_and_preserves_message() {
    let fs = repo();
    save(&fs, "first", "first\n", "feature");
    save(&fs, "other", "other\n", "other");
    save(&fs, "first", "fixed\n", "fixup! feature");
    ok(&fs, &["config", "sequence.editor", ":"]);
    assert_eq!(
        ok(
            &fs,
            &[
                "rebase",
                "--quiet",
                "--interactive",
                "--autosquash",
                "--exec",
                "git show HEAD:first",
                "main"
            ]
        ),
        "fixed\nfixed\n"
    );
    assert_eq!(
        ok(&fs, &["log", "-3", "--format=%s"]),
        "other\nfeature\nbase\n"
    );
    assert_eq!(ok(&fs, &["show", "HEAD:first"]), "fixed\n");
}
#[test]
fn rebase_merges_retains_both_rewritten_parents() {
    let fs = repo();
    save(&fs, "topic", "topic\n", "topic");
    ok(&fs, &["checkout", "-b", "side"]);
    save(&fs, "side", "side\n", "side");
    ok(&fs, &["checkout", "topic"]);
    save(&fs, "tip", "tip\n", "tip");
    ok(&fs, &["merge", "--no-ff", "-m", "joined", "side"]);
    ok(&fs, &["checkout", "main"]);
    save(&fs, "upstream", "upstream\n", "upstream");
    ok(&fs, &["checkout", "topic"]);
    ok(&fs, &["rebase", "--rebase-merges", "main"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]);
    let merged = git_rust::read_commit(&fs, "/repo/.git", head.trim())
        .unwrap()
        .commit;
    assert_eq!(merged.parent.len(), 2);
    assert_eq!(ok(&fs, &["log", "-1", "--format=%s", "HEAD^1"]), "tip\n");
    assert_eq!(ok(&fs, &["log", "-1", "--format=%s", "HEAD^2"]), "side\n");
    assert_eq!(ok(&fs, &["show", "HEAD:upstream"]), "upstream\n");
    assert_eq!(ok(&fs, &["show", "HEAD:side"]), "side\n");
}
#[test]
fn rerere_records_replays_and_does_not_stage_without_autoupdate() {
    let fs = repo();
    ok(&fs, &["config", "rerere.enabled", "true"]);
    save(&fs, "base", "topic\n", "topic");
    ok(&fs, &["checkout", "main"]);
    save(&fs, "base", "main\n", "main");
    for round in 0..2 {
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
            0
        );
        ok(&fs, &["rerere"]);
        if round == 0 {
            assert_eq!(ok(&fs, &["rerere", "status"]), "base\n");
            fs.write_str("/repo/base", "resolved\n");
            ok(&fs, &["rerere"]);
        } else {
            assert_eq!(fs.read_str("/repo/base").as_deref(), Some("resolved\n"));
            assert!(!ok(&fs, &["ls-files", "-u"]).is_empty());
        }
        ok(&fs, &["merge", "--abort"]);
    }
}

#[test]
fn root_rebase_and_empty_commit_policies() {
    let fs = repo();
    let before = ok(&fs, &["rev-parse", "HEAD^{tree}"]);
    ok(&fs, &["rebase", "--root", "--quiet"]);
    assert_eq!(ok(&fs, &["rev-parse", "HEAD^{tree}"]), before);
    assert_eq!(ok(&fs, &["rev-list", "--count", "HEAD"]), "1\n");
    for policy in ["drop", "keep", "stop"] {
        let fs = repo();
        save(&fs, "same", "same\n", "topic change");
        ok(&fs, &["switch", "main"]);
        save(&fs, "same", "same\n", "upstream change");
        ok(&fs, &["switch", "topic"]);
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["rebase", &format!("--empty={policy}"), "main"],
        );
        assert_eq!(result.exit_code == 0, policy != "stop", "{}", result.stderr);
        if policy == "stop" {
            ok(&fs, &["rebase", "--continue"]);
        }
        assert_eq!(
            ok(&fs, &["log", "-1", "--format=%s"]),
            if policy == "drop" {
                "upstream change\n"
            } else {
                "topic change\n"
            }
        );
    }
}

#[test]
fn failed_editor_and_invalid_todo_leave_branch_index_and_files_untouched() {
    for editor in ["false", "missing-editor", "/repo/.git/editor"] {
        let fs = repo();
        save(&fs, "topic", "topic\n", "topic");
        fs.write_str(
            "/repo/.git/editor",
            "printf 'invalid command\\n' > \"$1\"\n",
        );
        let head = fs.read_str("/repo/.git/HEAD");
        let index = fs.read_file("/repo/.git/index");
        ok(&fs, &["config", "sequence.editor", editor]);
        let result = execute_git_cli(&fs, "/repo", &["rebase", "-i", "main"]);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_str("/repo/.git/HEAD"), head);
        assert_eq!(fs.read_file("/repo/.git/index"), index);
        assert_eq!(fs.read_str("/repo/topic").as_deref(), Some("topic\n"));
        assert!(!fs.exists("/repo/.git/rebase-merge"));
    }
}

#[test]
fn todo_break_edit_quit_and_exec_failure_remain_recoverable() {
    let fs = repo();
    let one = save(&fs, "one", "one\n", "one");
    let two = save(&fs, "two", "two\n", "two");
    fs.write_str(
        "/repo/.git/editor",
        &format!("printf 'pick {one}\\nbreak\\npick {two}\\n' > \"$1\"\n"),
    );
    ok(&fs, &["config", "sequence.editor", "/repo/.git/editor"]);
    ok(&fs, &["rebase", "-i", "main"]);
    assert!(!fs.exists("/repo/two"));
    fs.write_str(
        "/repo/.git/editor",
        &format!("printf 'exec false\\npick {two}\\n' > \"$1\"\n"),
    );
    ok(&fs, &["rebase", "--edit-todo"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["rebase", "--continue"]).exit_code,
        0
    );
    ok(&fs, &["rebase", "--continue"]);
    assert_eq!(ok(&fs, &["log", "-2", "--format=%s"]), "two\none\n");
    fs.write_str("/repo/.git/editor", "printf 'break\\n' > \"$1\"\n");
    ok(&fs, &["rebase", "-i", "main"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]);
    ok(&fs, &["rebase", "--quit"]);
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
    assert!(!fs.exists("/repo/.git/rebase-merge"));
    assert_eq!(ok(&fs, &["rev-parse", "topic"]).trim(), two);
}

#[test]
fn fixup_conflict_continue_squashes_and_keeps_following_commits() {
    let fs = repo();
    let first = save(&fs, "f", "first\n", "feature");
    save(&fs, "f", "intermediate\n", "intermediate");
    let fixup = save(&fs, "f", "fixed\n", "fixup! feature");
    let last = save(&fs, "last", "last\n", "last");
    fs.write_str(
        "/repo/.git/editor",
        &format!("printf 'pick {first}\\nfixup {fixup}\\npick {last}\\n' > \"$1\"\n"),
    );
    ok(&fs, &["config", "sequence.editor", "/repo/.git/editor"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["rebase", "-i", "main"]).exit_code,
        0
    );
    fs.write_str("/repo/f", "resolved\n");
    ok(&fs, &["add", "f"]);
    ok(&fs, &["rebase", "--continue"]);
    assert_eq!(
        ok(&fs, &["log", "-3", "--format=%s"]),
        "last\nfeature\nbase\n"
    );
    assert_eq!(ok(&fs, &["show", "HEAD:f"]), "resolved\n");
}

#[test]
fn rerere_autoupdate_reuses_resolution_with_new_context_and_clear_retains_it() {
    let fs = repo();
    ok(&fs, &["config", "rerere.enabled", "true"]);
    let base = save(&fs, "base", "top\nbase\nbottom\n", "context");
    ok(&fs, &["branch", "start"]);
    save(&fs, "base", "top\ntopic\nbottom\n", "topic");
    ok(&fs, &["switch", "main"]);
    ok(&fs, &["reset", "--hard", &base]);
    save(&fs, "base", "top\nmain\nbottom\n", "main");
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
        0
    );
    fs.write_str("/repo/base", "top\nresolved\nbottom\n");
    ok(&fs, &["add", "base"]);
    ok(&fs, &["commit", "-m", "resolved"]);
    ok(&fs, &["rerere", "clear"]);
    ok(&fs, &["reset", "--hard", &base]);
    save(&fs, "base", "new\ncontext\ntop\nmain\nbottom\n", "new main");
    ok(&fs, &["config", "rerere.autoupdate", "true"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
        0
    );
    assert_eq!(
        fs.read_str("/repo/base").as_deref(),
        Some("new\ncontext\ntop\nresolved\nbottom\n")
    );
    assert_eq!(ok(&fs, &["ls-files", "-u"]), "");
    assert_eq!(ok(&fs, &["rerere", "remaining"]), "");
}

#[test]
fn editor_loop_is_bounded_and_exec_output_is_preserved() {
    let fs = repo();
    save(&fs, "topic", "topic\n", "topic");
    fs.write_str("/repo/.git/editor", "while true; do\ntrue\ndone\n");
    ok(&fs, &["config", "sequence.editor", "/repo/.git/editor"]);
    let result = execute_git_cli(&fs, "/repo", &["rebase", "-i", "main"]);
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("execution limit"));
    assert!(!fs.exists("/repo/.git/rebase-merge"));
    assert_eq!(
        ok(
            &fs,
            &["rebase", "--quiet", "--exec", "echo replayed", "main"]
        ),
        "replayed\n"
    );
}

#[test]
fn reword_squash_and_root_merge_rebase_use_virtual_editors() {
    for merges in [false, true] {
        let fs = repo();
        let first = save(&fs, "first", "first\n", "feature");
        save(&fs, "first", "fixed\n", "fixup! feature");
        ok(&fs, &["config", "sequence.editor", ":"]);
        ok(
            &fs,
            &[
                "rebase",
                "-i",
                "--autosquash",
                if merges {
                    "--rebase-merges"
                } else {
                    "--no-rebase-merges"
                },
                "--root",
            ],
        );
        assert_eq!(ok(&fs, &["log", "--format=%s"]), "feature\nbase\n");
        assert_eq!(ok(&fs, &["show", "HEAD:first"]), "fixed\n");
        assert_ne!(ok(&fs, &["rev-parse", "HEAD"]).trim(), first);
    }
    let fs = repo();
    let first = save(&fs, "first", "first\n", "first");
    let second = save(&fs, "second", "second\n", "second");
    fs.write_str(
        "/repo/.git/editor",
        &format!("printf 'reword {first}\\nsquash {second}\\n' > \"$1\"\n"),
    );
    fs.write_str(
        "/repo/.git/message-editor",
        "printf 'combined\\n' > \"$1\"\n",
    );
    ok(&fs, &["config", "sequence.editor", "/repo/.git/editor"]);
    ok(&fs, &["config", "core.editor", "/repo/.git/message-editor"]);
    ok(&fs, &["rebase", "-i", "main"]);
    assert_eq!(ok(&fs, &["log", "--format=%s"]), "combined\nbase\n");
    assert_eq!(ok(&fs, &["show", "HEAD:second"]), "second\n");
}

#[test]
fn rerere_forget_after_replay_allows_a_new_resolution() {
    let fs = repo();
    ok(&fs, &["config", "rerere.enabled", "true"]);
    save(&fs, "base", "topic\n", "topic");
    ok(&fs, &["switch", "main"]);
    save(&fs, "base", "main\n", "main");
    for resolution in ["first\n", "second\n"] {
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
            0
        );
        if resolution == "second\n" {
            ok(&fs, &["rerere", "forget", "base"]);
        }
        fs.write_str("/repo/base", resolution);
        ok(&fs, &["rerere"]);
        ok(&fs, &["merge", "--abort"]);
    }
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
        0
    );
    assert_eq!(fs.read_str("/repo/base").as_deref(), Some("second\n"));
}

#[test]
fn merge_replay_conflict_exposes_original_patch_and_preserves_parents_on_continue() {
    let fs = repo();
    ok(&fs, &["branch", "side"]);
    save(&fs, "base", "topic\n", "topic");
    ok(&fs, &["switch", "side"]);
    save(&fs, "base", "side\n", "side");
    ok(&fs, &["switch", "topic"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["merge", "side"]).exit_code,
        0
    );
    fs.write_str("/repo/base", "resolved\n");
    ok(&fs, &["add", "base"]);
    ok(&fs, &["commit", "-m", "joined"]);
    ok(&fs, &["switch", "main"]);
    save(&fs, "upstream", "upstream\n", "upstream");
    ok(&fs, &["switch", "topic"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["rebase", "--rebase-merges", "main"]).exit_code,
        0
    );
    assert!(ok(&fs, &["rebase", "--show-current-patch"]).contains("joined"));
    fs.write_str("/repo/base", "resolved again\n");
    ok(&fs, &["add", "base"]);
    ok(&fs, &["rebase", "--continue"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]);
    let commit = git_rust::read_commit(&fs, "/repo/.git", head.trim())
        .unwrap()
        .commit;
    assert_eq!(commit.parent.len(), 2);
    assert_eq!(commit.message.trim(), "joined");
    assert_eq!(ok(&fs, &["show", "HEAD:upstream"]), "upstream\n");
    assert_eq!(ok(&fs, &["show", "HEAD:base"]), "resolved again\n");
}
