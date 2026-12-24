use safe_bash_rust::commands::structured::try_run_structured_command;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_only_mmdc_writes_quadrant_svg() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let output = shell.exec("mmdc -i - -o chart.svg <<'MMD'\nquadrantChart\n title Test\n x-axis Low --> High\n y-axis Low --> High\n A: [0.3, 0.6]\nMMD\ncat chart.svg").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert!(!output.used_typescript_bridge);
    assert!(output.stdout.contains("<circle"));
    for label in ["Test", "Low", "High", "A"] {
        assert!(output.stdout.contains(&format!(">{label}</text>")));
    }
}

#[test]
fn cancelled_quadrant_command_does_not_emit_svg() {
    let budget = ExecutionBudget::default();
    budget.cancel_token.cancel();
    let fs = MemoryVfs::new().fuse();
    let output = try_run_structured_command(
        "mmdc",
        &["-i".into(), "-".into(), "-o".into(), "-".into()],
        "quadrantChart\nA: [0.3, 0.6]",
        "/",
        &Default::default(),
        &fs,
        &budget,
    )
    .unwrap();
    assert_ne!(output.exit_code, 0);
    assert!(output.stdout.is_empty());
    assert!(output.stderr.contains("cancel"), "{}", output.stderr);
}
