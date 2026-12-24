use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_hyphenated_month_first_dates_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU coreutils 9.7 date/moname-d-y: recorded output, no reference process.
    for (input, expected) in [
        ("May-23-2003", "2003-05-23"),
        ("January-23-2003", "2003-01-23"),
        ("feb-29-2004", "2004-02-29"),
        ("September-23-2003", "2003-09-23"),
        ("Oct-23-2003", "2003-10-23"),
        ("May-23-2003 1 day", "2003-05-24"),
        ("2003-05-23", "2003-05-23"),
        ("23 May 2003 00:00:00 +0000", "2003-05-23"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -I -d '{input}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("LC_ALL=C TZ=UTC0 date --iso -d May-23-2003")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "2003-05-23\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let result = shell
        .exec("TZ=UTC0 date -d 'May-23-2003 12:34:56 +0200' '+%FT%T'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "2003-05-23T10:34:56\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn date_rejects_invalid_hyphenated_month_first_dates() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for input in [
        "May-00-2003",
        "May-32-2003",
        "Feb-29-2003",
        "Apr-31-2003",
        "Unknown-23-2003",
        "May--23-2003",
        "May-23,-2003",
        "May-23 2003",
        "May 23-2003",
        "May-23",
        "Sept.-23-2003",
        "May-23-999999999999999999999",
        "May-23-2003junk",
        "May-23-2003 May-24-2003",
    ] {
        let result = shell
            .exec(&format!("TZ=UTC0 date -I -d '{input}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("date: unsupported or invalid date: {input}\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}
