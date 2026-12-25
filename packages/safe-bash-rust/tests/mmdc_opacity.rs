use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_only_mmdc_publishes_authored_opacity() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'flowchart LR\nA --> B\nstyle A opacity:0.25\nlinkStyle 0 opacity:0.5' > /in.mmd; mmdc -i /in.mmd -o /out.svg; cat /out.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert!(result.stdout.contains("data-id=\"A\" opacity=\"0.25\""));
    assert!(
        result
            .stdout
            .split_once("<g class=\"mmdc-edge\"")
            .unwrap()
            .1
            .split('>')
            .next()
            .unwrap()
            .contains("opacity=\"0.5\"")
    );
}
