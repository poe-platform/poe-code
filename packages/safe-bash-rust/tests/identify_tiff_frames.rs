use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Uncompressed grayscale directories with differing geometry, depth, and resolution.
// Geometry/count/order expectations were checked with ImageMagick 7.1.2-37.
fn tiff(count: usize, little: bool, big: bool) -> Vec<u8> {
    fn put(out: &mut [u8], n: usize, little: bool) {
        let width = out.len();
        for (i, byte) in out.iter_mut().enumerate() {
            *byte = (n >> (8 * if little { i } else { width - i - 1 })) as u8;
        }
    }
    let (header, count_size, entry_size, offset_size) =
        if big { (16, 8, 20, 8) } else { (8, 2, 12, 4) };
    let mut bytes = vec![0; header];
    bytes[..2].copy_from_slice(if little { b"II" } else { b"MM" });
    put(&mut bytes[2..4], if big { 43 } else { 42 }, little);
    if big {
        put(&mut bytes[4..6], 8, little);
    }
    let mut link = if big { 8 } else { 4 };
    for i in 0..count {
        let directory = bytes.len();
        put(&mut bytes[link..link + offset_size], directory, little);
        let (w, h) = (32 + i % 5, 24 + i % 7);
        let depth = if i % 2 == 0 { 8 } else { 16 };
        let pixels = directory + count_size + 12 * entry_size + offset_size + 16;
        let fields = [
            (256, 4, w),
            (257, 4, h),
            (258, 3, depth),
            (259, 3, 1),
            (262, 3, 1),
            (273, 4, pixels),
            (277, 3, 1),
            (278, 4, h),
            (279, 4, w * h * depth / 8),
            (282, 5, 72 + i),
            (283, 5, 144 + i),
            (296, 3, 2),
        ];
        bytes.resize(pixels + w * h * depth / 8, 0);
        put(
            &mut bytes[directory..directory + count_size],
            fields.len(),
            little,
        );
        for (j, (tag, kind, value)) in fields.into_iter().enumerate() {
            let at = directory + count_size + j * entry_size;
            put(&mut bytes[at..at + 2], tag, little);
            put(&mut bytes[at + 2..at + 4], kind, little);
            put(&mut bytes[at + 4..at + 4 + offset_size], 1, little);
            let value_at = at + 4 + offset_size;
            if kind == 5 {
                let rational = if big {
                    value_at
                } else {
                    pixels - 16 + (j - 9) * 8
                };
                if !big {
                    put(&mut bytes[value_at..value_at + 4], rational, little);
                }
                put(&mut bytes[rational..rational + 4], value, little);
                put(&mut bytes[rational + 4..rational + 8], 1, little);
            } else {
                put(
                    &mut bytes[value_at..value_at + if kind == 3 { 2 } else { 4 }],
                    value,
                    little,
                );
            }
        }
        link = directory + count_size + fields.len() * entry_size;
    }
    bytes
}

