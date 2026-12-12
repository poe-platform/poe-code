use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zip_writes_local_dos_times_and_preserves_update_precision() {
    for (zone, date, time) in [
        ("UTC", (2023, 11, 14), (22, 13, 20)),
        ("", (2023, 11, 14), (22, 13, 20)),
        ("America/Chicago", (2023, 11, 14), (16, 13, 20)),
        ("Asia/Kathmandu", (2023, 11, 15), (3, 58, 20)),
    ] {
        for extra in ["", "-X"] {
            for second in [0, 1] {
                let fs = MemoryVfs::new();
                let mut sh = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        env: [("TZ".into(), zone.into())].into(),
                        mode: BackendMode::NativeOnly,
                    },
                );
                let mtime = (1_700_000_000 + second) * 1_000_000_000_i128;
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/file",
                    b"new",
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(setattr_fuse_path(
                    &fs.fuse(),
                    b"/file",
                    &FuseAttributes {
                        mtime_ns: Some(mtime),
                        ..Default::default()
                    },
                    &Default::default(),
                ))
                .unwrap();
                let result = sh.exec(&format!("zip -0q {extra} out.zip file")).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let bytes =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default()))
                        .unwrap();
                let dos_date: u16 = ((date.0 - 1980) << 9) | (date.1 << 5) | date.2;
                let dos_time: u16 = (time.0 << 11) | (time.1 << 5) | (time.2 / 2 + second as u16);
                let central = bytes.windows(4).position(|b| b == b"PK\x01\x02").unwrap();
                for offset in [10, central + 12] {
                    assert_eq!(
                        &bytes[offset..offset + 2],
                        &dos_time.to_le_bytes(),
                        "{zone} {extra} second={second}"
                    );
                    assert_eq!(&bytes[offset + 2..offset + 4], &dos_date.to_le_bytes());
                }
                // DOS timestamps round up to the next even second; UT retains seconds.
                assert_eq!(sh.exec("rm file; unzip -oq out.zip").unwrap().exit_code, 0);
                assert_eq!(
                    stat_fuse_path(&fs.fuse(), b"/file", &Default::default())
                        .unwrap()
                        .mtime_ns,
                    Some(
                        mtime
                            + if extra == "-X" {
                                second * 1_000_000_000
                            } else {
                                0
                            }
                    ),
                    "{zone} {extra}"
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/file",
                    b"old",
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(setattr_fuse_path(
                    &fs.fuse(),
                    b"/file",
                    &FuseAttributes {
                        mtime_ns: Some(mtime - 1_000_000),
                        ..Default::default()
                    },
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(sh.exec("unzip -ouq out.zip").unwrap().exit_code, 0);
                let preserved = extra == "-X" && second == 0;
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/file", &Default::default()))
                        .unwrap(),
                    if preserved { b"old" } else { b"new" },
                    "{zone} {extra} second={second}"
                );
                if preserved {
                    assert_eq!(
                        stat_fuse_path(&fs.fuse(), b"/file", &Default::default())
                            .unwrap()
                            .mtime_ns,
                        Some(mtime - 1_000_000)
                    );
                }
            }
        }
    }
}
