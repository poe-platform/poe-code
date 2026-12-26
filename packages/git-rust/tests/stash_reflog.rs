use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

const LOG: &str = "/repo/.git/logs/refs/stash";
const REF: &str = "/repo/.git/refs/stash";
const MESSAGES: [&str; 5] = [
    "first alpha",
    "second beta",
    "third alpha",
    "fourth café",
    "fifth beta",
];

// Repository and expected ordering recorded with native Git 2.56.1, LC_ALL=C, TZ=UTC.
fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/stash-native.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    fs
}

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn check_stashes(fs: &MemoryFs, messages: &[&str]) {
    let list = messages
        .iter()
        .rev()
        .enumerate()
        .map(|(i, message)| format!("stash@{{{i}}}: On main: {message}\n"))
        .collect::<String>();
    assert_eq!(git(fs, &["stash", "list"]), list);
    // Native Git reads physical records backwards. Check the actual serialized
    // records too, so matching Safe writers/readers cannot hide a reversed log.
    let log = fs.read_str(LOG).unwrap();
    let mut previous = "0".repeat(40);
    for (line, message) in log.lines().zip(messages) {
        let (oids, subject) = line.split_once('\t').unwrap();
        let mut fields = oids.split_whitespace();
        assert_eq!(fields.next().unwrap(), previous);
        previous = fields.next().unwrap().to_string();
        assert_eq!(subject, format!("On main: {message}"));
    }
    assert_eq!(log.lines().count(), messages.len());
    assert_eq!(fs.read_str(REF).unwrap(), format!("{previous}\n"));
    for (i, message) in messages.iter().rev().enumerate() {
        assert_eq!(
            git(fs, &["show", &format!("stash@{{{i}}}:alpha.txt")]),
            format!("{message}\n")
        );
        let oid = log
            .lines()
            .rev()
            .nth(i)
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap();
        assert_eq!(
            git(fs, &["rev-parse", &format!("stash@{{{i}}}")]),
            format!("{oid}\n")
        );
    }
}

#[test]
fn native_stashes_list_and_resolve_newest_first() {
    check_stashes(&repository(), &MESSAGES);
}

#[test]
fn stash_list_rejects_reverse_without_changing_files() {
    let fs = repository();
    let paths = fs.list_paths_under("/repo");
    let before: Vec<_> = paths.iter().map(|path| fs.read(path)).collect();
    // Recorded Git 2.56.1 diagnostic: stash list always walks the reflog.
    for options in [
        vec!["--reverse"],
        vec!["--reverse", "--format=%gd"],
        vec!["--format=%gd", "--reverse"],
        vec!["--reverse", "--max-count=0"],
        vec!["--skip=99", "--reverse"],
    ] {
        let mut args = vec!["stash", "list"];
        args.extend(options);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(
            (result.exit_code, result.stdout.as_str(), result.stderr.as_str()),
            (128, "", "fatal: options '--reverse' and '--walk-reflogs' cannot be used together\n"),
            "{args:?}"
        );
        assert_eq!(fs.list_paths_under("/repo"), paths);
        assert_eq!(paths.iter().map(|path| fs.read(path)).collect::<Vec<_>>(), before);
    }
    check_stashes(&fs, &MESSAGES);
    assert_eq!(git(&fs, &["stash", "list", "--format=%gd", "-2"]), "stash@{0}\nstash@{1}\n");
    // An option value with this spelling is not a traversal flag.
    assert_eq!(git(&fs, &["stash", "list", "--format", "--reverse", "-1"]), "--reverse\n");
}

#[test]
fn log_reverse_preserves_history_traversal() {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    for message in ["first", "second"] {
        git(&fs, &["commit", "--allow-empty", "-m", message]);
    }
    assert_eq!(git(&fs, &["log", "--format=%s"]), "second\nfirst\n");
    assert_eq!(git(&fs, &["log", "--reverse", "--format=%s"]), "first\nsecond\n");
}

