use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (sh, fs)
}

#[test]
fn terminal_registers_and_null_do_not_publish_files() {
    for destination in ["mpr:final", "MPR:Final[0]", "null:"] {
        let (mut sh, fs) = shell();
        let command = format!("magick -size 1x1 xc:blue {destination}");
        let result = sh.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert!(
            read_fuse_directory(&fs.fuse(), b"/work", &Default::default())
                .unwrap()
                .is_empty(),
            "{command}"
        );
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = &format!("/work/{destination}");
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"KEEP",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        assert_eq!(sh.exec(&command).unwrap().exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/work/{destination}").as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.ppm";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"P6\n1 1\n255\n\0\0\xff",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        assert_eq!(
            sh.exec(&format!("magick input.ppm {destination}"))
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/work/{destination}").as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/work", &Default::default())
                .unwrap()
                .len(),
            2
        );
    }
}

#[test]
fn terminal_registers_publish_prior_explicit_writes() {
    for destination in ["mpr:final", "MPR:Final[0]", "null:"] {
        let (mut sh, fs) = shell();
        let result = sh
            .exec(&format!(
                "magick -size 1x1 xc:blue -depth 8 -write saved.ppm {destination}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/work", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>(),
            [b"saved.ppm".to_vec()]
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/saved.ppm",
                &Default::default()
            ))
            .unwrap(),
            b"P6\n1 1\n255\n\0\0\xff"
        );
    }
}

#[test]
fn terminal_registers_still_require_valid_images() {
    for command in [
        "magick missing.png mpr:final",
        "magick mpr:final",
        "magick mpr:final later.png",
        "magick xc:blue missing.png mpr:final",
    ] {
        let (mut sh, fs) = shell();
        assert_ne!(sh.exec(command).unwrap().exit_code, 0, "{command}");
        assert!(
            read_fuse_directory(&fs.fuse(), b"/work", &Default::default())
                .unwrap()
                .is_empty(),
            "{command}"
        );
    }
}

#[test]
fn terminal_output_failure_keeps_prior_explicit_writes() {
    let (mut sh, fs) = shell();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/broken.bin";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"not an image",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = sh
        .exec("magick xc:blue -depth 8 -write saved.ppm broken.bin mpr:final")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/saved.ppm",
            &Default::default()
        ))
        .unwrap(),
        b"P6\n1 1\n255\n\0\0\xff"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/work/mpr:final", &Default::default()).is_ok());
}
