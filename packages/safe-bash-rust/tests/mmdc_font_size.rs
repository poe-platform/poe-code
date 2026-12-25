use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_only_mmdc_publishes_authored_font_sizes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf 'flowchart LR\nA[Alpha] -->|Link| B\nstyle A font-size:30px\nlinkStyle 0 font-size:24px' > /in.mmd; mmdc -i /in.mmd -o /out.svg; cat /out.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert!(result.stdout.contains("font-size=\"30\""));
    assert!(result.stdout.contains("font-size=\"24\""));
}
