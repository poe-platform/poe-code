use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_composes_relative_keywords_with_an_explicit_base() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils date outputs; no reference process is run here.
    for (input, expected) in [
        ("1997-01-19 08:17:48 now", "1997-01-19 08:17:48 +0000"),
        ("1997-01-19 08:17:48 yesterday", "1997-01-18 08:17:48 +0000"),
        ("1997-01-19 08:17:48 tomorrow", "1997-01-20 08:17:48 +0000"),
        ("1997-01-19 08:17:48 today", "1997-01-19 08:17:48 +0000"),
        ("1997-01-19 08:17:48 1 day", "1997-01-20 08:17:48 +0000"),
        ("1997-01-19 08:17:48", "1997-01-19 08:17:48 +0000"),
        ("2000-03-01 yesterday", "2000-02-29 00:00:00 +0000"),
        ("1999-12-31 TOMORROW", "2000-01-01 00:00:00 +0000"),
    ] {
        let command = format!("LC_ALL=C TZ=UTC0 date -d '{input}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("LC_ALL=C TZ=UTC0 date -d '1997-01-19 08:17:48.123456789 +0200 tomorrow' '+%F %T.%N %z'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1997-01-20 06:17:48.123456789 +0000\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn date_relative_keywords_preserve_invalid_base_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for input in [
        "1997-02-29 yesterday",
        "1997-01-19 25:17:48 tomorrow",
        "invalid now",
        "1997-01-19 tomorrowjunk",
    ] {
        let result = shell
            .exec(&format!("TZ=UTC0 date -d '{input}' '+%F %T %z'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "", "{input}");
        assert!(!result.stderr.is_empty(), "{input}");
        assert!(!result.used_typescript_bridge);
    }
}
