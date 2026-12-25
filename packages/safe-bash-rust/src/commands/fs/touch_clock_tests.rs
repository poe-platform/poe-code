use super::*;
use crate::MemoryVfs;
use crate::vfs::fuse_runtime::stat_fuse_path;

#[test]
fn touch_omitted_year_uses_command_clock_in_shell_timezone() {
    // GNU coreutils 9.10 recorded reference: at 2026-12-24 UTC,
    // touch -t 01020304 produces 1767323040000000000 nanoseconds.
    // The remaining fixed epochs exercise both sides of local New Year.
    for (now, timezone, stamp, expected_seconds) in [
        (1_798_070_400, "UTC", "01020304", 1_767_323_040_i128),
        (1_767_227_400, "UTC", "01020304", 1_767_323_040),
        (1_767_227_400, "America/Chicago", "01020304", 1_735_808_640),
        (1_767_225_000, "Asia/Kathmandu", "01020304", 1_767_302_340),
        (1_767_225_000, "UTC-05:45", "01020304.05", 1_767_302_345),
        (
            1_767_227_400,
            "America/Chicago",
            "2601020304",
            1_767_344_640,
        ),
        (
            1_767_227_400,
            "America/Chicago",
            "202601020304",
            1_767_344_640,
        ),
        (1_798_070_400, "UTC", "6801020304", 3_092_699_040),
        (1_798_070_400, "UTC", "7001020304", 97_440),
        (1_704_067_200, "UTC", "02290304", 1_709_175_840),
    ] {
        let fs = MemoryVfs::new().fuse();
        let env = BTreeMap::from([("TZ".into(), timezone.into())]);
        for args in [
            vec!["-t".into(), stamp.into(), "/target".into()],
            vec![format!("-t{stamp}"), "/target".into()],
        ] {
            let result = cmd_touch(
                &args,
                "/",
                &env,
                &fs,
                &ExecutionBudget::default(),
                f64::from(now) * 1000.0,
            );
            assert_eq!(result.exit_code, 0, "{now} {timezone} {args:?}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let stat = stat_fuse_path(&fs, b"/target", &Default::default()).unwrap();
            assert_eq!(
                stat.mtime_ns,
                Some(expected_seconds * 1_000_000_000),
                "{now} {timezone} {args:?}"
            );
            assert_eq!(stat.atime_ns, stat.mtime_ns);
        }
    }
}

#[test]
fn touch_omitted_year_rejects_non_leap_day_before_mutation() {
    let fs = MemoryVfs::new().fuse();
    let budget = ExecutionBudget::default();
    let env = BTreeMap::new();
    let setup = ["-d", "@42", "/target"].map(String::from);
    assert_eq!(cmd_touch(&setup, "/", &env, &fs, &budget, 0.0).exit_code, 0);
    let args = ["-t", "02290304", "/target", "/newfile"].map(String::from);
    // Fixed 2026 clock; February 29 must fail without creating or changing files.
    let result = cmd_touch(&args, "/", &env, &fs, &budget, 1_798_070_400_000.0);
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("invalid date format"));
    let stat = stat_fuse_path(&fs, b"/target", &Default::default()).unwrap();
    assert_eq!(stat.mtime_ns, Some(42_000_000_000));
    assert_eq!(stat.atime_ns, stat.mtime_ns);
    assert!(stat_fuse_path(&fs, b"/newfile", &Default::default()).is_err());
}
