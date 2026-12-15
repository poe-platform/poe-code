use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] = include_bytes!("../../safe-bash-command-qpdf/src/fixtures/recompress-small.pdf");

fn shell(limits: ShellLimits) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (path, bytes) in [(b"/in.pdf".as_slice(), INPUT), (b"/out.pdf", b"KEEP")] {
        run_fuse_future(write_fuse_file(&fs.fuse(), path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
        cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
    });
    shell.set_limits(limits);
    (shell, fs)
}

#[test]
fn recompresses_flate_and_preserves_decoded_image() {
    for flags in ["", "--stream-data=compress", "--linearize", "--object-streams=generate", "--split-pages", "--pages . 1,1 --"] {
        let (mut shell, fs) = shell(ShellLimits::default());
        let original = shell.exec("qpdf in.pdf --show-object=5 --filtered-stream-data").unwrap();
        assert_eq!(original.exit_code, 0, "{}", original.stderr);
        let result = shell.exec(&format!("qpdf in.pdf --recompress-flate {flags} out.pdf")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let name = if flags == "--split-pages" { "out-1.pdf" } else { "out.pdf" };
        let checked = shell.exec(&format!("qpdf {name} --check")).unwrap();
        assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
        let pages = shell.exec(&format!("qpdf {name} --show-pages --with-images")).unwrap();
        assert_eq!(pages.exit_code, 0, "{}", pages.stderr);
        let image = pages.stdout.split("/Im0: ").nth(1).unwrap().split_whitespace().next().unwrap();
        let raw = shell.exec(&format!("qpdf {name} --show-object={image} --raw-stream-data")).unwrap();
        assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
        assert!(raw.stdout.chars().count() < 100);
        let decoded = shell.exec(&format!("qpdf {name} --show-object={image} --filtered-stream-data")).unwrap();
        assert_eq!(decoded.exit_code, 0, "{}", decoded.stderr);
        assert_eq!(decoded.stdout, original.stdout);
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), INPUT);
    }
}

#[test]
fn recompresses_multiple_streams_with_filter_and_decode_level_controls() {
    const MULTI: &[u8] = include_bytes!("../../safe-bash-command-qpdf/src/fixtures/recompress-streams.pdf");
    for level in ["none", "generalized", "specialized", "all"] {
        let (mut shell, fs) = shell(ShellLimits::default());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", MULTI, &Default::default())).unwrap();
        let result = shell.exec(&format!("qpdf in.pdf --recompress-flate --decode-level={level} out.pdf")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        for id in 7..=10 {
            let original = shell.exec(&format!("qpdf in.pdf --show-object={id} --raw-stream-data")).unwrap();
            let raw = shell.exec(&format!("qpdf out.pdf --show-object={id} --raw-stream-data")).unwrap();
            assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
            if id == 7 && level != "none" {
                assert!(raw.stdout.len() < original.stdout.len());
            } else if id == 8 {
                assert!(raw.stdout.chars().count() <= original.stdout.chars().count());
            } else if id != 10 || matches!(level, "none" | "generalized") {
                assert_eq!(raw.stdout, original.stdout, "{id}/{level}");
            }
            let original = shell.exec(&format!("qpdf in.pdf --show-object={id} --filtered-stream-data")).unwrap();
            let decoded = shell.exec(&format!("qpdf out.pdf --show-object={id} --filtered-stream-data")).unwrap();
            assert_eq!(decoded.exit_code, 0, "{}", decoded.stderr);
            assert_eq!(decoded.stdout, original.stdout, "{id}/{level}");
        }
    }
}

#[test]
fn recompression_releases_native_memory_admission() {
    use safe_bash_rust::{ExecutionBudget, commands::archive::try_run_archive_command};
    for maximum in [1024, 16 * 1024 * 1024] {
        let (_, fs) = shell(ShellLimits::default());
        let budget = ExecutionBudget::new(ShellLimits { max_memory_bytes: maximum, ..Default::default() }, None);
        let result = try_run_archive_command("qpdf", &["in.pdf".into(), "--recompress-flate".into(), "out.pdf".into()], "", "/", &Default::default(), &fs.fuse(), &budget).unwrap();
        assert_eq!(result.exit_code, if maximum == 1024 { 2 } else { 0 }, "{}", result.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn recompression_respects_disabled_decoding_and_preservation() {
    for flags in ["--decode-level=none", "--stream-data=preserve"] {
        let (mut shell, _) = shell(ShellLimits::default());
        let original = shell.exec("qpdf in.pdf --show-object=5 --raw-stream-data").unwrap();
        let result = shell.exec(&format!("qpdf in.pdf --recompress-flate {flags} out.pdf")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
        let raw = shell.exec("qpdf out.pdf --show-object=5 --raw-stream-data").unwrap();
        assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
        assert_eq!(raw.stdout, original.stdout, "{flags}");
    }
}

#[test]
fn recompression_failures_preserve_files() {
    for mode in ["memory", "output", "cancel"] {
        let limits = match mode {
            "memory" => ShellLimits { max_memory_bytes: 1024, ..Default::default() },
            "output" => ShellLimits { max_output_bytes: 100, ..Default::default() },
            _ => ShellLimits::default(),
        };
        let (mut shell, fs) = shell(limits);
        let command = "qpdf in.pdf --recompress-flate out.pdf";
        if mode == "cancel" {
            let token = safe_bash_rust::CancellationToken::new(); token.cancel();
            assert!(shell.exec_cancellable(command, Default::default(), token).is_err());
        } else {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 2, "{result:?}");
            assert!(result.stderr.contains("limit"), "{}", result.stderr);
        }
        for (path, bytes) in [(b"/in.pdf".as_slice(), INPUT), (b"/out.pdf", b"KEEP")] {
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(), bytes);
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("ls -1 /").unwrap().stdout, "dev\nin.pdf\nout.pdf\n");
    }
}
