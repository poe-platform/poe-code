use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/a", "base\n");
    git(&fs, &["add", "a"]);
    git(&fs, &["commit", "-m", "initial"]);
    for message in ["first alpha", "second beta", "third alpha", "fourth café", "fifth beta"] {
        fs.write_str("/repo/a", message);
        git(&fs, &["stash", "push", "-m", message]);
    }
    fs
}

#[test]
fn stash_message_filters_preserve_selectors_before_skip_and_count() {
    let fs = repo();
    let before = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
    // Recorded native Git results. No host Git is used by these tests.
    let cases: &[(&[&str], &[usize])] = &[
        (&[], &[0, 1, 2, 3, 4]),
        (&["--grep=alpha"], &[2, 4]),
        (&["--grep=absent"], &[]),
        (&["--grep=ALPHA"], &[]),
        (&["--grep=ALPHA", "-i"], &[2, 4]),
        (&["--regexp-ignore-case", "--grep", "ALPHA"], &[2, 4]),
        (&["--grep=café"], &[1]),
        (&["--grep=alpha", "--grep=beta"], &[0, 2, 3, 4]),
        (&["--grep=alpha", "--grep=beta", "--all-match"], &[]),
        (&["--grep=alpha", "--grep=third", "--all-match"], &[2]),
        (&["--invert-grep", "--grep=alpha"], &[0, 1, 3]),
        (&["--invert-grep", "--grep=absent"], &[0, 1, 2, 3, 4]),
        (&["--grep=alpha", "--grep=third", "--all-match", "--invert-grep"], &[0, 1, 3]),
        (&["--grep=alpha", "--grep=beta", "--all-match", "--invert-grep"], &[1]),
        (&["--invert-grep"], &[0, 1, 2, 3, 4]),
        (&["--all-match"], &[0, 1, 2, 3, 4]),
        (&["--grep=alpha", "-1"], &[2]),
        (&["--grep=alpha", "--skip=1"], &[4]),
        (&["-1", "--skip=1", "--grep=alpha"], &[4]),
        (&["--grep=alpha", "--skip=2", "-1"], &[]),
        (&["--grep=alpha", "--max-count=0"], &[]),
        (&["--grep=alpha", "--skip=1", "--max-count=-1"], &[4]),
        (&["--grep=^On main: .*alpha$"], &[2, 4]),
        (&["--grep=alpha|beta"], &[]),
        (&["--grep=alpha\\|beta"], &[0, 2, 3, 4]),
        (&["-E", "--grep=alpha|beta"], &[0, 2, 3, 4]),
        (&["-F", "--grep=alpha.*"], &[]),
        (&["--fixed-strings", "--grep=alpha"], &[2, 4]),
        (&["-E", "--basic-regexp", "--grep=alpha|beta"], &[]),
        (&["-F", "--extended-regexp", "--grep=alpha|beta"], &[0, 2, 3, 4]),
        (&["--grep=alpha\nbeta"], &[0, 2, 3, 4]),
        (&["--grep=alpha\nbeta", "--all-match"], &[]),
        (&["--grep="], &[0, 1, 2, 3, 4]),
    ];
    for &(options, indices) in cases {
        let mut args = vec!["stash", "list", "--format=%gd"];
        args.extend_from_slice(options);
        let expected: String = indices.iter().map(|i| format!("stash@{{{i}}}\n")).collect();
        assert_eq!(git(&fs, &args), expected, "{options:?}");
    }
    assert_eq!(git(&fs, &["stash", "list", "--grep=alpha", "--skip=1", "-1"]),
        "stash@{4}: On main: first alpha\n");
    assert_eq!(git(&fs, &["stash", "list", "--grep=alpha", "--format=format:%gd"]),
        "stash@{2}\nstash@{4}");
    assert_eq!(fs.read_str("/repo/.git/logs/refs/stash").unwrap(), before);
}

#[test]
fn stash_grep_matches_commit_body_not_reflog_subject() {
    let fs = repo();
    fs.write_str("/repo/a", "body\n");
    let previous = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
    git(&fs, &["stash", "push", "-m", "title\n\nalpha\nbeta"]);
    let log = fs.read_str("/repo/.git/logs/refs/stash").unwrap();
    let latest = log.strip_prefix(&previous).unwrap();
    let metadata = latest.split_once('\t').unwrap().0;
    fs.write_str("/repo/.git/logs/refs/stash", &format!("{previous}{metadata}\treflog-only\n"));
    assert_eq!(git(&fs, &["stash", "list", "--format=%gd", "--grep=^alpha$", "--grep=^beta$", "--all-match"]),
        "stash@{0}\n");
    assert_eq!(git(&fs, &["stash", "list", "--format=%gd", "--grep=reflog-only"]), "");
    assert_eq!(git(&fs, &["stash", "list", "--grep=^alpha$"]), "stash@{0}: reflog-only\n");
}

#[test]
fn stash_grep_rejects_invalid_patterns() {
    let fs = repo();
    let result = execute_git_cli(&fs, "/repo", &["stash", "list", "--grep=["]);
    assert_eq!(result.exit_code, 128);
    assert_eq!(result.stdout, "");
    assert!(!result.stderr.is_empty());
}
