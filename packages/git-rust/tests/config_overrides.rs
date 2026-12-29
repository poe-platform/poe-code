use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Audit Author"]);
    ok(&fs, &["config", "user.email", "audit@example.com"]);
    fs
}

// Expected values recorded with native Git, isolated global/system config, C locale.
#[test]
fn overrides_preserve_config_bytes_and_multivalue_order() {
    let fs = repository();
    let before = fs.read("/repo/.git/config");
    assert_eq!(
        ok(
            &fs,
            &[
                "-c",
                "user.name=First",
                "-cuser.name=Last",
                "config",
                "--get",
                "user.name"
            ]
        ),
        "Last\n"
    );
    assert_eq!(fs.read("/repo/.git/config"), before);
    assert_eq!(
        ok(
            &fs,
            &[
                "-c",
                "user.name=First",
                "-c",
                "user.name=Last",
                "config",
                "--get-all",
                "user.name"
            ]
        ),
        "Audit Author\nFirst\nLast\n"
    );
    let stored = ok(&fs, &["config", "--list"]);
    assert_eq!(
        ok(
            &fs,
            &[
                "-c",
                "user.name=Temporary",
                "-c",
                "diff.context=0",
                "config",
                "--list"
            ]
        ),
        format!("{stored}user.name=Temporary\ndiff.context=0\n")
    );
    assert_eq!(ok(&fs, &["config", "--get", "user.name"]), "Audit Author\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["config", "--get", "diff.context"]).exit_code,
        1
    );
    assert_eq!(fs.read("/repo/.git/config"), before);
}

#[test]
fn override_author_applies_only_to_the_intended_commit() {
    let fs = repository();
    let before = fs.read("/repo/.git/config");
    for (args, expected) in [
        (
            vec!["commit", "--allow-empty", "-m", "base"],
            "Audit Author|audit@example.com",
        ),
        (
            vec![
                "-c",
                "user.name=Temporary Author",
                "-c",
                "user.email=temporary@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "temporary",
            ],
            "Temporary Author|temporary@example.com",
        ),
        (
            vec!["commit", "--allow-empty", "-m", "final"],
            "Audit Author|audit@example.com",
        ),
    ] {
        ok(&fs, &args);
        assert_eq!(
            ok(&fs, &["log", "-1", "--format=%an|%ae|%cn|%ce"]),
            format!("{expected}|{expected}\n")
        );
        assert_eq!(fs.read("/repo/.git/config"), before);
    }
}

#[test]
fn quote_path_override_does_not_leak_into_later_review_commands() {
    for stored in [None, Some("true")] {
        let fs = repository();
        if let Some(value) = stored {
            ok(&fs, &["config", "core.quotePath", value]);
        }
        fs.write_str("/repo/café.txt", "base\n");
        ok(&fs, &["add", "."]);
        ok(&fs, &["commit", "-m", "base"]);
        fs.write_str("/repo/café.txt", "changed\n");
        let before = fs.read("/repo/.git/config");
        assert_eq!(
            ok(
                &fs,
                &["-c", "core.quotePath=false", "status", "--porcelain"]
            ),
            " M café.txt\n"
        );
        assert_eq!(
            ok(&fs, &["status", "--porcelain"]),
            " M \"caf\\303\\251.txt\"\n"
        );
        for args in [vec!["ls-files"], vec!["diff", "--name-only"]] {
            assert_eq!(ok(&fs, &args), "\"caf\\303\\251.txt\"\n");
        }
        assert_eq!(fs.read("/repo/.git/config"), before);
    }
}

#[test]
fn explicit_config_edits_persist_without_copying_overrides() {
    let fs = repository();
    ok(
        &fs,
        &[
            "-c",
            "user.name=Temporary",
            "config",
            "user.email",
            "new@example.com",
        ],
    );
    assert_eq!(ok(&fs, &["config", "user.name"]), "Audit Author\n");
    assert_eq!(ok(&fs, &["config", "user.email"]), "new@example.com\n");
    ok(
        &fs,
        &[
            "-c",
            "user.name=Temporary",
            "config",
            "user.name",
            "Persistent",
        ],
    );
    assert_eq!(ok(&fs, &["config", "user.name"]), "Persistent\n");
    ok(
        &fs,
        &[
            "-c",
            "user.name=Temporary",
            "config",
            "--add",
            "user.name",
            "Added",
        ],
    );
    assert_eq!(
        ok(&fs, &["config", "--get-all", "user.name"]),
        "Persistent\nAdded\n"
    );
    ok(
        &fs,
        &[
            "-c",
            "user.name=Temporary",
            "config",
            "--unset-all",
            "user.name",
        ],
    );
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["config", "user.name"]).exit_code,
        1
    );
    let before = fs.read("/repo/.git/config");
    assert_eq!(
        execute_git_cli(
            &fs,
            "/repo",
            &[
                "-c",
                "core.quotePath=false",
                "config",
                "--unset",
                "core.quotePath"
            ]
        )
        .exit_code,
        5
    );
    assert_eq!(fs.read("/repo/.git/config"), before);
}

#[test]
fn aliases_inherit_overrides_without_leaking_them() {
    let fs = repository();
    ok(&fs, &["config", "alias.who", "config --get user.name"]);
    let before = fs.read("/repo/.git/config");
    assert_eq!(
        ok(
            &fs,
            &["-c", "user.name=Temporary", "-c", "alias.once=who", "once"]
        ),
        "Temporary\n"
    );
    assert_eq!(ok(&fs, &["who"]), "Audit Author\n");
    assert_ne!(execute_git_cli(&fs, "/repo", &["once"]).exit_code, 0);
    assert_eq!(fs.read("/repo/.git/config"), before);
}

#[test]
fn failed_commands_discard_overrides() {
    let fs = repository();
    let before = fs.read("/repo/.git/config");
    for args in [
        vec!["not-a-command"],
        vec!["status", "--invalid"],
        vec!["commit", "-m", "empty"],
        vec!["config", "--get", "missing.key"],
    ] {
        let mut overridden = vec!["-c", "user.name=Temporary", "-c", "core.quotePath=false"];
        overridden.extend(args);
        assert_ne!(execute_git_cli(&fs, "/repo", &overridden).exit_code, 0);
        assert_eq!(fs.read("/repo/.git/config"), before);
        assert_eq!(ok(&fs, &["config", "user.name"]), "Audit Author\n");
    }
}

#[test]
fn remote_config_edits_do_not_persist_unrelated_overrides() {
    let fs = repository();
    ok(
        &fs,
        &[
            "-c",
            "user.name=Temporary",
            "remote",
            "add",
            "origin",
            "https://example.com/repo",
        ],
    );
    assert_eq!(ok(&fs, &["config", "user.name"]), "Audit Author\n");
    assert_eq!(
        ok(&fs, &["config", "remote.origin.url"]),
        "https://example.com/repo\n"
    );
    ok(
        &fs,
        &["-c", "user.name=Temporary", "remote", "remove", "origin"],
    );
    assert_eq!(ok(&fs, &["config", "user.name"]), "Audit Author\n");
}

#[test]
fn explicit_signing_flag_overrides_inline_config() {
    let fs = repository();
    let before = fs.read("/repo/.git/config");
    ok(
        &fs,
        &[
            "-c",
            "commit.gpgsign=true",
            "commit",
            "--no-gpg-sign",
            "--allow-empty",
            "-m",
            "unsigned",
        ],
    );
    assert_eq!(fs.read("/repo/.git/config"), before);
}
