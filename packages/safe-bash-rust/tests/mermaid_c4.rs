use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const SOURCE: &str =
    "C4Context\n Person(user, \"User\")\n System(sys, \"System\")\n Rel(user, sys, \"Uses\")";

#[test]
fn native_mmdc_renders_c4_nodes_and_relation_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/in.mmd",
        SOURCE.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let output = shell.exec("mmdc -i /in.mmd -o /out.svg").unwrap();
    assert_eq!((output.exit_code, output.stderr.as_str()), (0, ""));
    assert!(!output.used_typescript_bridge);
    let svg = String::from_utf8(
        run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.svg",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    for expected in [
        "data-id=\"user\"",
        "data-id=\"sys\"",
        "class=\"mmdc-edge\"",
        ">User</text>",
        ">System</text>",
        ">Uses</text>",
    ] {
        assert!(svg.contains(expected), "{expected}");
    }
    assert_eq!(svg.matches("class=\"mmdc-node\"").count(), 2);
    assert_eq!(svg.matches("class=\"mmdc-edge\"").count(), 1);
}

#[test]
fn c4_failure_limits_and_cancellation_preserve_existing_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for source in [
        SOURCE,
        "C4Context\nPerson(a, \"A\")\nRel(a, missing, \"Uses\")",
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/in.mmd",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/out.svg",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let before = fs.export_entries().unwrap();
        if source != SOURCE {
            let result = shell.exec("mmdc -i /in.mmd -o /out.svg").unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("Unknown C4 relationship endpoint"));
            assert!(!result.used_typescript_bridge);
        } else {
            for limits in [
                ShellLimits {
                    max_input_bytes: 200,
                    ..Default::default()
                },
                ShellLimits {
                    max_output_bytes: 1,
                    ..Default::default()
                },
            ] {
                shell.set_limits(limits);
                let result = shell.exec("mmdc -i /in.mmd -o /out.svg");
                assert!(result.is_err() || result.unwrap().exit_code != 0);
                assert_eq!(fs.export_entries().unwrap(), before);
            }
            shell.set_limits(Default::default());
            let token = CancellationToken::new();
            token.cancel();
            assert!(
                shell
                    .exec_cancellable("mmdc -i /in.mmd -o /out.svg", Default::default(), token)
                    .unwrap_err()
                    .contains("cancelled")
            );
        }
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
