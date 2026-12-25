use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SOURCE: &[u8] = include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/copy-none.jpg");

#[test]
fn jpegtran_copy_none_keeps_jfif_color_interpretation() {
    let records: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-jpegtran/src/fixtures/color-interpretation.json"
    ))
    .unwrap();
    use mcp_protocol_rust::formats::base64_decode;
    for entry in records.as_array().unwrap() {
        let source = base64_decode(entry["input"].as_str().unwrap()).unwrap();
        let (result, bytes) = run(&source, "-copy none -rotate 90 -perfect");
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let (result, all) = run(&source, "-copy all -rotate 90 -perfect");
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(metadata(&all), metadata(&source));
        assert_eq!(coefficients(&bytes), coefficients(&all));
        let image = terminal_png_rust::jpeg::decode(&bytes, 1 << 20).unwrap();
        let expected = terminal_png_rust::jpeg::decode(&all, 1 << 20).unwrap();
        assert_eq!(image.pixels, expected.pixels, "{}", entry["name"]);
    }
}

#[test]
fn jpegtran_rotates_in_native_only_mode() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/source.jpg",
        SOURCE,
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
    let result = shell
        .exec("jpegtran -copy all -rotate 90 -perfect -outfile result.jpg source.jpg")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let bytes = run_fuse_future(read_fuse_file(&*fs, b"/result.jpg", &Default::default())).unwrap();
    let reference =
        include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/copy-none-reference.jpg");
    assert_eq!(coefficients(&bytes), coefficients(reference));
    assert_eq!(metadata(&bytes), metadata(SOURCE));
    let image = terminal_png_rust::jpeg::decode(&bytes, 1 << 20).unwrap();
    let expected = terminal_png_rust::jpeg::decode(reference, 1 << 20).unwrap();
    assert_eq!((image.width, image.height), (64, 64));
    assert_eq!(image.pixels, expected.pixels);
}

const ALIGNED: &[u8] =
    include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/complete-mcu.jpg");
const ALIGNED_REFERENCE: &[u8] =
    include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/complete-mcu-reference.jpg");
const PARTIAL: &[u8] =
    include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/partial-mcu-oriented.jpg");
const PARTIAL_REFERENCE: &[u8] = include_bytes!(
    "../../safe-bash-command-jpegtran/src/fixtures/partial-mcu-rotated-reference.jpg"
);

fn run(input: &[u8], flags: &str) -> (safe_bash_rust::ExecOutput, Vec<u8>) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/source.jpg".as_slice(), input),
        (b"/result.jpg", b"keep me"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("jpegtran {flags} -outfile result.jpg source.jpg"))
        .unwrap();
    let bytes = run_fuse_future(read_fuse_file(&*fs, b"/result.jpg", &Default::default())).unwrap();
    (result, bytes)
}

#[test]
fn jpegtran_matches_recorded_rotations_and_retains_metadata() {
    for (input, reference, mode) in [
        (ALIGNED, ALIGNED_REFERENCE, "-perfect"),
        (PARTIAL, PARTIAL_REFERENCE, "-trim"),
    ] {
        let (result, bytes) = run(input, &format!("-copy all -rotate 90 {mode}"));
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(coefficients(&bytes), coefficients(reference));
        assert_eq!(metadata(&bytes), metadata(input));
    }
}

#[test]
fn jpegtran_rejects_incomplete_edges_malformed_input_and_unsupported_options_atomically() {
    for (input, flags) in [
        (PARTIAL, "-copy all -rotate 90 -perfect"),
        (&SOURCE[..SOURCE.len() - 2], "-copy all -rotate 90 -perfect"),
        (b"not a JPEG".as_slice(), "-copy all -rotate 90 -trim"),
        (
            include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/progressive.jpg")
                .as_slice(),
            "-copy all -rotate 90 -perfect",
        ),
        (SOURCE, "-copy all -rotate 270 -perfect"),
        (SOURCE, "-copy all -rotate 90 -perfect -trim"),
        (SOURCE, "-copy all -rotate 90"),
    ] {
        let (result, bytes) = run(input, flags);
        assert_eq!(result.exit_code, 1, "{flags}: {}", result.stderr);
        assert!(result.stderr.starts_with("jpegtran:"));
        assert_eq!(bytes, b"keep me");
    }
}

fn metadata(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut p = 2;
    let mut result = vec![];
    while bytes[p + 1] != 0xda {
        let end = p + 2 + u16::from_be_bytes(bytes[p + 2..p + 4].try_into().unwrap()) as usize;
        if matches!(bytes[p + 1], 0xe0..=0xef | 0xfe) {
            result.push(bytes[p..end].to_vec());
        }
        p = end;
    }
    result
}

