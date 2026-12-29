use super::*;
use crate::shell::fixtures::seed_file;
use crate::{MemoryVfs, ShellLimits};
use std::cell::Cell;

thread_local! {
    pub(super) static GROUP_VISITS: Cell<usize> = const { Cell::new(0) };
    pub(super) static MEMBERSHIP_ADDITIONS: Cell<usize> = const { Cell::new(0) };
}

fn run(
    args: &[&str],
    env: &BTreeMap<String, String>,
    fs: &MemoryVfs,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    GROUP_VISITS.set(0);
    MEMBERSHIP_ADDITIONS.set(0);
    cmd_id(
        &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        env,
        &fs.fuse(),
        budget,
    )
}

fn assert_output(result: BuiltinOutcome, expected: &str) {
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, expected);
}

#[test]
fn id_user_and_numeric_primary_group_skip_group_file() {
    let fs = MemoryVfs::new();
    seed_file(&fs, "/etc/passwd", b"root:x:0:0::/root:/bin/bash\n").unwrap();
    seed_file(
        &fs,
        "/etc/group",
        "unrelated:x:42:other\n".repeat(100).as_bytes(),
    )
    .unwrap();
    for (args, expected) in [
        (vec!["-u", "root"], "0\n"),
        (vec!["-un", "root"], "root\n"),
        (vec!["-ur", "0"], "0\n"),
        (vec!["-g", "root"], "0\n"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: 64,
                ..Default::default()
            },
            None,
        );
        assert_output(run(&args, &BTreeMap::new(), &fs, &budget), expected);
        assert_eq!(
            budget.check_exceeded(),
            Ok(()),
            "{args:?} read unrelated group data"
        );
        assert_eq!(GROUP_VISITS.get(), 0);
    }
}

#[test]
fn id_current_numeric_modes_use_process_ids_without_account_reads() {
    let fs = MemoryVfs::new();
    seed_file(&fs, "/etc/passwd", b"configured:x:41:51::/:/bin/sh\n").unwrap();
    seed_file(&fs, "/etc/group", b"extra:x:99:configured\n").unwrap();
    let env = BTreeMap::from([
        ("UID".into(), "41".into()),
        ("EUID".into(), "42".into()),
        ("GID".into(), "51".into()),
        ("EGID".into(), "52".into()),
        ("USER".into(), "configured".into()),
    ]);
    for (flag, expected) in [
        ("-u", "42\n"),
        ("-ur", "41\n"),
        ("-g", "52\n"),
        ("-gr", "51\n"),
        ("-G", "52 51\n"),
        ("-Gz", "52\x0051\0"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            None,
        );
        assert_output(run(&[flag], &env, &fs, &budget), expected);
        assert_eq!(
            budget.check_exceeded(),
            Ok(()),
            "{flag} read an account file"
        );
        assert_eq!(GROUP_VISITS.get(), 0);
    }
}

#[test]
fn id_groups_visit_each_group_once_for_only_selected_accounts() {
    for unrelated in [0, 100, 1000] {
        let fs = MemoryVfs::new();
        let mut passwd = "root:x:0:0::/root:/bin/bash\n".to_string();
        let mut group = "root:x:0:\n".to_string();
        for i in 0..unrelated {
            passwd.push_str(&format!(
                "user{i}:x:{}:{}::/:/bin/sh\n",
                10000 + i,
                10000 + i
            ));
            // These are supplementary groups, so expanding unrelated users
            // would allocate a membership for every one of them.
            group.push_str(&format!("group{i}:x:{}:user{i}\n", 20000 + i));
        }
        seed_file(&fs, "/etc/passwd", passwd.as_bytes()).unwrap();
        seed_file(&fs, "/etc/group", group.as_bytes()).unwrap();
        for (args, expected, visits) in [
            (vec!["-u", "root"], "0\n", 0),
            (vec!["-un", "root"], "root\n", 0),
            (
                vec!["-Gn", "root", "0", "root"],
                "root\nroot\nroot\n",
                unrelated + 1,
            ),
        ] {
            assert_output(
                run(&args, &BTreeMap::new(), &fs, &ExecutionBudget::default()),
                expected,
            );
            assert_eq!(
                GROUP_VISITS.get(),
                visits,
                "{args:?}, {unrelated} unrelated accounts"
            );
            assert_eq!(
                MEMBERSHIP_ADDITIONS.get(),
                0,
                "expanded unrelated memberships"
            );
        }
    }
}

