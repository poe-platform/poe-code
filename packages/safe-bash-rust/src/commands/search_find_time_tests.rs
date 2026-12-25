use super::*;
use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn run_at(fs: &dyn FuseFileSystem, predicate: &str, operand: &str) -> BuiltinOutcome {
    let args = vec![predicate.to_owned(), operand.to_owned()];
    let budget = ExecutionBudget::default();
    let mut parser = FindParseContext {
        args: &args,
        idx: 0,
        cwd: "/",
        fs,
        budget: &budget,
        follow_mode: FindFollowMode::Never,
        reference_ms: 1_700_000_000_000,
        timezone: None,
        max_depth: None,
        min_depth: 0,
        depth_first: false,
        explicit_depth: false,
        explicit_action: false,
        deletes: false,
        prunes: false,
        extended_regex: false,
        files0_from: None,
        exec_batches: Vec::new(),
        file_outputs: Vec::new(),
    };
    let pred = match parser.parse_list() {
        Ok((pred, _)) => Some(pred),
        Err((exit_code, stderr)) => {
            return BuiltinOutcome {
                exit_code,
                stderr,
                stdout: String::new(),
            };
        }
    };
    let mut cwd = "/".to_owned();
    let mut env = BTreeMap::new();
    let mut exec = |_: &[String], _: &mut String, _: &mut BTreeMap<String, String>| unreachable!();
    let mut write = |fd, text: &str, result: &mut BuiltinOutcome| {
        if fd == 1 {
            result.stdout.push_str(text);
        } else {
            result.stderr.push_str(text);
        }
        true
    };
    let mut state = FindEvalState {
        cwd: &mut cwd,
        env: &mut env,
        fs,
        budget: &budget,
        exec_sub: &mut exec,
        exec_batches: Vec::new(),
        file_outputs: Vec::new(),
        write: &mut write,
        result: ok_out(""),
        quit: false,
        stopped: false,
    };
    walk_find(
        "file",
        "file",
        "",
        "/file",
        0,
        0,
        None,
        false,
        FindFollowMode::Never,
        false,
        &pred,
        &mut Default::default(),
        &mut state,
    );
    state.result
}

