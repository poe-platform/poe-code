use safe_bash_rust::commands::structured::try_run_structured_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const SOURCE: &str = "radar-beta\n axis A, B, C\n curve c{1,2,3}";

#[test]
fn native_only_mmdc_writes_visible_radar_svg() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/in.mmd",
        SOURCE.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("mmdc -i /in.mmd -o /out.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let svg = String::from_utf8(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/out.svg",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(svg.matches("class=\"mmdc-radar-path\"").count(), 10);
    for label in [">A<", ">B<", ">C<", ">c<"] {
        assert!(svg.contains(label));
    }
}

#[test]
fn chart_errors_limits_and_cancellation_preserve_destination() {
    for (source, budget) in [
        (
            "radar-beta\naxis A\ncurve c{NaN}",
            ExecutionBudget::default(),
        ),
        (
            SOURCE,
            ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: 64,
                    ..Default::default()
                },
                None,
            ),
        ),
        (SOURCE, {
            let budget = ExecutionBudget::default();
            budget.cancel_token.cancel();
            budget
        }),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/in.mmd",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/out.svg",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = try_run_structured_command(
            "mmdc",
            &["-i", "/in.mmd", "-o", "/out.svg"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/out.svg", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
