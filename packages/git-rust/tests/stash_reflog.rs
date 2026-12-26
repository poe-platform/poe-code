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
