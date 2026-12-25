use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::memory::MemoryVfsLimits;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] = include_bytes!("../../safe-bash-command-mupdf-wasm/src/fixtures/shapes.pdf");

#[test]
fn native_mutool_matches_recorded_mupdf_pixels() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/shapes.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("mutool draw -N -q -F png -o rendered.png shapes.pdf")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/rendered.png",
        &Default::default(),
    ))
    .unwrap();
    let image = terminal_png_rust::png::decode(&bytes, 100_000).unwrap();
    assert_eq!((image.width, image.height), (128, 128));
    let digest = safe_bash_checksum_engine::sha256_bytes(image.pixels.as_flattened());
    assert_eq!(
        digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>(),
        "ac6be32f69543e2ef892aa5579aa9fe204969e18b6b4c35ecbf19dbe59173827"
    );
}

fn run(
    input: &[u8],
    args: &[&str],
    budget: &ExecutionBudget,
    limits: MemoryVfsLimits,
    success: bool,
) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/shapes.pdf".as_slice(), input),
        (b"/rendered.png", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    fs.set_max_file_bytes(limits.max_file_bytes);
    fs.set_max_total_bytes(limits.max_total_bytes);
    let result = try_run_archive_command(
        "mutool",
        &args.iter().map(|s| (*s).into()).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        budget,
    )
    .unwrap();
    assert_eq!(
        result.exit_code == 0,
        success,
        "{}; shell limits: {:?}; file limits: {:?}",
        result.stderr,
        budget.limits,
        limits
    );
    if !success {
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rendered.png",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/shapes.pdf",
            &Default::default()
        ))
        .unwrap(),
        input
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

const ARGS: &[&str] = &[
    "draw",
    "-N",
    "-q",
    "-F",
    "png",
    "-o",
    "rendered.png",
    "shapes.pdf",
];

#[test]
fn invalid_inputs_and_arguments_preserve_destination() {
    for input in [b"".as_slice(), b"not a PDF", b"%PDF-1.4\ntruncated"] {
        run(
            input,
            ARGS,
            &ExecutionBudget::default(),
            Default::default(),
            false,
        );
    }
    for tail in [
        &["0"][..],
        &["2"],
        &["1-2"],
        &["-r", "144"],
        &["-F", "svg"],
        &["-o", "-"],
        &["-o", "%d.png"],
        &["-o"],
    ] {
        let mut args = ARGS.to_vec();
        args.extend(tail);
        run(
            INPUT,
            &args,
            &ExecutionBudget::default(),
            Default::default(),
            false,
        );
    }
    let mut args = ARGS.to_vec();
    args.push("1");
    run(
        INPUT,
        &args,
        &ExecutionBudget::default(),
        Default::default(),
        true,
    );
}

#[test]
fn caller_limits_and_cancellation_preserve_destination() {
    for limits in [
        ShellLimits {
            max_input_bytes: 100,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 100,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 100_000,
            ..Default::default()
        },
        ShellLimits {
            max_pdf_parser_tokens: 10,
            ..Default::default()
        },
        ShellLimits {
            max_filesystem_operations: 1,
            ..Default::default()
        },
    ] {
        run(
            INPUT,
            ARGS,
            &ExecutionBudget::new(limits, None),
            Default::default(),
            false,
        );
    }
    run(
        INPUT,
        ARGS,
        &ExecutionBudget::new(Default::default(), Some(0)),
        Default::default(),
        false,
    );
    let budget = ExecutionBudget::default();
    budget.cancel_token.cancel();
    run(INPUT, ARGS, &budget, Default::default(), false);
    for limits in [
        MemoryVfsLimits {
            max_file_bytes: 100,
            ..Default::default()
        },
        MemoryVfsLimits {
            max_total_bytes: INPUT.len() + 4,
            ..Default::default()
        },
    ] {
        run(INPUT, ARGS, &ExecutionBudget::default(), limits, false);
    }
}