// Independent, test-only canonical code reader, comparing every visible coefficient
// and quantization entry with the recorded libjpeg-turbo outputs. No native process.
#[allow(clippy::type_complexity)]
fn coefficients(
    bytes: &[u8],
) -> (
    usize,
    usize,
    Vec<(u8, Vec<u16>)>,
    Vec<(u8, usize, usize, u8, Vec<i32>)>,
) {
    use std::collections::BTreeMap;
    let mut zigzag = vec![];
    for d in 0_usize..15 {
        let mut diagonal: Vec<_> = (d.saturating_sub(7)..=d.min(7))
            .map(|y| y * 8 + d - y)
            .collect();
        if d % 2 == 0 {
            diagonal.reverse();
        }
        zigzag.extend(diagonal);
    }
    let (mut p, mut width, mut height, mut mh, mut mv) = (2, 0, 0, 0, 0);
    let mut quant = vec![];
    let mut components = vec![];
    let mut tables = BTreeMap::new();
    let mut selectors = BTreeMap::new();
    loop {
        assert_eq!(bytes[p], 255);
        let marker = bytes[p + 1];
        let end = p + 2 + u16::from_be_bytes(bytes[p + 2..p + 4].try_into().unwrap()) as usize;
        p += 4;
        match marker {
            0xdb => {
                while p < end {
                    let info = bytes[p];
                    p += 1;
                    let mut q = vec![0; 64];
                    for &k in &zigzag {
                        q[k] = if info >> 4 == 0 {
                            let n = bytes[p] as u16;
                            p += 1;
                            n
                        } else {
                            let n = u16::from_be_bytes(bytes[p..p + 2].try_into().unwrap());
                            p += 2;
                            n
                        };
                    }
                    quant.push((info & 15, q));
                }
            }
            0xc4 => {
                while p < end {
                    let id = bytes[p];
                    p += 1;
                    let counts = &bytes[p..p + 16];
                    p += 16;
                    let (mut code, mut table) = (0_u32, BTreeMap::new());
                    for (i, &count) in counts.iter().enumerate() {
                        for _ in 0..count {
                            table.insert((i + 1, code), bytes[p]);
                            p += 1;
                            code += 1;
                        }
                        code *= 2;
                    }
                    tables.insert(id, table);
                }
            }
            0xc0 => {
                height = u16::from_be_bytes(bytes[p + 1..p + 3].try_into().unwrap()) as usize;
                width = u16::from_be_bytes(bytes[p + 3..p + 5].try_into().unwrap()) as usize;
                for c in bytes[p + 6..end].as_chunks::<3>().0 {
                    let (h, v) = ((c[1] >> 4) as usize, (c[1] & 15) as usize);
                    mh = mh.max(h);
                    mv = mv.max(v);
                    components.push((c[0], h, v, c[2], Vec::new()));
                }
            }
            0xda => {
                for c in bytes[p + 1..end - 3].as_chunks::<2>().0 {
                    selectors.insert(c[0], (c[1] >> 4, 16 + (c[1] & 15)));
                }
                p = end;
                break;
            }
            _ => {}
        }
        p = end;
    }
    let mut entropy = vec![];
    while p < bytes.len() - 2 {
        let byte = bytes[p];
        p += 1;
        if byte == 255 {
            assert_eq!(bytes[p], 0);
            p += 1;
        }
        for i in (0..8).rev() {
            entropy.push((byte >> i) & 1);
        }
    }
    let mut bits = entropy.into_iter();
    let mut value = |table: u8| -> (u8, i32) {
        let (mut code, mut size) = (0, 0);
        let symbol = loop {
            code = code * 2 + bits.next().unwrap() as u32;
            size += 1;
            if let Some(&s) = tables[&table].get(&(size, code)) {
                break s;
            }
            assert!(size < 16);
        };
        let n = symbol & 15;
        let mut value = 0;
        for _ in 0..n {
            value = value * 2 + bits.next().unwrap() as i32;
        }
        if n > 0 && value < 1 << (n - 1) {
            value -= (1 << n) - 1;
        }
        (symbol, value)
    };
    let mut preds = BTreeMap::new();
    for c in &mut components {
        c.4.resize(
            (width * c.1).div_ceil(mh * 8) * (height * c.2).div_ceil(mv * 8) * 64,
            0,
        );
    }
    for my in 0..height.div_ceil(mv * 8) {
        for mx in 0..width.div_ceil(mh * 8) {
            for (id, h, v, _, coefficients) in &mut components {
                for y in 0..*v {
                    for x in 0..*h {
                        let (dc, ac) = selectors[id];
                        let pred = preds.entry(*id).or_insert(0);
                        *pred += value(dc).1;
                        let mut block = [0; 64];
                        block[0] = *pred;
                        let mut k = 1;
                        while k < 64 {
                            let (s, n) = value(ac);
                            if s == 0 {
                                break;
                            }
                            if s == 240 {
                                k += 16;
                            } else {
                                k += (s >> 4) as usize;
                                block[zigzag[k]] = n;
                                k += 1;
                            }
                        }
                        let (cols, rows) = (
                            (width * *h).div_ceil(mh * 8),
                            (height * *v).div_ceil(mv * 8),
                        );
                        let (bx, by) = (mx * *h + x, my * *v + y);
                        if bx < cols && by < rows {
                            coefficients[(by * cols + bx) * 64..(by * cols + bx + 1) * 64]
                                .copy_from_slice(&block);
                        }
                    }
                }
            }
        }
    }
    quant.sort_by_key(|q| q.0);
    (width, height, quant, components)
}

