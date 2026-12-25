use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::RefCell;
use std::sync::Arc;

struct CancelOnAllocation;
thread_local! {
    static CANCEL: RefCell<Option<CancellationToken>> = const { RefCell::new(None) };
}
fn cancel_large_allocation(size: usize) {
    if size >= 65536 {
        CANCEL.with(|slot| {
            if let Some(token) = slot.borrow().as_ref() {
                token.cancel();
            }
        });
    }
}
unsafe impl GlobalAlloc for CancelOnAllocation {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        cancel_large_allocation(layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        cancel_large_allocation(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        cancel_large_allocation(size);
        unsafe { System.realloc(pointer, layout, size) }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) }
    }
}
#[global_allocator]
static ALLOCATOR: CancelOnAllocation = CancelOnAllocation;

const ARCHIVE: &[u8] = include_bytes!("fixtures/seven-zip.zip");

fn shell(input: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/fixture.zip",
        input,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn native_zip_stdout_matches_recorded_7zip() {
    // Recorded 7-Zip 25.01: exit 0, empty stderr, 0..255 repeated 256 times.
    // SHA-256: 7daca2095d0438260fa849183dfc67faa459fdf4936e1bc91eec6b281b27e4c2.
    let mut sh = shell(ARCHIVE);
    let result = sh.exec("7zz x -so fixture.zip").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        (0..=255u8).cycle().take(65536).collect::<Vec<_>>()
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(sh.exec("test ! -e data.bin").unwrap().exit_code, 0);
    assert_eq!(
        sh.exec("7z x fixture.zip -so").unwrap().stdout,
        result.stdout
    );
    assert_eq!(
        sh.exec("command -v 7zz; command -v 7z").unwrap().stdout,
        "7zz\n7z\n"
    );
}

#[test]
fn unsupported_profiles_and_corrupt_archives_fail_explicitly() {
    let mut sh = shell(ARCHIVE);
    for command in [
        "7zz",
        "7zz a fixture.zip",
        "7zz x fixture.zip",
        "7zz x -so -psecret fixture.zip",
        "7zz x -so -o/out fixture.zip",
        "7zz x -so fixture.zip data.bin",
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 7, "{command}: {result:?}");
        assert!(
            result
                .stderr
                .contains("supported profile: 7zz x -so ARCHIVE.zip"),
            "{result:?}"
        );
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    for input in [b"not a ZIP".as_slice(), &ARCHIVE[..ARCHIVE.len() - 1]] {
        let result = shell(input).exec("7zz x -so fixture.zip").unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert!(result.stderr.contains("7zz:"));
        assert!(result.stdout.is_empty());
    }
    let mut corrupt = ARCHIVE.to_vec();
    // Preserve directory consistency while replacing the recorded checksum.
    corrupt[14] ^= 1;
    corrupt[617 + 16] ^= 1;
    let result = shell(&corrupt).exec("7zz x -so fixture.zip").unwrap();
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert!(result.stderr.contains("CRC32"), "{result:?}");
    assert!(result.stdout.is_empty());
    assert_eq!(sh.exec("7zz x -so missing.zip").unwrap().exit_code, 2);
}

#[test]
fn native_zip_extraction_enforces_budgets_and_cancellation() {
    let mut sh = shell(ARCHIVE);
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: ARCHIVE.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 65535,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 32768,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        sh.set_limits(limits);
        let result = sh.exec("7zz x -so fixture.zip");
        let message = match result {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(result.stdout.is_empty());
                result.stderr
            }
        };
        assert!(message.contains(diagnostic), "{message}");
    }
    sh.set_limits(ShellLimits {
        max_input_bytes: ARCHIVE.len(),
        max_output_bytes: 65536,
        ..Default::default()
    });
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        sh.exec_cancellable("7zz x -so fixture.zip", ExecOptions::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(sh.exec("7zz x -so fixture.zip").unwrap().exit_code, 0);
}

#[test]
fn cancellation_during_extraction_releases_memory_and_publishes_nothing() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/fixture.zip",
        ARCHIVE,
        &Default::default(),
    ))
    .unwrap();
    let budget = safe_bash_rust::ExecutionBudget::new(Default::default(), None);
    CANCEL.with(|slot| *slot.borrow_mut() = Some(budget.cancel_token.clone()));
    let result = safe_bash_rust::commands::archive::try_run_archive_command(
        "7zz",
        &["x".into(), "-so".into(), "fixture.zip".into()],
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    );
    CANCEL.with(|slot| *slot.borrow_mut() = None);
    let result = result.expect("7zz must be handled natively");
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("cancelled"), "{result:?}");
    assert!(result.stdout.is_empty());
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn unsupported_zip_methods_and_encryption_are_rejected() {
    for (local, central, value, diagnostic) in [
        (8, 617 + 10, 9, "compression method"),
        (6, 617 + 8, 1, "encrypted"),
    ] {
        let mut bytes = ARCHIVE.to_vec();
        bytes[local] = value;
        bytes[central] = value;
        let result = shell(&bytes).exec("7zz x -so fixture.zip").unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains(diagnostic), "{result:?}");
    }
}

#[test]
fn stored_members_are_concatenated_and_directories_are_skipped() {
    let result = shell(include_bytes!("fixtures/seven-zip-stored.zip"))
        .exec("7zz x -so fixture.zip")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.is_empty());
    assert_eq!(stream_string_to_bytes(&result.stdout), b"first\x00\xfflast");
    let result = shell(b"PK\x05\x06\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0")
        .exec("7zz x -so fixture.zip")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
}
