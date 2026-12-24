use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_mmdc_publishes_sankey_svg_and_preserves_output_on_failure() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'sankey-beta\n A,B,5\n B,C,3' >/input; mmdc -i /input -o /output.svg; cat /output.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    for label in ["A 5", "B 5", "C 3"] {
        assert!(result.stdout.contains(label));
    }
    assert_eq!(
        result.stdout.matches("class=\"mmdc-sankey-link\"").count(),
        2
    );
    let failed = shell
        .exec("printf 'sankey-beta\nA,B,1\nB,A,1' >/input; mmdc -i /input -o /output.svg")
        .unwrap();
    assert_ne!(failed.exit_code, 0);
    assert!(failed.stderr.contains("circular"), "{}", failed.stderr);
    assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, result.stdout);
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("mmdc -i /input -o /output.svg", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, result.stdout);
}