#[test]
fn jpegtran_copy_none_preserves_color_interpretation_and_coefficients() {
    for (input, reference) in [
        (
            SOURCE,
            include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/copy-none-reference.jpg")
                .as_slice(),
        ),
        (
            include_bytes!("../../safe-bash-command-jpegtran/src/fixtures/copy-none-cmyk.jpg")
                .as_slice(),
            include_bytes!(
                "../../safe-bash-command-jpegtran/src/fixtures/copy-none-cmyk-reference.jpg"
            )
            .as_slice(),
        ),
    ] {
        let (result, bytes) = run(input, "-copy none -rotate 90 -perfect");
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(coefficients(&bytes), coefficients(reference));
        assert!(metadata(&bytes).iter().all(|segment| (segment[1] == 0xee
            && segment[4..].starts_with(b"Adobe"))
            || (segment[1] == 0xe0 && segment[4..].starts_with(b"JFIF\0"))));
    }
}

#[test]
fn jpegtran_budgets_and_cancellation_preserve_destination() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    for (cancelled, limits) in [
        (
            false,
            ShellLimits {
                max_input_bytes: SOURCE.len() - 1,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_memory_bytes: SOURCE.len() + 64,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_output_bytes: 128,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
        ),
        (true, ShellLimits::default()),
    ] {
        let fs = MemoryVfs::new().fuse();
        for (name, bytes) in [
            (b"/source.jpg".as_slice(), SOURCE),
            (b"/result.jpg", b"keep me"),
        ] {
            run_fuse_future(write_fuse_file(&fs, name, bytes, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::new(limits, None);
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = [
            "-copy",
            "all",
            "-rotate",
            "90",
            "-perfect",
            "-outfile",
            "result.jpg",
            "source.jpg",
        ]
        .map(str::to_owned);
        let result = safe_bash_rust::commands::archive::try_run_archive_command(
            "jpegtran",
            &args,
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/result.jpg", &Default::default())).unwrap(),
            b"keep me"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn jpegtran_replaces_atomically_preserves_mode_and_rejects_symlink_destinations() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/source.jpg",
        SOURCE,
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
    assert_eq!(
        shell
            .exec("printf original > /result.jpg; chmod 640 /result.jpg; ln /result.jpg /held.jpg")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell
        .exec("jpegtran -copy all -rotate 90 -perfect -outfile /result.jpg /source.jpg")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        shell
            .exec("cat /held.jpg; stat -c %a /result.jpg")
            .unwrap()
            .stdout,
        "original640\n"
    );
    assert_eq!(
        shell.exec("ln -s /held.jpg /link.jpg").unwrap().exit_code,
        0
    );
    let result = shell
        .exec("jpegtran -copy all -rotate 90 -perfect -outfile /link.jpg /source.jpg")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{}", result.stderr);
    assert_eq!(
        shell
            .exec("cat /held.jpg; readlink /link.jpg")
            .unwrap()
            .stdout,
        "original/held.jpg\n"
    );
    let result = shell
        .exec("jpegtran -copy all -rotate 90 -perfect -outfile /source.jpg /source.jpg")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
}

#[test]
fn jpegtran_checks_frame_sizes_and_malformed_segments_before_publication() {
    let mut p = 2;
    while SOURCE[p + 1] != 0xc0 {
        p += 2 + u16::from_be_bytes(SOURCE[p + 2..p + 4].try_into().unwrap()) as usize;
    }
    let mut right_edge = SOURCE.to_vec();
    right_edge[p + 7..p + 9].copy_from_slice(&63_u16.to_be_bytes());
    let (result, output) = run(&right_edge, "-copy all -rotate 90 -perfect");
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let rotated = coefficients(&output);
    assert_eq!((rotated.0, rotated.1), (64, 63));

    for (width, height, mode) in [
        (64, 63, "-perfect"),
        (64, 7, "-trim"),
        (65535, 65535, "-trim"),
        (0, 64, "-perfect"),
    ] {
        let mut bytes = SOURCE.to_vec();
        bytes[p + 5..p + 7].copy_from_slice(&(height as u16).to_be_bytes());
        bytes[p + 7..p + 9].copy_from_slice(&(width as u16).to_be_bytes());
        let (result, output) = run(&bytes, &format!("-copy all -rotate 90 {mode}"));
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert_eq!(output, b"keep me");
    }
    for end in [0, 1, 2, 3, 4, p + 8, SOURCE.len() / 2, SOURCE.len() - 1] {
        let (result, output) = run(&SOURCE[..end], "-copy all -rotate 90 -perfect");
        assert_eq!(result.exit_code, 1, "prefix {end}: {}", result.stderr);
        assert_eq!(output, b"keep me");
    }
}
