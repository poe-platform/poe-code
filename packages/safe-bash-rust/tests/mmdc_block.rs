use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_only_block_svg_and_failed_publication() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'block-beta\ncolumns 2\na b\na --> b' > /input.mmd; mmdc -i /input.mmd -o /output.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let svg = shell.exec("cat /output.svg").unwrap().stdout;
    assert!(svg.contains("<svg") && svg.contains("<path"));
    assert_eq!(svg.matches("class=\"mmdc-node\"").count(), 2);
    assert_eq!(svg.matches("class=\"mmdc-edge\"").count(), 1);
    for label in [">a</text>", ">b</text>"] {
        assert!(svg.contains(label));
    }
    let failed = shell
        .exec("printf 'block-beta\na:bad' > /input.mmd; mmdc -i /input.mmd -o /output.svg")
        .unwrap();
    assert_eq!(failed.exit_code, 1);
    assert!(failed.stderr.contains("E_SYNTAX"));
    assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, svg);
    shell
        .exec("printf 'block-beta\ncolumns 2\na b' > /input.mmd")
        .unwrap();
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "mmdc -i /input.mmd -o /output.svg",
                Default::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, svg);
}
