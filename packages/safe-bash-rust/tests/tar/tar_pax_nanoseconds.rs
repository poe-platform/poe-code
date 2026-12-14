use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn pax_timestamps_survive_native_extraction_and_repacking() {
    // Recorded PAX input generated from decimal strings, without float timestamps.
    for profile in ["memory", "mount", "overlay"] {
        for extract_command in ["tar -xpf input.tar", "cat input.tar | tar -xpf -"] {
            let memory = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: memory,
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => {
                    Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), memory).unwrap())
                }
                _ => memory,
            };
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input.tar",
                include_bytes!("../fixtures/tar-pax-nanoseconds.tar"),
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let extract = shell.exec(extract_command).unwrap();
            assert_eq!(extract.exit_code, 0, "{}", extract.stderr);
            assert!(!extract.used_typescript_bridge);
            for (name, decimal, nanos) in [
                (
                    "fraction",
                    "1700000000.123456789",
                    1_700_000_000_123_456_789_i128,
                ),
                (
                    "nanosecond",
                    "1700000000.000000001",
                    1_700_000_000_000_000_001,
                ),
                ("epoch-control", "0.125", 125_000_000),
                (
                    "recent-control",
                    "1700000000.125",
                    1_700_000_000_125_000_000,
                ),
                ("negative", "-0.000000001", -1),
                (
                    "before-second",
                    "1700000000.999999999",
                    1_700_000_000_999_999_999,
                ),
                (
                    "directory",
                    "1700000000.123456789",
                    1_700_000_000_123_456_789,
                ),
            ] {
                let path = format!("/{name}");
                let stat =
                    stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                assert_eq!(
                    stat.mtime_ns,
                    Some(nanos),
                    "{name}: raw extraction timestamp"
                );
                assert_eq!(stat.atime_ns, Some(1_700_000_000_987_654_321));
                let directory = name == "directory";
                assert_eq!(
                    stat.metadata.mode & 0o777,
                    if directory { 0o750 } else { 0o640 }
                );
                let repack = shell
                    .exec(&format!("tar --format=pax -cf output.tar {name}"))
                    .unwrap();
                assert_eq!(repack.exit_code, 0, "{}", repack.stderr);
                assert!(!repack.used_typescript_bridge);
                let compare = shell.exec(&format!("tar -df output.tar {name}")).unwrap();
                assert_eq!(
                    compare.exit_code, 0,
                    "{name}: {}{}",
                    compare.stdout, compare.stderr
                );
                let archive = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.tar",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(archive[156], b'x');
                let size =
                    usize::from_str_radix(std::str::from_utf8(&archive[124..135]).unwrap(), 8)
                        .unwrap();
                let pax = std::str::from_utf8(&archive[512..512 + size]).unwrap();
                assert!(
                    pax.lines()
                        .any(|line| line.split_once(' ').unwrap().1 == format!("mtime={decimal}")),
                    "{name}: {pax:?}"
                );
                assert!(pax.lines().any(|line| line.split_once(' ').unwrap().1 == "atime=1700000000.987654321"), "{name}: {pax:?}");
                if !directory {
                    assert_eq!(&archive[1536..1543], b"DATA\0\xff\n");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            path.as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        b"DATA\0\xff\n"
                    );
                }
            }
        }
    }
}
