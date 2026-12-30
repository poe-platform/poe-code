use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    for contents in ["base\n", "tip\n"] {
        fs.write_str("/repo/file", contents);
        git(&fs, &["add", "file"]);
        git(&fs, &["commit", "-m", contents.trim()]);
    }
    fs
}

fn assert_branch(fs: &MemoryFs, name: &str, oid: &str, contents: &str) {
    assert_eq!(git(fs, &["branch", "--show-current"]), format!("{name}\n"));
    assert_eq!(git(fs, &["rev-parse", "HEAD"]), oid);
    assert_eq!(git(fs, &["rev-parse", &format!("refs/heads/{name}")]), oid);
    assert_eq!(git(fs, &["show", "HEAD:file"]), contents);
    assert_eq!(fs.read_str("/repo/file").as_deref(), Some(contents));
    assert_eq!(git(fs, &["status", "--porcelain"]), "");
}

// Recorded native Git 2.56.1 results: creation/reset selects topic at the
// requested commit with a clean index and matching worktree. Quiet commands
// emit nothing; nonquiet creation emits only the branch transition on stderr.
#[test]
fn creation_accepts_separate_clustered_and_attached_branch_options() {
    for (command, flag) in [("checkout", "b"), ("switch", "c")] {
        for (options, quiet) in [
            (vec!["-q".into(), format!("-{flag}"), "topic".into()], true),
            (vec![format!("-q{flag}"), "topic".into()], true),
            (vec![format!("-{flag}topic")], false),
            (vec![format!("-q{flag}topic")], true),
        ] {
            for start in [None, Some("HEAD~1")] {
                let fs = repo();
                let oid = git(&fs, &["rev-parse", start.unwrap_or("HEAD")]);
                let mut args = vec![command];
                args.extend(options.iter().map(String::as_str));
                args.extend(start);
                let result = execute_git_cli(&fs, "/repo", &args);
                assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
                assert_eq!(result.stdout, "", "{args:?}");
                assert_eq!(
                    result.stderr,
                    if quiet {
                        ""
                    } else {
                        "Switched to a new branch 'topic'\n"
                    },
                    "{args:?}"
                );
                assert_branch(
                    &fs,
                    "topic",
                    &oid,
                    if start.is_some() { "base\n" } else { "tip\n" },
                );
            }
        }
    }
}

#[test]
fn forced_reset_accepts_separate_clustered_and_attached_branch_options() {
    for (command, flag) in [("checkout", "B"), ("switch", "C")] {
        for options in [
            vec!["-q".into(), format!("-{flag}"), "topic".into()],
            vec![format!("-q{flag}"), "topic".into()],
            vec![format!("-q{flag}topic")],
        ] {
            let fs = repo();
            git(&fs, &["branch", "topic"]);
            let base = git(&fs, &["rev-parse", "HEAD~1"]);
            let tip = git(&fs, &["rev-parse", "main"]);
            let mut args = vec![command];
            args.extend(options.iter().map(String::as_str));
            args.push("HEAD~1");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{args:?}"
            );
            assert_branch(&fs, "topic", &base, "base\n");
            assert_eq!(git(&fs, &["rev-parse", "main"]), tip);
        }
    }
}

#[test]
fn attached_name_consumes_the_rest_of_the_token() {
    for args in [
        ["checkout", "-bq"],
        ["switch", "-cq"],
        ["checkout", "-qbę"],
        ["switch", "-qcę"],
    ] {
        let fs = repo();
        let tip = git(&fs, &["rev-parse", "HEAD"]);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        let name = if args[1].ends_with('q') { "q" } else { "ę" };
        assert_eq!(
            result.stderr,
            if name == "q" {
                "Switched to a new branch 'q'\n"
            } else {
                ""
            }
        );
        assert_branch(&fs, name, &tip, "tip\n");
    }
}

#[test]
fn clustered_force_discards_unstaged_changes() {
    for command in ["checkout", "switch"] {
        let fs = repo();
        git(&fs, &["branch", "topic", "HEAD~1"]);
        let base = git(&fs, &["rev-parse", "topic"]);
        fs.write_str("/repo/file", "dirty\n");
        let result = execute_git_cli(&fs, "/repo", &[command, "-qf", "topic"]);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert_branch(&fs, "topic", &base, "base\n");
    }
}

#[test]
fn clustered_creation_preserves_argument_errors() {
    for (command, create) in [("checkout", "-qb"), ("switch", "-qc")] {
        for options in [
            vec![create],
            vec![create, "--quiet"],
            vec![create, "topic", create, "other"],
        ] {
            let fs = repo();
            let tip = git(&fs, &["rev-parse", "HEAD"]);
            let args = [&[command][..], &options].concat();
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 129, "{args:?}");
            assert_branch(&fs, "main", &tip, "tip\n");
        }
    }
}
