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
fn stash_reflog_subject_is_distinct_from_commit_subject() {
    let fs = repo();
    fs.write_str("/repo/a", "saved\n");
    git(&fs, &["stash", "push", "-m", "fifth beta"]);
    let oid = git(&fs, &["rev-parse", "refs/stash"]);
    let log = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
    let metadata = log.split_once('\t').unwrap().0;
    fs.write_str("/repo/.git/logs/refs/stash", &format!("{metadata}\tAction note café\n"));

    // Recorded native Git 2.56.1 results; only the commit ID is substituted.
    for (format, expected) in [
        ("%gs", "Action note café\n".to_string()),
        ("%gd|%gs|%s", "stash@{0}|Action note café|On main: fifth beta\n".to_string()),
        ("%H|%gs", format!("{}|Action note café\n", oid.trim())),
        ("%%gs|%gs%n", "%gs|Action note café\n\n".to_string()),
        ("format:%gs", "Action note café".to_string()),
        ("tformat:%gs", "Action note café\n".to_string()),
    ] {
        assert_eq!(git(&fs, &["stash", "list", "--format", format]), expected, "{format}");
    }
    assert_eq!(git(&fs, &["stash", "list", "--format=%s"]), "On main: fifth beta\n");
    assert_eq!(git(&fs, &["stash", "list", "--format=%gd"]), "stash@{0}\n");
    assert_eq!(git(&fs, &["stash", "list", "--format=%H"]), oid);
}

#[test]
fn stash_list_count_and_skip_match_native_git() {
    let fs = repo();
    for message in ["first", "second"] {
        fs.write_str("/repo/a", message);
        git(&fs, &["stash", "push", "-m", message]);
    }
    let stash_ref = git(&fs, &["rev-parse", "refs/stash"]);
    let reflog = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
    let config = fs.read_str("/repo/.git/config").unwrap();
    fs.write_str("/repo/a", "unsaved\n");

    // Recorded native Git 2.56.1 selections, newest first, retaining reflog indices.
    for (options, indices) in [
        (vec![], vec![0, 1]),
        (vec!["-1"], vec![0]),
        (vec!["-n", "1"], vec![0]),
        (vec!["-n1"], vec![0]),
        (vec!["--max-count=1"], vec![0]),
        (vec!["--max-count", "1"], vec![0]),
        (vec!["--max-count=0"], vec![]),
        (vec!["-0"], vec![]),
        (vec!["-2"], vec![0, 1]),
        (vec!["--max-count=8"], vec![0, 1]),
        (vec!["--max-count=-1"], vec![0, 1]),
        (vec!["--max-count=-2"], vec![0, 1]),
        (vec!["--max-count", "-2"], vec![0, 1]),
        (vec!["-n-1"], vec![0, 1]),
        (vec!["-n", "-2"], vec![0, 1]),
        (vec!["--max-count=-0"], vec![]),
        (vec!["-1", "--max-count=-1"], vec![0, 1]),
        (vec!["--max-count=-1", "-1"], vec![0]),
        (vec!["--skip=1"], vec![1]),
        (vec!["--skip", "1"], vec![1]),
        (vec!["--skip=2"], vec![]),
        (vec!["--skip=8"], vec![]),
        (vec!["--skip=1", "-1"], vec![1]),
        (vec!["-1", "--skip=1"], vec![1]),
        (vec!["--skip=0", "-1"], vec![0]),
        (vec!["--skip=-1"], vec![0, 1]),
        (vec!["--skip", "-2"], vec![0, 1]),
        (vec!["--skip=-0"], vec![0, 1]),
        (vec!["--skip=1", "--skip=-1"], vec![0, 1]),
        (vec!["--skip=-1", "-1"], vec![0]),
        (vec!["--skip=1", "--max-count=-2"], vec![1]),
        (vec!["-n", "-1", "--skip=1"], vec![1]),
        (vec!["--skip=8", "-n-2"], vec![]),
    ] {
        for format in [None, Some("%gd"), Some("format:%gd"), Some("tformat:%gd")] {
            let mut args = vec!["stash", "list"];
            args.extend(&options);
            if let Some(format) = format {
                args.extend(["--format", format]);
            }
            let mut expected = indices.iter().map(|index| {
                let selector = format!("stash@{{{index}}}");
                if format.is_none() {
                    let message = ["second", "first"][*index];
                    format!("{selector}: On main: {message}")
                } else {
                    selector
                }
            }).collect::<Vec<_>>().join("\n");
            if !indices.is_empty() && format != Some("format:%gd") {
                expected.push('\n');
            }
            assert_eq!(git(&fs, &args), expected, "{args:?}");
        }
    }
    assert_eq!(git(&fs, &["rev-parse", "refs/stash"]), stash_ref);
    assert_eq!(fs.read_str("/repo/.git/logs/refs/stash").unwrap(), reflog);
    assert_eq!(fs.read_str("/repo/.git/config").unwrap(), config);
    assert_eq!(fs.read_str("/repo/a").unwrap(), "unsaved\n");
}