#[test]
fn stash_pretty_and_oneline_match_native_output() {
    let fs = repository();
    let original_log = fs.read_str(LOG).unwrap();
    let latest = original_log.lines().last().unwrap();
    // Native Git 2.56.1 output for the recorded fixture's single latest entry.
    fs.write_str(LOG, &format!("{latest}\n"));
    for (options, expected) in [
        (vec![], "stash@{0}: On main: fifth beta\n"),
        (vec!["--pretty=format:%gd"], "stash@{0}"),
        (vec!["--pretty=tformat:%gd"], "stash@{0}\n"),
        (vec!["--oneline"], "ee484b3 refs/stash@{0}: On main: fifth beta\n"),
        (vec!["--pretty=oneline"], "ee484b38c83b7323405604f60a89136ccb42dfe8 refs/stash@{0}: On main: fifth beta\n"),
        (vec!["--format=%gd"], "stash@{0}\n"),
        (vec!["--format=%h %s"], "ee484b3 On main: fifth beta\n"),
        (vec!["--oneline", "--pretty=format:%gd"], "stash@{0}"),
        (vec!["--pretty=format:%gd", "--oneline"], "ee484b3 refs/stash@{0}: On main: fifth beta\n"),
    ] {
        let mut args = vec!["stash", "list"];
        args.extend(options);
        assert_eq!(git(&fs, &args), expected, "{args:?}");
    }
    fs.write_str(LOG, &original_log);
    assert_eq!(git(&fs, &["stash", "list", "-2", "--pretty=format:%gd"]), "stash@{0}\nstash@{1}");
    assert_eq!(git(&fs, &["stash", "list", "-2", "--pretty=tformat:%gd"]), "stash@{0}\nstash@{1}\n");
    assert_eq!(git(&fs, &["stash", "list", "--skip=1", "-1", "--oneline"]), "8ba8f7e refs/stash@{1}: On main: fourth café\n");
    fs.write_str(LOG, "");
    for option in ["--pretty=format:%gd", "--pretty=tformat:%gd", "--pretty=oneline", "--oneline"] {
        assert_eq!(git(&fs, &["stash", "list", option]), "");
    }
}

#[test]
fn stash_identity_filters_preserve_selectors_and_limit_matching_entries() {
    let fs = repository();
    let original_log = fs.read_str(LOG).unwrap();
    // Reflog writers are not necessarily the authors or committers of the commits.
    fs.write_str(LOG, &original_log.replace("Audit A", "Reflog Writer").replace("Audit B", "Reflog Writer"));
    let log = fs.read(LOG);
    let stash_ref = fs.read(REF);
    for (options, indices) in [
        (vec![], vec![0, 1, 2, 3, 4]),
        (vec!["--author=Audit A"], vec![0, 2, 4]),
        (vec!["--author", "Audit B"], vec![1, 3]),
        (vec!["--author=Nobody"], vec![]),
        (vec!["--committer=Audit B"], vec![1, 3]),
        (vec!["--committer", "Audit A"], vec![0, 2, 4]),
        (vec!["--committer=Nobody"], vec![]),
        (vec!["--author=Reflog Writer"], vec![]),
        (vec!["--committer=Reflog Writer"], vec![]),
        (vec!["--author=Audit A", "--committer=Audit B"], vec![]),
        (vec!["--author=Audit A", "--committer=Audit A"], vec![0, 2, 4]),
        (vec!["--author=Audit A", "--author=Audit B"], vec![0, 1, 2, 3, 4]),
        (vec!["--committer=Audit B", "--committer=Audit A"], vec![0, 1, 2, 3, 4]),
        (vec!["--author=^Audit [AB] <audit@example[.]invalid>$"], vec![0, 1, 2, 3, 4]),
        (vec!["--author=audit a", "-i"], vec![0, 2, 4]),
        (vec!["--author=Audit [AB]", "-F"], vec![]),
        (vec!["--author=Audit B", "-1"], vec![1]),
        (vec!["--author=Audit A", "--skip=1", "-1"], vec![2]),
        (vec!["--committer=Audit B", "--skip=1", "--max-count=1"], vec![3]),
        (vec!["--author=Audit A", "--skip=3"], vec![]),
        (vec!["--author=Audit A", "--max-count=0"], vec![]),
        (vec!["--author=Audit A", "--skip=1", "--max-count=-1"], vec![2, 4]),
    ] {
        for format in [None, Some("%gd"), Some("format:%gd")] {
            let mut args = vec!["stash", "list"];
            args.extend(&options);
            if let Some(format) = format {
                args.extend(["--format", format]);
            }
            let mut expected = indices.iter().map(|i| {
                if format.is_some() {
                    format!("stash@{{{i}}}\n")
                } else {
                    format!("stash@{{{i}}}: On main: {}\n", MESSAGES[4 - i])
                }
            }).collect::<String>();
            if format == Some("format:%gd") {
                expected.pop();
            }
            assert_eq!(git(&fs, &args), expected, "{args:?}");
        }
    }
    assert_eq!(fs.read(LOG), log);
    assert_eq!(fs.read(REF), stash_ref);
}

