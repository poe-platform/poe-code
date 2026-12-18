use git_rust::{_write_object, MemoryFs, execute_git_cli, init, resolve_ref};

const GITDIR: &str = "/repo/.git";
const TOPIC: &str = "refs/heads/topic";
const ZERO: &str = "0000000000000000000000000000000000000000";

fn setup(packed: bool) -> (MemoryFs, [String; 3]) {
    let fs = MemoryFs::new();
    init(&fs, Some("/repo"), None, false, None).unwrap();
    let tree = _write_object(&fs, GITDIR, "tree", b"", "content", None, false).unwrap();
    let commits = ["a", "b", "c"].map(|message| {
        let commit = format!("tree {tree}\nauthor Test <test@example.invalid> 1 +0000\ncommitter Test <test@example.invalid> 1 +0000\n\n{message}\n");
        _write_object(&fs, GITDIR, "commit", commit.as_bytes(), "content", None, false).unwrap()
    });
    if packed {
        fs.write_str(
            &format!("{GITDIR}/packed-refs"),
            &format!(
                "# pack-refs with: peeled fully-peeled sorted\n{} {TOPIC}\n{} refs/tags/keep\n",
                commits[0], commits[2]
            ),
        );
    } else {
        fs.write_str(&format!("{GITDIR}/{TOPIC}"), &format!("{}\n", commits[0]));
    }
    fs.write_str(&format!("{GITDIR}/logs/{TOPIC}"), "existing log\n");
    (fs, commits)
}

fn snapshot(fs: &MemoryFs) -> Vec<(String, Option<Vec<u8>>, git_rust::fs::FileStat)> {
    fs.list_paths_under("/repo")
        .into_iter()
        .map(|path| (path.clone(), fs.read(&path), fs.lstat(&path).unwrap()))
        .collect()
}

#[test]
fn stale_update_and_delete_leave_all_storage_unchanged() {
    for packed in [false, true] {
        for delete in [false, true] {
            let (fs, [_, new, stale]) = setup(packed);
            let before = snapshot(&fs);
            let args = if delete {
                vec!["update-ref", "-d", TOPIC, &stale]
            } else {
                vec!["update-ref", TOPIC, &new, &stale]
            };
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 128, "{args:?}: {result:?}");
            assert_eq!(snapshot(&fs), before);
        }
    }
}

