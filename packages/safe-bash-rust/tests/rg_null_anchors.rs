use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn explicit_multiline_anchors_keep_lf_boundaries_inside_nul_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Published-command cases, including the distinct -x whole-record profile.
    for (input, args, expected) in [
        ("b\nc\0", "'^b$'", "1:b\nc\0"),
        ("b\nc\0", "'(?m:^b$)'", "1:b\nc\0"),
        ("b\nc\0", "-r '$0' '^b$'", "1:b\nc\0"),
        ("b\né\0", "'^b$'", "1:b\né\0"),
        ("b\nc\0é\0", "'^b$'", "1:b\nc\0"),
        ("b\nc\0é", "'^b$'", "1:b\nc\0"),
        ("b\nc\0é\0", "-m1 '^b$'", "1:b\nc\0"),
        ("b\nc\0", "-x b", ""),
        ("b\nc\0", "'b$|()'", "1:b\nc\0"),
    ] {
        let command = format!("rg --null-data -Un {args}");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (i32::from(expected.is_empty()), expected, ""),
            "{command} on {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