#[test]
fn fractional_age_exact_boundaries() {
    use crate::vfs::fuse::FuseAttributes;
    use crate::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path};
    let fs = MemoryVfs::new().fuse();
    super::super::write_operand(
        &fs,
        &ExecutionBudget::default(),
        "/file",
        b"",
        crate::vfs::fuse::FuseCreateFlag::Write,
    )
    .unwrap();
    let now = 1_700_000_000_000_000_000i128;
    for (predicate, unit) in [
        ("-mtime", 86_400_000_000_000i128),
        ("-mmin", 60_000_000_000),
        ("-amin", 60_000_000_000),
    ] {
        for (operand, amount) in [
            ("0", 0),
            ("1", unit),
            ("1.", unit),
            (".5", unit / 2),
            ("1.5", unit * 3 / 2),
            ("000.5000", unit / 2),
            ("100000000.5", unit * 100000000 + unit / 2),
            ("0.000000001", unit / 1_000_000_000),
        ] {
            for sign in ["", "+", "-"] {
                let adjustment = if predicate == "-mtime" {
                    if sign == "-" { 1_000_000_000 } else { unit }
                } else {
                    0
                };
                let boundary = now - adjustment - amount;
                for (delta, equal, older, newer) in [
                    (-1, false, true, false),
                    (0, false, false, false),
                    (1, true, false, true),
                    (unit, true, false, true),
                    (unit + 1, false, false, true),
                ] {
                    let stamp = boundary + delta;
                    run_fuse_future(setattr_fuse_path(
                        &fs,
                        b"/file",
                        &FuseAttributes {
                            mtime_ns: Some(stamp),
                            atime_ns: Some(stamp),
                            ..Default::default()
                        },
                        &Default::default(),
                    ))
                    .unwrap();
                    let result = run_at(&fs, predicate, &format!("{sign}{operand}"));
                    let matches = match sign {
                        "+" => older,
                        "-" => newer,
                        _ => equal,
                    };
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stderr.as_str(),
                            result.stdout.as_str()
                        ),
                        (0, "", if matches { "file\n" } else { "" }),
                        "{predicate} {sign}{operand}, boundary delta {delta}"
                    );
                }
            }
        }
        for (operand, expected) in [
            ("0.50000000000000000001", "file\n"),
            ("0.49999999999999999999", ""),
            ("+0.49999999999999999999", "file\n"),
        ] {
            let stamp = now - unit / 2 - if predicate == "-mtime" { unit } else { 0 };
            run_fuse_future(setattr_fuse_path(
                &fs,
                b"/file",
                &FuseAttributes {
                    mtime_ns: Some(stamp),
                    atime_ns: Some(stamp),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .unwrap();
            let result = run_at(&fs, predicate, operand);
            assert_eq!(
                (
                    result.exit_code,
                    result.stderr.as_str(),
                    result.stdout.as_str()
                ),
                (0, "", expected),
                "{predicate} {operand}"
            );
        }
    }
}

#[test]
fn fractional_age_native_find() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let old = (crate::vfs::now_ms() as i64 - 172_800_000) / 1000;
    let setup = shell
        .exec(&format!(
            "mkdir tree; touch tree/recent; touch -d @{old} tree/B.TXT"
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Compact GNU findutils 4.9.0 reference: a two-day-old file is in
    // the interval selected by -mtime 1.5. No external reference runs here.
    for (expression, expected) in [
        ("tree/B.TXT -mtime 1.5", "tree/B.TXT\n"),
        ("tree -type f -mtime 1.5", "tree/B.TXT\n"),
        ("tree -type f -mtime +1.5", ""),
        ("tree -type f -mtime -1.5", "tree/recent\n"),
        ("tree/B.TXT -mtime 2", "tree/B.TXT\n"),
        ("tree/B.TXT -mtime 1", ""),
        ("tree/B.TXT -newer tree/recent", ""),
        ("tree/recent -newer tree/B.TXT", "tree/recent\n"),
        ("tree/B.TXT -mmin 0.5", ""),
        ("tree/B.TXT -cmin 0.5", "tree/B.TXT\n"),
        ("tree/B.TXT -false -a -mtime 1.5 -delete", ""),
        ("tree/B.TXT -mtime 1.5 -printf '%f\\n'", "B.TXT\n"),
    ] {
        let result = shell.exec(&format!("find {expression}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stderr.as_str(),
                result.stdout.as_str()
            ),
            (0, "", expected),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn fractional_age_validation_and_budgets() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch keep").unwrap().exit_code, 0);
    for operand in [
        "",
        ".",
        "+.",
        "-.",
        "1.2.3",
        "--1",
        "++1",
        "1e2",
        "NaN",
        "Infinity",
        " 0.5",
        "0.5 ",
        "9007199254740991",
        "9007199254740991.5",
    ] {
        let result = shell
            .exec(&format!("find keep -delete -mtime '{operand}'"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{operand}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains("invalid"), "{}", result.stderr);
        assert_eq!(shell.exec("test -f keep").unwrap().exit_code, 0);
    }
    let result = shell
        .exec(&format!("find keep -mtime -0.5{}", "0".repeat(4096)))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "keep\n", "")
    );
    for predicate in ["-mmin", "-amin", "-cmin"] {
        let result = shell.exec(&format!("find keep {predicate} 0.5")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "keep\n", ""),
            "{predicate}"
        );
    }
    shell.set_limits(crate::ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find keep -mtime -0.5")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(crate::ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find keep -mtime -0.5")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
    shell.set_limits(crate::ShellLimits {
        max_loop_iterations: 100,
        ..Default::default()
    });
    assert!(
        shell
            .exec(&format!(
                "find keep -delete -mtime -0.5{}",
                "0".repeat(4096)
            ))
            .unwrap_err()
            .contains("maxLoopIterations")
    );
    shell.set_limits(crate::ShellLimits::default());
    assert_eq!(shell.exec("test -f keep").unwrap().exit_code, 0);
}
