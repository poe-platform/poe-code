use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn eval_matches_recorded_arithmetic_and_supports_dummy_rows() {
    // xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963:
    // `xan eval '2 * (3 + 4)'` => stdout "14\n", stderr "", status 0.
    // No reference executable is used by these tests.
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (command, expected) in [
        ("xan eval '2 * (3 + 4)'", "14\n"),
        ("xan eval 'upper(name)' -H name -R bob", "BOB\n"),
        (
            "xan eval --headers=price,qty --row=2,7 'price * qty'",
            "14\n",
        ),
        ("xan eval -Hname -RZoë 'lower(name)'", "zoë\n"),
        ("xan eval --headers name name", "\n"),
        ("xan eval -- '-2 * (3 + 4)'", "-14\n"),
        ("printf ignored | xan eval '14'", "14\n"),
        ("xan eval 'len(\"東京\")'", "2\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn eval_rejects_invalid_expressions_and_arguments_without_reading_files() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for command in [
        "xan eval",
        "xan eval ''",
        "xan eval '2 * ('",
        "xan eval '1 / 0'",
        "xan eval missing",
        "xan eval '\"'",
        "xan eval 'upper(\"bob\") trailing'",
        "xan eval '\"a\" \"b\"'",
        "xan eval 'upper(\"a\" \"b\")'",
        "xan eval 14 /etc/passwd",
        "xan eval --headers",
        "xan eval --row",
        "xan eval 14 -o /output",
        "xan eval 14 --explain",
        "xan eval 14 -H a -H b",
        "xan eval 14 --row a --row b",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(
            result.stderr.starts_with("xan eval:"),
            "{command}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test ! -e /output").unwrap().exit_code, 0);
    let help = shell.exec("xan eval --help").unwrap();
    assert_eq!(help.exit_code, 0, "{help:?}");
    assert!(help.stdout.contains("xan eval [options] <expr>"));
}

#[test]
fn eval_output_uses_only_the_supplied_virtual_filesystem() {
    let filesystems: [Arc<dyn FuseFileSystem>; 3] = [
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        ),
        Arc::new(
            OverlayFuse::new(
                Arc::new(MemoryVfs::new().fuse()),
                Arc::new(MemoryVfs::new().fuse()),
            )
            .unwrap(),
        ),
    ];
    for fs in filesystems {
        let mut shell = shell(fs);
        assert_eq!(
            shell
                .exec("printf KEEP > untouched && mkdir folder")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec("xan eval '2 * (3 + 4)' > result").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat result untouched").unwrap().stdout,
            "14\nKEEP"
        );
        for target in ["folder", "missing/result"] {
            let result = shell.exec(&format!("xan eval 14 > {target}")).unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            shell
                .exec("test ! -e missing && cat untouched")
                .unwrap()
                .stdout,
            "KEEP"
        );
    }
}

#[test]
fn eval_bounds_expression_work_and_output() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for expr in [
        format!("{}1{}", "(".repeat(300), ")".repeat(300)),
        "1+".repeat(300) + "1",
        format!("\"{}1\" + 1", "1+".repeat(300)),
    ] {
        let result = shell.exec(&format!("xan eval '{expr}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("limit"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 2,
        ..Default::default()
    });
    let error = shell.exec("xan eval '2 * (3 + 4)'").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}

#[test]
fn eval_honors_input_memory_and_execution_budgets() {
    for (limits, command, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "xan eval '2 * (3 + 4)'".to_owned(),
            "input byte limit",
        ),
        (
            ShellLimits {
                max_memory_bytes: 4096,
                ..Default::default()
            },
            format!("xan eval name -H name -R {}", "x".repeat(1000)),
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "xan eval '2 * (3 + 4)'".to_owned(),
            "maxLoopIterations",
        ),
    ] {
        let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
        shell.set_limits(limits);
        match shell.exec(&command) {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, "");
                assert!(result.stderr.contains(diagnostic), "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(error.contains(diagnostic), "{error}"),
        }
    }
}

#[test]
fn eval_cannot_write_through_a_read_only_mount() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    assert_eq!(
        shell(fs.clone())
            .exec("printf KEEP > result")
            .unwrap()
            .exit_code,
        0
    );
    let mut mounted = shell(Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: fs.clone(),
            read_only: true,
        }])
        .unwrap(),
    ));
    let result = mounted.exec("xan eval 14 > result").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell(fs).exec("cat result").unwrap().stdout, "KEEP");
}

#[test]
fn shared_csv_expressions_keep_valid_literals_and_select_rejects_malformed_ones() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    let result = shell
        .exec("printf 'name\nbob\n' | xan map 'upper(name) as loud'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "name,loud\nbob,BOB\n");
    for expression in ["\"a\" \"b\"", "\""] {
        let result = shell
            .exec(&format!(
                "printf 'name\nbob\n' | xan select -e '{expression}'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}
