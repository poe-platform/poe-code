use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (path, pixel) in [
        ("/r.ppm", [255, 0, 0]),
        ("/g.ppm", [0, 255, 0]),
        ("/b.ppm", [0, 0, 255]),
    ] {
        let mut bytes = b"P6\n1 1\n255\n".to_vec();
        bytes.extend(pixel);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn parenthesized_images_keep_local_operations_out_of_the_parent_list() {
    let r = [255, 0, 0, 255];
    let g = [0, 255, 0, 255];
    let b = [0, 0, 255, 255];
    let cyan = [0, 255, 255, 255];
    let magenta = [255, 0, 255, 255];
    // First case: recorded ImageMagick 7.1.2-38 Q16-HDRI P6/RGBA witness.
    // Neighboring controls also captured ad hoc with 7.1.2-36 Q16-HDRI.
    for (args, expected) in [
        ("r.ppm '(' g.ppm -negate ')'", vec![r, magenta]),
        ("r.ppm '(' +clone -negate ')'", vec![r, cyan]),
        ("r.ppm '(' g.ppm +clone ')'", vec![r, g, r]),
        ("r.ppm '(' g.ppm b.ppm -delete 0 ')'", vec![r, b]),
        (
            "r.ppm '(' g.ppm '(' +clone -negate ')' -negate ')'",
            vec![r, magenta, g],
        ),
        ("r.ppm -negate '(' g.ppm ')' -negate", vec![r, magenta]),
        ("'(' r.ppm ')'", vec![r]),
        ("'(' xc:red ')'", vec![r]),
        ("r.ppm '(' ')'", vec![r]),
        ("r.ppm '(' g.ppm -delete 0 ')'", vec![r]),
        ("r.ppm '(' g.ppm b.ppm -reverse ')'", vec![r, b, g]),
        ("r.ppm '(' g.ppm b.ppm +append ')'", vec![r, g, b]),
        ("r.ppm g.ppm -reverse", vec![g, r]),
        ("r.ppm g.ppm -clone 0", vec![r, g, r]),
        ("r.ppm -negate g.ppm", vec![cyan, g]),
        ("r.ppm g.ppm -negate", vec![cyan, magenta]),
    ] {
        for destination in ["rgba:-", "rgba:/out.raw"] {
            let (mut shell, fs) = shell();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.raw",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("magick {args} -depth 8 {destination}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{args}");
            assert!(!result.used_typescript_bridge);
            let bytes = if destination == "rgba:-" {
                safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout)
            } else {
                assert!(result.stdout.is_empty());
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default()))
                    .unwrap()
            };
            assert_eq!(bytes, expected.concat(), "{args}: {destination}");
        }
    }
}

#[test]
fn failed_groups_preserve_the_destination_and_prior_writes() {
    for (args, error, saved_pixel) in [
        (
            "r.ppm -write saved.ppm '(' g.ppm -clone 99 ')'",
            "no such image",
            [255, 0, 0],
        ),
        (
            "r.ppm -write saved.ppm '(' g.ppm",
            "unbalanced parenthesis",
            [255, 0, 0],
        ),
        (
            "r.ppm -write saved.ppm ')'",
            "unbalanced parenthesis",
            [255, 0, 0],
        ),
        (
            "r.ppm -write saved.ppm '(' g.ppm -resize 100000x100000 ')'",
            "memory budget",
            [255, 0, 0],
        ),
        (
            "r.ppm -write saved.ppm '(' g.ppm -resize 100000x100000 -delete 0 ')'",
            "memory budget",
            [255, 0, 0],
        ),
        (
            "r.ppm '(' g.ppm -write saved.ppm -clone 99 ')'",
            "no such image",
            [0, 255, 0],
        ),
    ] {
        let (mut shell, fs) = shell();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.raw",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("magick {args} -depth 8 rgba:/out.raw"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}");
        assert!(result.stderr.contains(error), "{args}: {}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            b"KEEP"
        );
        let mut saved = b"P6\n1 1\n255\n".to_vec();
        saved.extend(saved_pixel);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/saved.ppm",
                &Default::default()
            ))
            .unwrap(),
            saved,
            "{args}"
        );
    }
}

#[test]
fn nested_groups_share_the_image_and_scope_memory_budget() {
    for args in [
        "-size 16x16 xc:red '(' xc:blue ')'".to_owned(),
        "-size 16x16 xc:red '(' +clone ')'".to_owned(),
        format!("r.ppm {} {}", "'(' ".repeat(80), "')' ".repeat(80)),
    ] {
        let (mut shell, fs) = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 2048,
            ..Default::default()
        });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.raw",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("magick {args} rgba:/out.raw")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}");
        assert!(
            result.stderr.contains("memory budget"),
            "{args}: {}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn group_aliases_and_cancellation_use_the_native_backend() {
    let (mut shell, fs) = shell();
    for command in ["convert", "magick convert"] {
        let result = shell
            .exec(&format!(
                "{command} r.ppm '(' +clone -negate ')' -depth 8 rgba:-"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            [255, 0, 0, 255, 0, 255, 255, 255]
        );
        assert!(!result.used_typescript_bridge);
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.raw",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let token = CancellationToken::new();
    token.cancel();
    let result = shell.exec_cancellable(
        "magick r.ppm '(' +clone ')' rgba:/out.raw",
        Default::default(),
        token,
    );
    match result {
        Ok(result) => assert_ne!(result.exit_code, 0),
        Err(error) => assert!(error.contains("cancel"), "{error}"),
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
        b"KEEP"
    );
}