#[test]
fn id_preserves_account_precedence_group_order_duplicates_and_multiple_operands() {
    let fs = MemoryVfs::new();
    seed_file(
        &fs,
        "/etc/passwd",
        b"# comment\nbad\ninvalid:x:no:3\nalice:x:21:7\nalice:x:22:8\nbob:x:23:8\n21:x:99:9\n",
    )
    .unwrap();
    seed_file(&fs, "/etc/group", b"# comment\nbad\ninvalid:x:no:\nextra:x:9:alice,alice,bob\nprimary:x:7:alice\nalias:x:9: alice \nsecond:x:8:bob\nignored-primary:x:7:alice\n").unwrap();
    for (args, expected) in [
        (vec!["-un", "21", "bob", "alice"], "alice\nbob\nalice\n"),
        (vec!["-g", "alice"], "7\n"),
        (vec!["-gn", "alice"], "primary\n"),
        (
            vec!["-Gn", "alice", "bob", "alice"],
            "primary extra alias\nsecond extra\nprimary extra alias\n",
        ),
        (
            vec!["-Gn", "21", "22"],
            "primary extra alias\nsecond extra primary alias ignored-primary\n",
        ),
        (vec!["-Gz", "alice"], "7\09\09\0"),
        (
            vec!["alice"],
            "uid=21(alice) gid=7(primary) groups=7(primary),9(extra),9(alias)\n",
        ),
    ] {
        assert_output(
            run(&args, &BTreeMap::new(), &fs, &ExecutionBudget::default()),
            expected,
        );
        if args == ["-Gn", "alice", "bob", "alice"] {
            assert_eq!(
                MEMBERSHIP_ADDITIONS.get(),
                3,
                "repeated operands must reuse memberships"
            );
        }
        if args == ["-gn", "alice"] {
            assert_eq!(MEMBERSHIP_ADDITIONS.get(), 0);
        }
    }
    let result = run(
        &["-u", "missing", "alice", "missing-again", "bob"],
        &BTreeMap::new(),
        &fs,
        &ExecutionBudget::default(),
    );
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "21\n23\n");
    assert_eq!(
        result.stderr,
        "id: 'missing': no such user\nid: 'missing-again': no such user\n"
    );
}

#[test]
fn id_required_reads_keep_limits_and_observe_account_file_changes() {
    let fs = MemoryVfs::new();
    seed_file(&fs, "/etc/passwd", b"root:x:0:0\n").unwrap();
    seed_file(&fs, "/etc/group", "extra:x:9:root\n".repeat(100).as_bytes()).unwrap();
    for args in [vec!["-Gn", "root"], vec!["-gn", "root"], vec!["root"]] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: 64,
                ..Default::default()
            },
            None,
        );
        run(&args, &BTreeMap::new(), &fs, &budget);
        assert!(
            budget
                .check_exceeded()
                .unwrap_err()
                .contains("maxInputBytes")
        );
    }
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        None,
    );
    run(&["-u", "root"], &BTreeMap::new(), &fs, &budget);
    assert!(
        budget
            .check_exceeded()
            .unwrap_err()
            .contains("maxInputBytes")
    );
    for uid in [17, 18] {
        seed_file(&fs, "/etc/passwd", format!("root:x:{uid}:0\n").as_bytes()).unwrap();
        assert_output(
            run(
                &["-u", "root"],
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            ),
            &format!("{uid}\n"),
        );
    }
    for name in ["first", "second"] {
        seed_file(&fs, "/etc/group", format!("{name}:x:9:root\n").as_bytes()).unwrap();
        assert_output(
            run(
                &["-Gn", "root"],
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            ),
            &format!("root {name}\n"),
        );
    }
}

#[test]
fn id_current_names_full_format_and_fallbacks_preserve_real_effective_ids() {
    let fs = MemoryVfs::new();
    let env = BTreeMap::from([
        ("UID".into(), "41".into()),
        ("EUID".into(), "0".into()),
        ("GID".into(), "51".into()),
        ("EGID".into(), "0".into()),
        ("USER".into(), "configured".into()),
        ("GROUP".into(), "staff".into()),
    ]);
    for (args, expected) in [
        (vec!["-un"], "root\n"),
        (vec!["-urn"], "configured\n"),
        (vec!["-gn"], "root\n"),
        (vec!["-grn"], "staff\n"),
        (vec!["-Gn"], "root staff\n"),
        (
            vec![],
            "uid=41(configured) gid=51(staff) euid=0(root) egid=0(root) groups=0(root),51(staff)\n",
        ),
        (
            vec!["-un", "root", "sandbox", "nobody", "daemon"],
            "root\nsandbox\nnobody\ndaemon\n",
        ),
    ] {
        assert_output(run(&args, &env, &fs, &ExecutionBudget::default()), expected);
    }
}

#[test]
fn id_native_shell_preserves_output_limits_and_cancellation() {
    use crate::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;
    let fs = MemoryVfs::new();
    seed_file(&fs, "/etc/passwd", b"root:x:0:0\n").unwrap();
    seed_file(&fs, "/etc/group", b"root:x:0:\nextra:x:9:root\n").unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, expected) in [("id -u root", "0\n"), ("id -Gn root", "root extra\n")] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("id -u root")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("id -u root")
            .unwrap_err()
            .contains("maxInputBytes")
    );
    for args in [vec!["-u"], vec!["-u", "root"], vec!["-Gn", "root"]] {
        let budget = ExecutionBudget::default();
        budget.cancel_token.cancel();
        let result = run(&args, &BTreeMap::new(), &fs, &budget);
        assert_eq!(result.exit_code, 1);
        assert!(result.stderr.contains("cancelled"));
    }
}
