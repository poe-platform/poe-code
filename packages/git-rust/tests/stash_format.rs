use git_rust::{MemoryFs, execute_git_cli, mkdirp};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    mkdirp(|path| fs.mkdir(path), "/repo", 10).unwrap();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/a", "base\n");
    git(&fs, &["add", "."]);
    git(&fs, &["commit", "-m", "initial"]);
    fs
}

#[test]
fn stash_list_formats_requested_fields_in_reflog_order() {
    let fs = repo();
    fs.write_str("/repo/a", "first\n");
    git(&fs, &["stash", "push", "-m", "first"]);
    let first = git(&fs, &["rev-parse", "refs/stash"]);
    fs.write_str("/repo/a", "second\n");
    git(&fs, &["stash", "push", "-m", "second"]);
    let second = git(&fs, &["rev-parse", "refs/stash"]);

    // Native Git 2.56.1 expectations, with repository-dependent OIDs substituted.
    for (format, expected) in [
        ("%H", format!("{second}{first}")),
        ("%gd", "stash@{0}\nstash@{1}\n".to_string()),
        (
            "%gd %H",
            format!("stash@{{0}} {}stash@{{1}} {first}", second),
        ),
        (
            "%%gd %gd%n",
            "%gd stash@{0}\n\n%gd stash@{1}\n\n".to_string(),
        ),
        ("", "\n\n".to_string()),
        ("format:%gd", "stash@{0}\nstash@{1}".to_string()),
        ("tformat:%gd", "stash@{0}\nstash@{1}\n".to_string()),
    ] {
        assert_eq!(
            git(&fs, &["stash", "list", &format!("--format={format}")]),
            expected
        );
        assert_eq!(git(&fs, &["stash", "list", "--format", format]), expected);
    }

    git(&fs, &["stash", "drop", "stash@{0}"]);
    assert_eq!(git(&fs, &["stash", "list", "--format=%H"]), first);
    assert_eq!(git(&fs, &["stash", "list", "--format=%gd"]), "stash@{0}\n");
}

#[test]
fn stash_list_custom_format_is_empty_without_stashes() {
    let fs = repo();
    for format in ["%H", "%gd", ""] {
        assert_eq!(
            git(&fs, &["stash", "list", &format!("--format={format}")]),
            ""
        );
    }
}

#[test]
fn stash_subject_and_default_list_match_native_git() {
    let fs = repo();
    let head = git(&fs, &["rev-parse", "HEAD"]);
    let default_subject = format!("WIP on main: {} initial", &head[..7]);
    // Recorded from native Git 2.56.1; only the HEAD hash is repository-dependent.
    for (message, subject) in [
        (Some("save"), "On main: save"),
        (Some("two words"), "On main: two words"),
        (Some("résumé"), "On main: résumé"),
        (None, default_subject.as_str()),
        (Some(""), default_subject.as_str()),
    ] {
        fs.write_str("/repo/a", "saved\n");
        let mut args = vec!["stash", "push"];
        if let Some(message) = message {
            args.extend(["-m", message]);
        }
        git(&fs, &args);
        let object = git(&fs, &["cat-file", "-p", "refs/stash"]);
        assert_eq!(
            object.split_once("\n\n").unwrap().1.lines().next(),
            Some(subject),
            "message: {message:?}"
        );
        assert_eq!(
            git(&fs, &["stash", "list"]),
            format!("stash@{{0}}: {subject}\n"),
            "message: {message:?}"
        );
        let reflog = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
        assert_eq!(reflog.lines().last().unwrap().split_once('\t').unwrap().1, subject);
        git(&fs, &["stash", "clear"]);
    }
}