#[test]
fn matching_update_and_delete_succeed_for_loose_and_packed_refs() {
    for packed in [false, true] {
        let (fs, [old, new, keep]) = setup(packed);
        let result = execute_git_cli(&fs, "/repo", &["update-ref", TOPIC, &new, &old]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(resolve_ref(&fs, GITDIR, TOPIC, None).unwrap(), new);
        let result = execute_git_cli(&fs, "/repo", &["update-ref", "-d", TOPIC, &new]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(resolve_ref(&fs, GITDIR, TOPIC, None).is_err());
        if packed {
            assert_eq!(
                resolve_ref(&fs, GITDIR, "refs/tags/keep", None).unwrap(),
                keep
            );
        }
        // Also exercise deletion directly from packed storage.
        let (fs, [old, _, _]) = setup(packed);
        let result = execute_git_cli(&fs, "/repo", &["update-ref", "-d", TOPIC, &old]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(resolve_ref(&fs, GITDIR, TOPIC, None).is_err());
    }
}

#[test]
fn zero_expected_value_only_creates_missing_refs() {
    for packed in [false, true] {
        for expected in [ZERO, ""] {
            let (fs, [_, new, _]) = setup(packed);
            let before = snapshot(&fs);
            let result = execute_git_cli(&fs, "/repo", &["update-ref", TOPIC, &new, expected]);
            assert_eq!(result.exit_code, 128, "{result:?}");
            assert_eq!(snapshot(&fs), before);
            let result = execute_git_cli(
                &fs,
                "/repo",
                &["update-ref", "refs/heads/new/nested", &new, expected],
            );
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                resolve_ref(&fs, GITDIR, "refs/heads/new/nested", None).unwrap(),
                new
            );
        }
    }
}

#[test]
fn expected_existing_value_rejects_missing_and_malformed_refs() {
    for value in [None, Some("not-an-object-id\n")] {
        let (fs, [old, new, _]) = setup(false);
        fs.unlink(&format!("{GITDIR}/{TOPIC}")).unwrap();
        if let Some(value) = value {
            fs.write_str(&format!("{GITDIR}/{TOPIC}"), value);
        }
        for args in [
            vec!["update-ref", TOPIC, &new, &old],
            vec!["update-ref", "-d", TOPIC, &old],
        ] {
            let before = snapshot(&fs);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 128, "{result:?}");
            assert_eq!(snapshot(&fs), before);
        }
    }
}

#[test]
fn symbolic_refs_compare_and_change_the_target() {
    for packed in [false, true] {
        let (fs, [old, new, stale]) = setup(packed);
        fs.write_str(&format!("{GITDIR}/HEAD"), &format!("ref: {TOPIC}\n"));
        let before = snapshot(&fs);
        let result = execute_git_cli(&fs, "/repo", &["update-ref", "HEAD", &new, &stale]);
        assert_eq!(result.exit_code, 128, "{result:?}");
        assert_eq!(snapshot(&fs), before);
        let result = execute_git_cli(&fs, "/repo", &["update-ref", "HEAD", &new, &old]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(resolve_ref(&fs, GITDIR, TOPIC, None).unwrap(), new);
        assert_eq!(
            fs.read_str(&format!("{GITDIR}/HEAD")).unwrap(),
            format!("ref: {TOPIC}\n")
        );
    }
}

#[test]
fn concurrent_competitors_cannot_both_replace_the_same_value() {
    use std::sync::{Arc, Barrier};
    for packed in [false, true] {
        for delete in [false, true] {
            let (fs, [old, new, other]) = setup(packed);
            let barrier = Arc::new(Barrier::new(2));
            let threads: Vec<_> = [
                Some(new.clone()),
                if delete { None } else { Some(other.clone()) },
            ]
            .into_iter()
            .map(|next| {
                let fs = fs.clone();
                let old = old.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    git_rust::GitRefManager::update_ref(
                        &fs,
                        GITDIR,
                        TOPIC,
                        next.as_deref(),
                        Some(&old),
                    )
                })
            })
            .collect();
            let successes = threads
                .into_iter()
                .map(|t| t.join().unwrap())
                .filter(Result::is_ok)
                .count();
            assert_eq!(successes, 1);
            let current = resolve_ref(&fs, GITDIR, TOPIC, None).ok();
            assert!(
                current.as_deref() == Some(&new)
                    || (delete && current.is_none())
                    || (!delete && current.as_deref() == Some(&other))
            );
        }
    }
}

#[test]
fn symbolic_ref_cycles_and_excessive_depth_fail_without_writes() {
    for cycle in [false, true] {
        let (fs, [old, new, _]) = setup(false);
        for i in 0..33 {
            let target = if i == 32 {
                if cycle {
                    "refs/heads/chain0".to_string()
                } else {
                    TOPIC.to_string()
                }
            } else {
                format!("refs/heads/chain{}", i + 1)
            };
            fs.write_str(
                &format!("{GITDIR}/refs/heads/chain{i}"),
                &format!("ref: {target}\n"),
            );
        }
        let before = snapshot(&fs);
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["update-ref", "refs/heads/chain0", &new, &old],
        );
        assert_eq!(result.exit_code, 128, "{result:?}");
        assert!(result.stderr.contains("depth"));
        assert_eq!(snapshot(&fs), before);
    }
}

#[test]
fn deleting_through_a_symbolic_ref_preserves_the_symbolic_ref() {
    let (fs, [old, _, stale]) = setup(true);
    fs.write_str(&format!("{GITDIR}/HEAD"), &format!("ref: {TOPIC}\n"));
    let before = snapshot(&fs);
    let result = execute_git_cli(&fs, "/repo", &["update-ref", "-d", "HEAD", &stale]);
    assert_eq!(result.exit_code, 128, "{result:?}");
    assert_eq!(snapshot(&fs), before);
    let result = execute_git_cli(&fs, "/repo", &["update-ref", "-d", "HEAD", &old]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(resolve_ref(&fs, GITDIR, TOPIC, None).is_err());
    assert_eq!(
        fs.read_str(&format!("{GITDIR}/HEAD")).unwrap(),
        format!("ref: {TOPIC}\n")
    );
}