#[test]
fn stash_author_and_committer_are_independent() {
    let fs = repository();
    let oid = fs.read_str(REF).unwrap();
    let mut commit = git_rust::read_commit(&fs, "/repo/.git", oid.trim()).unwrap().commit;
    commit.committer.name = "Different Committer".to_string();
    commit.committer.email = "committer@example.invalid".to_string();
    let replacement = git_rust::write_commit(&fs, "/repo/.git", &commit).unwrap();
    fs.write_str(LOG, &fs.read_str(LOG).unwrap().replace(oid.trim(), &replacement));
    fs.write_str(REF, &format!("{replacement}\n"));
    for (options, expected) in [
        (vec!["--author=Audit A"], "stash@{0}\nstash@{2}\nstash@{4}\n"),
        (vec!["--committer=Audit A"], "stash@{2}\nstash@{4}\n"),
        (vec!["--author=Different Committer"], ""),
        (vec!["--committer=committer@example.invalid", "--author=Audit A"], "stash@{0}\n"),
    ] {
        let mut args = vec!["stash", "list", "--format=%gd"];
        args.extend(options);
        assert_eq!(git(&fs, &args), expected, "{args:?}");
    }
}

#[test]
fn apply_selects_native_stashes_without_changing_the_log() {
    for index in [0, 1, 4] {
        let fs = repository();
        let before = fs.read(LOG);
        assert_eq!(
            git(
                &fs,
                &["stash", "apply", "-q", &format!("stash@{{{index}}}")]
            ),
            ""
        );
        assert_eq!(
            fs.read_str("/repo/alpha.txt").unwrap(),
            format!("{}\n", MESSAGES[4 - index])
        );
        assert_eq!(fs.read(LOG), before);
        check_stashes(&fs, &MESSAGES);
    }
}

#[test]
fn pop_and_drop_rewrite_native_order_and_predecessors() {
    for operation in ["drop", "pop"] {
        for index in [0, 2, 4] {
            let fs = repository();
            assert_eq!(
                git(
                    &fs,
                    &["stash", operation, "-q", &format!("stash@{{{index}}}")]
                ),
                ""
            );
            let expected = if operation == "pop" {
                MESSAGES[4 - index]
            } else {
                "base"
            };
            assert_eq!(
                fs.read_str("/repo/alpha.txt").unwrap(),
                format!("{expected}\n")
            );
            let mut remaining = MESSAGES.to_vec();
            remaining.remove(4 - index);
            check_stashes(&fs, &remaining);
        }
    }
}

#[test]
fn push_appends_to_native_log_with_previous_tip() {
    let fs = repository();
    git(&fs, &["config", "user.name", "Tester"]);
    git(&fs, &["config", "user.email", "tester@example.com"]);
    let before = fs.read_str(LOG).unwrap();
    fs.write_str("/repo/alpha.txt", "sixth gamma\n");
    assert_eq!(git(&fs, &["stash", "push", "-q", "-m", "sixth gamma"]), "");
    assert!(fs.read_str(LOG).unwrap().starts_with(&before));
    let mut messages = MESSAGES.to_vec();
    messages.push("sixth gamma");
    check_stashes(&fs, &messages);
    assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "base\n");
}

#[test]
fn clear_and_single_stash_controls() {
    for operation in ["clear", "drop", "pop"] {
        let fs = repository();
        git(&fs, &["stash", "clear"]);
        assert_eq!(git(&fs, &["stash", "list"]), "");
        assert!(!fs.exists(LOG));
        assert!(!fs.exists(REF));
        git(&fs, &["config", "user.name", "Tester"]);
        git(&fs, &["config", "user.email", "tester@example.com"]);
        fs.write_str("/repo/alpha.txt", "single\n");
        git(&fs, &["stash", "push", "-q", "-m", "single"]);
        check_stashes(&fs, &["single"]);
        git(&fs, &["stash", operation, "-q"]);
        assert_eq!(git(&fs, &["stash", "list"]), "");
        assert!(!fs.exists(LOG));
        assert!(!fs.exists(REF));
    }
}
