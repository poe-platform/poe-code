use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn pandoc_filters_preserve_recorded_integer_outputs_without_a_bridge() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.md",
        b"input\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The first three outputs were recorded from Pandoc 3.15's Lua 5.4 runtime.
    for (expression, expected) in [
        ("math.maxinteger", "9223372036854775807\n"),
        ("2147483647 + 1", "2147483648\n"),
        ("1 << 40", "1099511627776\n"),
        ("math.maxinteger + 1", "-9223372036854775808\n"),
        ("9007199254740993 + 2", "9007199254740995\n"),
    ] {
        let source = format!(
            "local function audit() return tostring({expression}) end\nfunction Str(el) return pandoc.Str(audit()) end"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/filter.lua",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("pandoc -f markdown -t plain --lua-filter /filter.lua /input.md")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "");
    }
}
