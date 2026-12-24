use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_svg_physical_dimensions_match_recorded_dpi_rounding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Root dimensions recorded from libqrencode 4.1.1. The Micro QR cases
    // straddle decimal rounding boundaries affected by its float32 arithmetic.
    for (args, width, cases) in [
        (
            "-m 1 'HELLO 123'",
            23,
            &[
                ("", "2.43"),
                ("-d 72", "2.43"),
                ("-d 96", "1.83"),
                ("--dpi=300", "0.58"),
            ][..],
        ),
        (
            "--micro -s 6 -m 2 12345",
            15,
            &[("-d 71", "3.22"), ("-d 72", "3.17"), ("-d 73", "3.13")][..],
        ),
        (
            "--micro -s 5 -m 0 12345",
            11,
            &[("-d 19", "7.35"), ("-d 20", "6.99"), ("-d 21", "6.65")][..],
        ),
        ("-v 1 -s 2 -m 3 TEST", 27, &[("-d 72", "1.90")][..]),
    ] {
        let mut pattern = None;
        for (dpi, length) in cases {
            let command = format!("qrencode -t SVG {dpi} {args}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert!(result.stderr.is_empty(), "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
            assert!(
                result.stdout.contains(&format!(
                    "<svg width=\"{length}cm\" height=\"{length}cm\" viewBox=\"0 0 {width} {width}\""
                )),
                "{command}: unexpected SVG dimensions"
            );
            let (_, cells) = result.stdout.split_once("\n\t<g id=\"QRcode\">").unwrap();
            assert_eq!(
                pattern.get_or_insert_with(|| cells.to_owned()),
                cells,
                "{command}"
            );
        }
    }
}

#[test]
fn native_svg_matches_recorded_qrencode_4_1_1_matrix_and_renderer() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Complete libqrencode 4.1.1 output hashes cover module positions, path
    // strokes, quiet zones, physical dimensions, colors and alpha. No reference
    // commands run in tests.
    for (args, expected) in [
        (
            "-t ASCII --svg-path -t SVG x",
            "4ea6964435652805b8f850ea8872cd7720ee4686f25b212d073573b7dff31b39",
        ),
        (
            "-t SVG --micro -s 2 -m 1 12345",
            "adfdb438bbc827e6fc951b4bca9dd1901181097a7f6c8a8a6b2ea173d5b857db",
        ),
        (
            "-t SVG --svg-path --micro -s 2 -m 1 12345",
            "1416490a3c1678d048a63d94a2475b96d02f79a49a277f7cbe42e0749cf4a2b3",
        ),
        (
            "-t SVG --svg-path --micro -s 2 -m 1 --foreground=A1B2C380 --background=12345640 12345",
            "b9b99b4bb9c1c1f35208741f3009a92fff3a2f1d9200f4664e9c11cf378c2ab9",
        ),
        (
            "-t SVG --svg-path -v 1 -s 2 -m 3 -d 72 TEST",
            "c846ccf0f9f1baefe2e468c72eea0fee1fe4b7f43ae60e80980b16b2b6a24962",
        ),
        (
            "-t SVG --svg-path --micro -s 5 -m 0 -d 20 12345",
            "b8209e1d2a1edf7702bd66ea4fcc5073f0571f78c950681f52e85a5eeddd06fc",
        ),
    ] {
        let result = shell.exec(&format!("qrencode {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let hash: String = sha256_bytes(result.stdout.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(hash, expected, "{args}");
    }
    assert!(
        shell
            .exec("qrencode --help")
            .unwrap()
            .stdout
            .contains("--svg-path")
    );
}

#[test]
fn native_svg_path_flag_preserves_other_formats_and_rejects_values() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for format in ["ASCII", "EPS", "PNG", "XPM"] {
        let args = format!("-t {format} -o - --micro 12345");
        let baseline = shell.exec(&format!("qrencode {args}")).unwrap();
        let result = shell.exec(&format!("qrencode --svg-path {args}")).unwrap();
        assert_eq!(baseline.exit_code, 0, "{}", baseline.stderr);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, baseline.stdout);
    }
    let result = shell.exec("qrencode --svg-path=yes -t SVG x").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert_eq!(
        result.stderr,
        "qrencode: option '--svg-path' doesn't allow an argument\nTry \"qrencode --help\" for more information.\n"
    );
}

#[test]
fn native_svg_path_writes_numbered_structured_symbols() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!(
            "printf '{}' | qrencode --svg-path -t SVG -S -v 1 -8 -s 1 -m 1 -o /parts.SVG",
            "x".repeat(40)
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    for (index, expected) in [
        "75857bd2e87d898e8ee7601badf37ec83eb6dab9735e85a35bfbc44889d0f74d",
        "232aff2c156dcb9f2ac2c71433f9401b5ee8f45a511fea5fc955f2141df2fa53",
        "dd02f001808d81a8f45b238fc8b33098b033e27c15977d9e38f0f4c55b8ad760",
    ]
    .iter()
    .enumerate()
    {
        let path = format!("/parts-{:02}.SVG", index + 1);
        let bytes = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            path.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let hash: String = sha256_bytes(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(&hash, expected, "{path}");
    }
    assert!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/parts-04.SVG",
            &Default::default()
        ))
        .is_err()
    );
}

#[test]
fn native_svg_file_output_honors_limits_before_writing() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let args = "--svg-path -t SVG --micro -s 2 -m 1 12345";
    let baseline = shell.exec(&format!("qrencode {args}")).unwrap();
    assert_eq!(baseline.exit_code, 0, "{}", baseline.stderr);
    let result = shell
        .exec(&format!("qrencode {args} -o /code.svg"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/code.svg",
            &Default::default()
        ))
        .unwrap(),
        baseline.stdout.as_bytes()
    );

    for (limits, options, message) in [
        (
            ShellLimits {
                max_output_bytes: baseline.stdout.len() - 1,
                ..Default::default()
            },
            "",
            "byte limit",
        ),
        (
            ShellLimits {
                max_memory_bytes: 3 * 1024 * 1024,
                ..Default::default()
            },
            "-v 40",
            "memory budget",
        ),
        (ShellLimits::default(), "-m 2147483647", "memory budget"),
    ] {
        shell.set_limits(limits);
        for destination in ["-", "/code.svg", "/absent.svg"] {
            let result = shell
                .exec(&format!(
                    "qrencode --svg-path -t SVG {options} -o {destination} 12345"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{}", result.stderr);
            assert_eq!(
                result.stderr,
                format!("qrencode: QR output exceeds {message}\n")
            );
            assert!(result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/code.svg",
                    &Default::default()
                ))
                .unwrap(),
                baseline.stdout.as_bytes()
            );
            assert!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/absent.svg",
                    &Default::default()
                ))
                .is_err()
            );
        }
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: baseline.stdout.len(),
        ..Default::default()
    });
    let exact = shell.exec(&format!("qrencode {args}")).unwrap();
    assert_eq!(exact.exit_code, 0, "{}", exact.stderr);
    assert_eq!(exact.stdout, baseline.stdout);
}
