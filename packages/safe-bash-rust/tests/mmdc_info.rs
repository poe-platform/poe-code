use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_info_svg_and_failed_publication() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'info showInfo\naccTitle: Version & build\naccDescr: Installed version' >/input.mmd; mmdc -i /input.mmd -o /output.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let svg = shell.exec("cat /output.svg").unwrap().stdout;
    for expected in [
        "viewBox=\"0 0 400 100\"",
        ">v13.0.0</text>",
        "<title>Version &amp; build</title>",
        "<desc>Installed version</desc>",
    ] {
        assert!(svg.contains(expected), "missing {expected}");
    }
    let failed = shell
        .exec("printf 'info\nshowInfo\nshowInfo' >/input.mmd; mmdc -i /input.mmd -o /output.svg")
        .unwrap();
    assert_eq!(failed.exit_code, 1);
    assert!(failed.stderr.contains("E_SYNTAX"));
    assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, svg);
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