fn shell(bytes: &[u8]) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/frames.tiff",
        bytes,
        &Default::default(),
    ))
    .unwrap();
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
fn identify_tiff_enumerates_and_selects_actual_directory_metadata() {
    for big in [false, true] {
        for little in [false, true] {
            for count in [1, 10, 100] {
                let bytes = tiff(count, little, big);
                let (mut shell, fs) = shell(&bytes);
                let mut cases = vec![
                    (String::new(), (0..count).collect::<Vec<_>>()),
                    ("[0]".into(), vec![0]),
                ];
                if count > 1 {
                    cases.extend([
                        (format!("[{}]", count - 1), vec![count - 1]),
                        ("[1]".into(), vec![1]),
                        ("[2-0]".into(), vec![2, 1, 0]),
                        ("[0-2]".into(), vec![0, 1, 2]),
                        ("[2,0,2]".into(), vec![2, 0, 2]),
                        ("[-1]".into(), vec![count - 1]),
                    ]);
                }
                for (selection, frames) in cases {
                    for ping in ["", "-ping"] {
                        let command = format!(
                            "identify {ping} -format '%m %s %w %h %n %z %x %y %U\\n' '/frames.tiff{selection}'"
                        );
                        let result = shell.exec(&command).unwrap();
                        let expected: String = frames
                            .iter()
                            .map(|i| {
                                format!(
                                    "{} {i} {} {} {} {} {} {} PixelsPerInch\n",
                                    if big { "TIFF64" } else { "TIFF" },
                                    32 + i % 5,
                                    24 + i % 7,
                                    frames.len(),
                                    if i % 2 == 0 { 8 } else { 16 },
                                    72 + i,
                                    144 + i
                                )
                            })
                            .collect();
                        assert_eq!(
                            result.exit_code, 0,
                            "{command} big={big} little={little}: {result:?}"
                        );
                        assert_eq!(
                            result.stdout, expected,
                            "{command} big={big} little={little}"
                        );
                        assert_eq!(result.stderr, "");
                        assert!(!result.used_typescript_bridge);
                    }
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/frames.tiff",
                        &Default::default()
                    ))
                    .unwrap(),
                    bytes
                );
            }
        }
    }
}

#[test]
fn identify_tiff_ranges_aliases_and_unformatted_output() {
    let bytes = tiff(3, true, false);
    let (mut shell, _) = shell(&bytes);
    for command in ["identify", "magick identify"] {
        for ping in ["", "-ping"] {
            let result = shell
                .exec(&format!(
                    "{command} {ping} -format '%s %w %h %n\\n' 'tiff:/frames.tiff[1-5]'"
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "1 33 25 2\n2 34 26 2\n", "")
            );
            let result = shell
                .exec(&format!(
                    "{command} {ping} -format '%s %w %h %n\\n' '/frames.tiff[100,0]'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "0 32 24 1\n");
            let result = shell
                .exec(&format!("{command} {ping} /frames.tiff"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let lines: Vec<_> = result.stdout.lines().collect();
            assert_eq!(lines.len(), 3);
            for (i, line) in lines.iter().enumerate() {
                assert!(
                    line.starts_with(&format!("/frames.tiff[{i}] TIFF {}x{}", 32 + i, 24 + i)),
                    "{line}"
                );
            }
        }
    }
    let result = shell
        .exec("cat /frames.tiff | identify -format '%s %w %h %n\\n' '-[2]'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "2 34 26 1\n", "")
    );
    let result = shell.exec("identify -verbose '/frames.tiff[2]'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("Geometry: 34x26+0+0"));
    assert!(result.stdout.contains("Resolution: 74x146"));
}

#[test]
fn identify_tiff_rejects_nonexistent_frames_and_malformed_chains() {
    for big in [false, true] {
        let bytes = tiff(3, true, big);
        let (mut shell, _) = shell(&bytes);
        for selection in ["[3]", "[100]", "[12-15]", "[-20]"] {
            for ping in ["", "-ping"] {
                let result = shell
                    .exec(&format!(
                        "identify {ping} -format '%s %w %h %n' '/frames.tiff{selection}'"
                    ))
                    .unwrap();
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.is_empty());
            }
        }
        let (header, count_size, entry_size, offset_size) =
            if big { (16, 8, 20, 8) } else { (8, 2, 12, 4) };
        let link = header + count_size + 12 * entry_size;
        let mut cycle = bytes.clone();
        cycle[link..link + offset_size].fill(0);
        cycle[link] = header as u8;
        let mut outside = bytes.clone();
        outside[link..link + offset_size].fill(255);
        for malformed in [cycle, outside, bytes[..link + offset_size - 1].to_vec()] {
            let (mut shell, _) = self::shell(&malformed);
            for ping in ["", "-ping"] {
                let result = shell
                    .exec(&format!(
                        "identify {ping} -format '%s %w %h %n' /frames.tiff"
                    ))
                    .unwrap();
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.is_empty());
            }
        }
    }
}
