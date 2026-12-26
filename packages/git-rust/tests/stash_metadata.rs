use git_rust::{MemoryFs, environment::EnvironmentScope, execute_git_cli};
use std::collections::BTreeMap;

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

#[test]
fn stash_metadata_matches_recorded_native_author_committer_and_reflog() {
    // Native Git 2.56.1 observations; no host Git is needed by this test.
    for (author_name, author_email, committer_date, expected_author, expected_committer) in [
        (
            None,
            None,
            "2001-02-03T04:05:06+0000",
            "Configured User <configured@example.invalid> 947073600 +0000",
            "Configured User <configured@example.invalid> 981173106 +0000",
        ),
        (
            Some("Audit A"),
            Some("audit@example.invalid"),
            "2002-03-04T05:06:07+0530",
            "Audit A <audit@example.invalid> 947073600 +0000",
            "Recorded Writer <writer@example.invalid> 1015198567 +0530",
        ),
        (
            Some("Different Author"),
            Some("author@example.invalid"),
            "2003-04-05T06:07:08-0700",
            "Different Author <author@example.invalid> 947073600 +0000",
            "Recorded Writer <writer@example.invalid> 1049548028 -0700",
        ),
    ] {
        for operation in ["push", "create"] {
            let fs = MemoryFs::new();
            git(&fs, &["init", "-b", "main"]);
            git(&fs, &["config", "user.name", "Configured User"]);
            git(&fs, &["config", "user.email", "configured@example.invalid"]);
            fs.write_str("/repo/alpha.txt", "base\n");
            git(&fs, &["add", "alpha.txt"]);
            git(&fs, &["commit", "-m", "initial"]);
            fs.write_str("/repo/alpha.txt", "staged\n");
            git(&fs, &["add", "alpha.txt"]);
            fs.write_str("/repo/alpha.txt", "sixth gamma\n");
            let index = fs.read("/repo/.git/index");
            let mut env = BTreeMap::from([
                ("GIT_AUTHOR_DATE".into(), "2000-01-05T12:00:00+0000".into()),
                ("GIT_COMMITTER_DATE".into(), committer_date.into()),
            ]);
            if let (Some(name), Some(email)) = (author_name, author_email) {
                env.extend([
                    ("GIT_AUTHOR_NAME".into(), name.into()),
                    ("GIT_AUTHOR_EMAIL".into(), email.into()),
                    ("GIT_COMMITTER_NAME".into(), "Recorded Writer".into()),
                    (
                        "GIT_COMMITTER_EMAIL".into(),
                        "writer@example.invalid".into(),
                    ),
                ]);
            }
            let _scope = EnvironmentScope::new(env);
            let oid = if operation == "create" {
                git_rust::stash(
                    &fs,
                    "/repo",
                    None,
                    Some("create"),
                    Some("sixth gamma"),
                    0,
                    None,
                )
                .unwrap()
                .unwrap()
            } else {
                git(&fs, &["stash", "push", "-m", "sixth gamma"]);
                git(&fs, &["rev-parse", "refs/stash"]).trim().to_string()
            };
            for revision in [oid.clone(), format!("{oid}^2")] {
                let object = git(&fs, &["cat-file", "-p", &revision]);
                assert!(
                    object
                        .lines()
                        .any(|line| line == format!("author {expected_author}")),
                    "{object}"
                );
                assert!(
                    object
                        .lines()
                        .any(|line| line == format!("committer {expected_committer}")),
                    "{object}"
                );
            }
            assert!(git(&fs, &["cat-file", "-p", &oid]).ends_with("\n\nOn main: sixth gamma\n"));
            assert_eq!(
                git(&fs, &["show", &format!("{oid}:alpha.txt")]),
                "sixth gamma\n"
            );
            assert_eq!(
                git(&fs, &["show", &format!("{oid}^2:alpha.txt")]),
                "staged\n"
            );
            if operation == "create" {
                assert_eq!(fs.read("/repo/.git/logs/refs/stash"), None);
                assert_eq!(fs.read("/repo/.git/refs/stash"), None);
                assert_eq!(fs.read("/repo/.git/index"), index);
                assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "sixth gamma\n");
            } else {
                assert_eq!(
                    fs.read_str("/repo/.git/logs/refs/stash").unwrap(),
                    format!(
                        "{} {oid} {expected_committer}\tOn main: sixth gamma\n",
                        "0".repeat(40)
                    )
                );
                assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "base\n");
                assert_eq!(git(&fs, &["status", "--porcelain"]), "");
                git(&fs, &["stash", "apply", "--index"]);
                assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "sixth gamma\n");
                assert_eq!(git(&fs, &["show", ":alpha.txt"]), "staged\n");
            }
        }
    }
}

#[test]
fn stash_partial_overrides_keep_config_fallback_and_request_time() {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Configured User"]);
    git(&fs, &["config", "user.email", "configured@example.invalid"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    git(&fs, &["add", "alpha.txt"]);
    git(&fs, &["commit", "-m", "initial"]);
    fs.write_str("/repo/alpha.txt", "changed\n");
    let _scope = EnvironmentScope::new(BTreeMap::from([
        ("POE_GIT_TIMESTAMP".into(), "1798296437".into()),
        ("GIT_AUTHOR_NAME".into(), "Different Author".into()),
        ("GIT_AUTHOR_DATE".into(), "947073600 -0330".into()),
        (
            "GIT_COMMITTER_EMAIL".into(),
            "writer@example.invalid".into(),
        ),
    ]));
    git(&fs, &["stash", "push"]);
    let object = git(&fs, &["cat-file", "-p", "refs/stash"]);
    assert!(
        object.contains("\nauthor Different Author <configured@example.invalid> 947073600 -0330\n")
    );
    assert!(
        object.contains("\ncommitter Configured User <writer@example.invalid> 1798296437 +0000\n")
    );
    assert!(
        fs.read_str("/repo/.git/logs/refs/stash")
            .unwrap()
            .contains(" Configured User <writer@example.invalid> 1798296437 +0000\tWIP on main:")
    );
}
