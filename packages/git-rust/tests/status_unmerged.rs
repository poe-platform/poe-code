use git_rust::{GitIndexManager, MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    fs.write_str("/repo/keep", "unchanged\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "initial"]);
    fs
}

// Canonical Git short/porcelain-v1 codes for each nonempty stage set.
#[test]
fn every_unmerged_stage_set_overrides_worktree_equality_or_absence() {
    for (stages, code) in [
        (&[1][..], "DD"),
        (&[2][..], "AU"),
        (&[1, 2][..], "UD"),
        (&[3][..], "UA"),
        (&[1, 3][..], "DU"),
        (&[2, 3][..], "AA"),
        (&[1, 2, 3][..], "UU"),
    ] {
        let fs = repository();
        let oid = ok(&fs, &["rev-parse", "HEAD:keep"]);
        GitIndexManager::acquire(&fs, "/repo/.git", |index| {
            index.delete("keep");
            for &stage in stages {
                index.insert("keep", None, oid.trim(), stage);
            }
            Ok(())
        })
        .unwrap();
        let index = ok(&fs, &["ls-files", "--unmerged"]);
        for contents in [Some("unchanged\n"), Some("edited\n"), None] {
            if let Some(contents) = contents {
                fs.write_str("/repo/keep", contents);
            } else {
                fs.unlink("/repo/keep").unwrap();
            }
            for option in ["--short", "--porcelain", "--porcelain=v1"] {
                assert_eq!(ok(&fs, &["status", option]), format!("{code} keep\n"));
            }
        }
        fs.write_str("/repo/added", "staged\n");
        ok(&fs, &["add", "added"]);
        fs.write_str("/repo/added", "edited\n");
        fs.write_str("/repo/untracked", "new\n");
        assert_eq!(
            ok(&fs, &["status", "--porcelain"]),
            format!("AM added\n{code} keep\n?? untracked\n")
        );
        assert_eq!(ok(&fs, &["ls-files", "--unmerged"]), index);
    }
}

// Compact reference results from Git 2.56.1; repositories stay in memory.
#[test]
fn merge_conflicts_keep_their_stages_and_abort_restores_head() {
    for (base, ours, theirs, stages, code) in [
        (
            Some("base\n"),
            Some("ours\n"),
            Some("theirs\n"),
            &[1, 2, 3][..],
            "UU",
        ),
        (None, Some("ours\n"), Some("theirs\n"), &[2, 3][..], "AA"),
        (Some("base\n"), None, Some("theirs\n"), &[1, 3][..], "DU"),
        (Some("base\n"), Some("ours\n"), None, &[1, 2][..], "UD"),
    ] {
        let fs = repository();
        if let Some(base) = base {
            fs.write_str("/repo/clash", base);
            ok(&fs, &["add", "clash"]);
            ok(&fs, &["commit", "-m", "base"]);
        }
        ok(&fs, &["branch", "topic"]);
        for (branch, contents) in [("topic", theirs), ("main", ours)] {
            ok(&fs, &["checkout", "-q", branch]);
            if let Some(contents) = contents {
                fs.write_str("/repo/clash", contents);
                ok(&fs, &["add", "clash"]);
            } else {
                ok(&fs, &["rm", "clash"]);
            }
            ok(&fs, &["commit", "-m", branch]);
        }
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["merge", "topic"]).exit_code,
            1
        );
        let index = ok(&fs, &["ls-files", "--unmerged"]);
        let actual: Vec<u8> = index
            .lines()
            .map(|line| line.split_whitespace().nth(2).unwrap().parse().unwrap())
            .collect();
        assert_eq!(actual, stages);
        for option in ["--short", "--porcelain", "--porcelain=v1"] {
            assert_eq!(ok(&fs, &["status", option]), format!("{code} clash\n"));
            assert_eq!(
                ok(&fs, &["status", option, "-uno", "--", "clash"]),
                format!("{code} clash\n")
            );
            assert_eq!(ok(&fs, &["status", option, "--", "keep"]), "");
        }
        assert_eq!(ok(&fs, &["ls-files", "--unmerged"]), index);
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
        ok(&fs, &["merge", "--abort"]);
        assert_eq!(fs.read_str("/repo/clash").as_deref(), ours);
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
        assert_eq!(ok(&fs, &["ls-files", "--unmerged"]), "");
    }
}
