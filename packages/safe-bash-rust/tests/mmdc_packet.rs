use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_packet_svg_and_failed_publication() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'packet-beta\n0-7: \"Header\"\n8-71: \"Payload\"' >/input.mmd; mmdc -i /input.mmd -o /output.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let svg = shell.exec("cat /output.svg").unwrap().stdout;
    assert!(svg.contains("<svg") && svg.contains("<rect"));
    assert_eq!(svg.matches("class=\"mmdc-node\"").count(), 4);
    for label in [
        "Header", "Payload", "0", "7", "8", "31", "32", "63", "64", "71",
    ] {
        assert!(svg.contains(&format!(">{label}</text>")), "missing {label}");
    }
    for source in [
        "packet\\n0-7: \"Header\"\\n9-15: \"Gap\"",
        "packet\\n+1000000000: \"Huge\"",
    ] {
        let failed = shell
            .exec(&format!(
                "printf '{source}' >/input.mmd; mmdc -i /input.mmd -o /output.svg"
            ))
            .unwrap();
        assert_eq!(failed.exit_code, 1);
        assert_eq!(shell.exec("cat /output.svg").unwrap().stdout, svg);
    }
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
