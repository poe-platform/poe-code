use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const CODECS: [(&str, &str); 4] = [
    ("gzip", "gz"),
    ("bzip2", "bz2"),
    ("xz", "xz"),
    ("zstd", "zst"),
];
const PAYLOAD: &[u8] = b"DATA\0binary\xff\n";

fn filesystem(view: &str, mode: u32) -> Arc<dyn FuseFileSystem> {
    let memory = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        memory.as_ref(),
        b"/source",
        PAYLOAD,
        &OpenFuseOutputOptions {
            mode: Some(mode),
            ..Default::default()
        },
    ))
    .unwrap();
    match view {
        "memory" => memory,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: memory,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap()),
        _ => unreachable!(),
    }
}

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

fn exec(sh: &mut Shell, script: &str) {
    let result = sh.exec(script).unwrap();
    assert_eq!(result.exit_code, 0, "{script}: {result:?}");
}

#[test]
fn named_compression_preserves_ordinary_modes_and_roundtrips_on_each_filesystem() {
    for view in ["memory", "mount", "overlay"] {
        for (command, suffix) in CODECS {
            for mode in [0o600, 0o640, 0o644, 0o755, 0o6755] {
                for keep in [true, false] {
                    let fs = filesystem(view, mode);
                    let mut sh = shell(fs.clone());
                    let option = if keep { "-k" } else { "--rm" };
                    let compressed = format!("/source.{suffix}");
                    exec(&mut sh, &format!("umask 077; {command} {option} /source"));
                    assert_eq!(
                        stat_fuse_path(fs.as_ref(), compressed.as_bytes(), &Default::default())
                            .unwrap()
                            .metadata
                            .mode
                            & 0o7777,
                        mode & 0o777,
                        "{view} {command} {option} source mode {mode:o}"
                    );
                    if keep {
                        assert_eq!(
                            stat_fuse_path(fs.as_ref(), b"/source", &Default::default())
                                .unwrap()
                                .metadata
                                .mode
                                & 0o7777,
                            mode
                        );
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                b"/source",
                                &Default::default()
                            ))
                            .unwrap(),
                            PAYLOAD
                        );
                        exec(&mut sh, "rm /source");
                    } else {
                        assert!(
                            stat_fuse_path(fs.as_ref(), b"/source", &Default::default())
                                .unwrap_err()
                                .starts_with("ENOENT:")
                        );
                    }
                    exec(&mut sh, &format!("{command} -d {option} {compressed}"));
                    assert_eq!(
                        stat_fuse_path(fs.as_ref(), b"/source", &Default::default())
                            .unwrap()
                            .metadata
                            .mode
                            & 0o7777,
                        mode & 0o777
                    );
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/source",
                            &Default::default()
                        ))
                        .unwrap(),
                        PAYLOAD
                    );
                    let compressed_stat =
                        stat_fuse_path(fs.as_ref(), compressed.as_bytes(), &Default::default());
                    if keep {
                        assert_eq!(
                            compressed_stat.unwrap().metadata.mode & 0o7777,
                            mode & 0o777
                        );
                    } else {
                        assert!(compressed_stat.unwrap_err().starts_with("ENOENT:"));
                    }
                    drop(sh);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn compression_stdout_keeps_shell_owned_destination_modes() {
    for (command, suffix) in CODECS {
        let fs = filesystem("memory", 0o755);
        let mut sh = shell(fs.clone());
        exec(
            &mut sh,
            &format!(
                "umask 027; {command} -c /source > /redirect.{suffix}; \
             umask 077; {command} -dc /redirect.{suffix} > /decoded; \
             chmod 644 /decoded; {command} -dc /redirect.{suffix} > /decoded"
            ),
        );
        for (path, mode) in [
            (format!("/redirect.{suffix}"), 0o640),
            ("/decoded".into(), 0o644),
            ("/source".into(), 0o755),
        ] {
            assert_eq!(
                stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default())
                    .unwrap()
                    .metadata
                    .mode
                    & 0o7777,
                mode
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/decoded",
                &Default::default()
            ))
            .unwrap(),
            PAYLOAD
        );
        drop(sh);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn ordinary_gzip_gunzip_roundtrip_preserves_executable_mode() {
    let fs = filesystem("memory", 0o755);
    let initial_entries = read_fuse_directory(fs.as_ref(), b"/", &Default::default())
        .unwrap()
        .len();
    let mut sh = shell(fs.clone());
    exec(&mut sh, "gzip /source; gunzip /source.gz");
    assert_eq!(
        stat_fuse_path(fs.as_ref(), b"/source", &Default::default())
            .unwrap()
            .metadata
            .mode
            & 0o777,
        0o755
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/source", &Default::default())).unwrap(),
        PAYLOAD
    );
    assert_eq!(
        read_fuse_directory(fs.as_ref(), b"/", &Default::default())
            .unwrap()
            .len(),
        initial_entries
    );
    drop(sh);
    run_fuse_future(fs.destroy()).unwrap();
}
