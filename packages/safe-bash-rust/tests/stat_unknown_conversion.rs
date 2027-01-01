use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn stat_unknown_conversions_emit_unpadded_placeholders() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (format, placeholder) in [
        ("%Q", "?"),
        ("%_", "?"),
        ("%5Q", "?"),
        ("%.0Q", "?"),
        ("%#8.2_", "?"),
        ("%!", "?"),
        ("%*", "?"),
        ("%.*", "?"),
        ("%..", "?"),
        ("%1*", "?"),
        ("%.2*", "?"),
        ("%08.3*", "?"),
        ("L%*R", "L?R"),
        ("%1.2.3s", "?3s"),
        ("%1.2+s", "?s"),
        ("%1.2-s", "?s"),
        ("%1.2#s", "?s"),
    ] {
        for (args, expected) in [
            (format!("--printf='{format}'"), placeholder.to_string()),
            (
                format!("-c '{format}|%s|%%'"),
                format!("{placeholder}|3|%\n"),
            ),
            (
                format!("--file-system --printf='{format}'"),
                placeholder.to_string(),
            ),
            (
                format!("--file-system -c '{format}'"),
                format!("{placeholder}\n"),
            ),
        ] {
            let result = shell.exec(&format!("stat {args} /file")).unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {result:?}");
            assert_eq!(result.stdout, expected, "{args}");
            assert_eq!(result.stderr, "", "{args}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn stat_unknown_conversions_preserve_format_refusals() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (format, error) in [
        ("%+", "invalid stat format directive"),
        ("%5", "invalid stat format directive"),
        ("%.2", "invalid stat format directive"),
        ("%1%", "invalid stat format directive"),
        ("%5%", "invalid stat format directive"),
        ("%999999999999999999999Q", "width limit"),
        ("%.999999999999999999999_", "precision limit"),
    ] {
        let result = shell
            .exec(&format!("stat --printf='{format}' /file"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{format}: {result:?}");
        assert_eq!(result.stdout, "", "{format}");
        assert!(result.stderr.contains(error), "{format}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("stat -f '%Q' /file").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("unsupported BSD stat format"));
}

#[test]
fn stat_unknown_conversions_preserve_output_limits() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    for (format, expected) in [
        ("%Q".repeat(128), "?".repeat(128)),
        ("%s".into(), "3".into()),
    ] {
        let result = shell
            .exec(&format!("stat --printf='{format}' /file"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
    }
    for format in [
        "%Q".repeat(129),
        "%129Q".into(),
        "%.129_".into(),
        "%*".repeat(129),
        "%129*".into(),
        "%.129.".into(),
    ] {
        let result = shell
            .exec(&format!("stat --printf='{format}' /file"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("EFBIG"), "{result:?}");
    }
}