#[test]
fn stash_list_rejects_malformed_skip_without_changing_repository() {
    let fs = repo();
    fs.write_str("/repo/a", "saved\n");
    git(&fs, &["stash", "push", "-m", "saved"]);
    fs.write_str("/repo/a", "unsaved\n");
    let paths = [
        "/repo/a",
        "/repo/.git/HEAD",
        "/repo/.git/refs/heads/main",
        "/repo/.git/refs/stash",
        "/repo/.git/logs/refs/stash",
        "/repo/.git/config",
        "/repo/.git/index",
    ];
    let before: Vec<_> = paths.iter().map(|path| fs.read_file(path).unwrap()).collect();
    // Recorded native Git 2.56.1 diagnostics. A missing value consumes the
    // refs/stash argument that native stash list passes to its log command.
    for (options, value) in [
        (vec!["--skip=no"], "no"),
        (vec!["--skip", "no"], "no"),
        (vec!["--skip="], ""),
        (vec!["--skip", ""], ""),
        (vec!["--skip"], "refs/stash"),
        (vec!["--skip=-oops"], "-oops"),
        (vec!["--skip=1x"], "1x"),
    ] {
        for format in [None, Some("%gd")] {
            let mut args = vec!["stash", "list"];
            if let Some(format) = format {
                args.extend(["--format", format]);
            }
            args.extend(&options);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 128, "{args:?}");
            assert_eq!(result.stdout, "", "{args:?}");
            assert_eq!(result.stderr, format!("fatal: '{value}': not an integer\n"), "{args:?}");
            for (path, contents) in paths.iter().zip(&before) {
                assert_eq!(&fs.read_file(path).unwrap(), contents, "{args:?}: {path}");
            }
        }
    }
}

#[test]
fn stash_list_rejects_nonnumeric_maximum_counts() {
    let fs = repo();
    fs.write_str("/repo/a", "saved\n");
    git(&fs, &["stash", "push", "-m", "saved"]);
    // Recorded native Git 2.56.1 diagnostics for malformed count values.
    for (options, value) in [
        (vec!["--max-count=oops"], "oops"),
        (vec!["--max-count=-oops"], "-oops"),
        (vec!["--max-count", "oops"], "oops"),
        (vec!["-noops"], "oops"),
        (vec!["-n-oops"], "-oops"),
        (vec!["-n", "oops"], "oops"),
        (vec!["--max-count="], ""),
    ] {
        let mut args = vec!["stash", "list"];
        args.extend(options);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 128, "{args:?}");
        assert_eq!(result.stdout, "", "{args:?}");
        assert_eq!(result.stderr, format!("fatal: '{value}': not an integer\n"), "{args:?}");
    }
}

#[test]
fn stash_list_is_empty_without_stashes() {
    let fs = repo();
    assert_eq!(git(&fs, &["stash", "list"]), "");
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
