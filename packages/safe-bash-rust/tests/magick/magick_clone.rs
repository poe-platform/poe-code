use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Recorded ImageMagick 7.1.2-38 Q16-HDRI results for one-pixel P6 inputs.
// Missing explicit indexes fail; the range 0-9 clamps to the three frames.
const FRAMES: [[u8; 4]; 3] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];

#[test]
fn missing_clone_indexes_fail_before_output() {
    for spec in ["9", "0,9", "-4"] {
        for destination in ["rgba:-", "rgba:/out.raw"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            for (name, pixel) in ["r", "g", "b"].into_iter().zip(FRAMES) {
                let mut ppm = b"P6\n1 1\n255\n".to_vec();
                ppm.extend_from_slice(&pixel[..3]);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    format!("/{name}.ppm").as_bytes(),
                    &ppm,
                    &Default::default(),
                ))
                .unwrap();
            }
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.raw",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let out = shell
                .exec(&format!(
                    "magick /r.ppm /g.ppm /b.ppm -clone {spec} -depth 8 {destination}"
                ))
                .unwrap();
            assert_eq!(out.exit_code, 1, "{spec} -> {destination}: {out:?}");
            assert!(out.stdout.is_empty(), "{spec} -> {destination}");
            assert!(!out.stderr.is_empty(), "{spec} -> {destination}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default(),))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn clone_keeps_valid_indexes_and_clamped_ranges() {
    for (spec, selected) in [
        ("0", vec![0]),
        ("-1", vec![2]),
        ("-3", vec![0]),
        ("0,2", vec![0, 2]),
        ("0-9", vec![0, 1, 2]),
        ("2-0", vec![2, 1, 0]),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let out = shell
            .exec(&format!(
                "magick -size 1x1 xc:red xc:lime xc:blue -clone {spec} -depth 8 rgba:/out.raw"
            ))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{spec}: {}", out.stderr);
        let mut expected = FRAMES.concat();
        for index in selected {
            expected.extend_from_slice(&FRAMES[index]);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default(),)).unwrap(),
            expected,
            "{spec}"
        );
    }
}

#[test]
fn failed_clone_preserves_an_earlier_write() {
    for operation in ["-clone 0,9", r"\( -clone 0,9 \)"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.raw",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let out = shell.exec(&format!(
            "magick -size 1x1 xc:red -depth 8 -write rgba:/before.raw xc:lime xc:blue {operation} rgba:/out.raw"
        )).unwrap();
        assert_eq!(out.exit_code, 1, "{out:?}");
        assert!(out.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/before.raw",
                &Default::default(),
            ))
            .unwrap(),
            FRAMES[0]
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default(),)).unwrap(),
            b"KEEP"
        );
    }
}
