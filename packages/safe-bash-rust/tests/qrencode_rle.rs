use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn svg_matches_qrencode_4_1_1_without_a_bridge() {
    // Exact stdout hashes recorded from qrencode/libqrencode 4.1.1.
    for (args, expected) in [
        (
            "-t ASCII --rle -t SVG x",
            "a5b61fd9a6a1166c89cab649ef0bcdf3ff6434099a34bee41564afdeb70191ee",
        ),
        (
            "-t SVG --micro -s 2 -m 1 12345",
            "adfdb438bbc827e6fc951b4bca9dd1901181097a7f6c8a8a6b2ea173d5b857db",
        ),
        (
            "-t SVG --rle --micro -s 2 -m 1 12345",
            "62b55e5bc8f069fb85a29613c574f6f51711442e184483d3495ec4f349ce4f08",
        ),
        (
            "-t SVG --rle --micro -s 2 -m 1 --foreground=A1B2C380 --background=12345640 12345",
            "adabee0198b050d7963b3b0f7d2a3df435bcb07e0fec06fbdfe56ce6ee5649cd",
        ),
        (
            "-t SVG --rle -v 7 -s 2 -m 0 -d 300 TEST",
            "851042ef768007b1e6c8c3f98ccc35face64cf4b380bcf6115b958cafae784ae",
        ),
        (
            "-t SVG --rle --micro -s 6 -m 2 -d 72 12345",
            "0de309ec2dfb9cc2e6be19d868be0ebba7cc1e4b54a98ef06126652e44dd479a",
        ),
        (
            "-t SVG --rle -d 0 x",
            "49fc67df6676e2b7c40f2bf8e6e4d27a14071f00a2ec5d54ca0112e0da70b26d",
        ),
        (
            "-t SVG --rle --svg-path --micro -s 2 -m 1 12345",
            "02c84d7d4eaf29dcca331a76d6d85d6cb4f5b57dc57926d4508a1dd09c3e1748",
        ),
        (
            "-t SVG --rle --svg-path --micro -s 2 -m 1 --foreground=A1B2C380 --background=12345640 12345",
            "729c0100c034956c61026081a1efebe5410668d70de6fc9fc2b04c84f1cd6313",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("qrencode {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge);
        let hash: String = sha256_bytes(result.stdout.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(hash, expected, "{args}");
    }
}

#[test]
fn rle_rectangles_cover_the_recorded_matrix_without_crossing_gaps_or_rows() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Matrix independently recorded from qrencode 4.1.1 ASCII output, margin 0.
    let expected: Vec<Vec<bool>> = include_str!("fixtures/qrencode-x-matrix.txt")
        .lines()
        .map(|row| row.bytes().map(|b| b == b'1').collect())
        .collect();
    for flag in ["", "--rle"] {
        let result = shell.exec(&format!("qrencode -t SVG {flag} x")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let mut actual = vec![vec![false; 21]; 21];
        let mut count = 0;
        for rect in result
            .stdout
            .lines()
            .filter(|line| line.starts_with("\t\t\t<rect "))
        {
            let number = |name| -> usize {
                rect.split_once(&format!("{name}=\""))
                    .unwrap()
                    .1
                    .split('"')
                    .next()
                    .unwrap()
                    .parse()
                    .unwrap()
            };
            let (x, y, width) = (number("x"), number("y"), number("width"));
            assert_eq!(number("height"), 1);
            assert!(width > 0 && x + width <= 21 && y < 21);
            if flag.is_empty() {
                assert_eq!(width, 1);
            } else {
                assert!(x == 0 || !expected[y][x - 1]);
                assert!(x + width == 21 || !expected[y][x + width]);
            }
            for cell in &mut actual[y][x..x + width] {
                assert!(!*cell, "overlapping rectangles");
                *cell = true;
            }
            count += 1;
        }
        assert_eq!(actual, expected);
        assert_eq!(count, if flag.is_empty() { 232 } else { 115 });
    }
}

#[test]
fn rle_leaves_other_formats_unchanged_and_rejects_a_value() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for kind in ["ASCII", "EPS", "PNG", "XPM"] {
        let command = format!("qrencode -t {kind} -o - --micro 12345");
        let baseline = shell.exec(&command).unwrap();
        let result = shell.exec(&format!("{command} --rle")).unwrap();
        assert_eq!(baseline.exit_code, 0, "{}", baseline.stderr);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, baseline.stdout);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("qrencode --rle=yes -t SVG x").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "qrencode: option '--rle' doesn't allow an argument\nTry \"qrencode --help\" for more information.\n"
    );
}

#[test]
fn rle_file_output_respects_bounds_and_preserves_the_destination() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let expected = shell.exec("qrencode --rle -t SVG x").unwrap();
    assert_eq!(expected.exit_code, 0, "{}", expected.stderr);
    let result = shell.exec("qrencode --rle -t SVG -o /qr.svg x").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/qr.svg", &Default::default())).unwrap(),
        expected.stdout.as_bytes()
    );
    for (extra, limits) in [
        ("-s 2147483647", ShellLimits::default()),
        ("-m 2147483647", ShellLimits::default()),
        (
            "",
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
        ),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/qr.svg",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(limits);
        let result = shell
            .exec(&format!("qrencode --rle -t SVG -o /qr.svg {extra} x"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{extra}");
        assert_eq!(
            result.stderr,
            if extra.is_empty() {
                "qrencode: QR output exceeds byte limit\n"
            } else {
                "qrencode: QR output exceeds memory budget\n"
            }
        );
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/qr.svg", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
