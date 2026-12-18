use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::{Cell, RefCell};

struct AllocationSpy;
thread_local! {
    static LARGE_ALLOCATIONS: Cell<Option<usize>> = const { Cell::new(None) };
    static CANCEL_ON_PADDING: RefCell<Option<safe_bash_rust::CancellationToken>> = const { RefCell::new(None) };
}
fn observe(size: usize) {
    if size >= 4096 {
        CANCEL_ON_PADDING.with(|token| {
            if let Some(token) = token.borrow().as_ref() {
                token.cancel();
            }
        });
        LARGE_ALLOCATIONS.with(|count| {
            if let Some(value) = count.get() {
                count.set(Some(value + 1));
            }
        });
    }
}
unsafe impl GlobalAlloc for AllocationSpy {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        observe(layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        observe(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        observe(size);
        unsafe { System.realloc(ptr, layout, size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}
#[global_allocator]
static ALLOCATOR: AllocationSpy = AllocationSpy;

#[test]
fn date_rejects_padding_before_allocating_it() {
    let fs = MemoryVfs::new();
    for directive in ["Y", "N", "F"] {
        for (memory, output, error) in [
            (0, 8192, "Memory budget exceeded"),
            (1024, 8192, "Memory budget exceeded"),
            (1024, 16, "maxOutputBytes"),
            (8192, 4096, "maxOutputBytes"), // Include the final newline.
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            let args = [
                "-u".into(),
                "-d".into(),
                "@0".into(),
                format!("+%4096{directive}"),
            ];
            LARGE_ALLOCATIONS.with(|count| count.set(Some(0)));
            let result = try_run_coreutil(
                "date",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            let allocations = LARGE_ALLOCATIONS.with(|count| count.replace(None).unwrap());
            assert_eq!(
                allocations, 0,
                "allocated padding for %{directive}, memory={memory}, output={output}"
            );
            assert_ne!(result.exit_code, 0, "%{directive}");
            assert!(result.stderr.contains(error), "{}", result.stderr);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn date_batch_admits_retained_rows_and_remaining_output() {
    let fs = MemoryVfs::new();
    for directive in ["Y", "N", "F"] {
        for (memory, output, error) in [
            (16384, 4097, "maxOutputBytes"),
            (7000, 16384, "Memory budget exceeded"),
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            let args = [
                "-u".into(),
                "-f".into(),
                "-".into(),
                format!("+%4096{directive}"),
            ];
            LARGE_ALLOCATIONS.with(|count| count.set(Some(0)));
            let result = try_run_coreutil(
                "date",
                &args,
                "@0\n@0\n@0\n",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            let allocations = LARGE_ALLOCATIONS.with(|count| count.replace(None).unwrap());
            assert_eq!(
                allocations, 1,
                "only the admitted first row may allocate padding"
            );
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains(error), "{}", result.stderr);
            assert_eq!(result.stdout.len(), 4097);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn date_preserves_formats_and_large_unpadded_widths() {
    let fs = MemoryVfs::new();
    for (format, expected) in [
        (
            "%Y-%m-%d %T.%N %z %%",
            "1970-01-01 00:00:00.000000000 +0000 %\n",
        ),
        (
            "%-999999999999999999999Y|%-4096N|%-999999999999999999999F",
            "1970|0|1970-01-01\n",
        ),
        (
            "%_12F|%012Y|%-N|%3N|%_3N|%^B|%#p",
            "  1970-01-01|000000001970|000000|000|0  |JANUARY|am\n",
        ),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 1024,
                max_output_bytes: 128,
                ..Default::default()
            },
            None,
        );
        let args = ["-u".into(), "-d".into(), "@0".into(), format!("+{format}")];
        let result = try_run_coreutil(
            "date",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn date_uses_the_shared_remaining_output_allowance() {
    let fs = MemoryVfs::new();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: 4100,
            ..Default::default()
        },
        None,
    );
    budget.record_stdout(8).unwrap();
    let args = ["-u".into(), "-d".into(), "@0".into(), "+%4096Y".into()];
    LARGE_ALLOCATIONS.with(|count| count.set(Some(0)));
    let result = try_run_coreutil(
        "date",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    let allocations = LARGE_ALLOCATIONS.with(|count| count.replace(None).unwrap());
    assert_eq!(allocations, 0);
    assert!(
        result.stderr.contains("maxOutputBytes"),
        "{}",
        result.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn date_allows_exact_output_boundary_and_releases_memory_after_format_errors() {
    let fs = MemoryVfs::new();
    for directive in ["Y", "N", "F", "Y%Q"] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 8192,
                max_output_bytes: 4097,
                ..Default::default()
            },
            None,
        );
        let args = [
            "-u".into(),
            "-d".into(),
            "@0".into(),
            format!("+%4096{directive}"),
        ];
        let result = try_run_coreutil(
            "date",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        if directive == "Y%Q" {
            assert_eq!(result.exit_code, 1);
            assert!(result.stdout.is_empty());
        } else {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout.len(), 4097);
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn date_checkpoints_padding_and_releases_cancelled_work() {
    let fs = MemoryVfs::new();
    for directive in ["Y", "N", "F"] {
        let budget = ExecutionBudget::default();
        let args = [
            "-u".into(),
            "-d".into(),
            "@0".into(),
            format!("+%4096{directive}"),
        ];
        CANCEL_ON_PADDING.with(|token| *token.borrow_mut() = Some(budget.cancel_token.clone()));
        let result = try_run_coreutil(
            "date",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        CANCEL_ON_PADDING.with(|token| *token.borrow_mut() = None);
        assert_eq!(result.exit_code, 1);
        assert!(result.stderr.contains("cancelled"), "{}", result.stderr);
        assert!(result.stdout.is_empty());
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn date_respects_other_live_memory_reservations() {
    let fs = MemoryVfs::new();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 8192,
            ..Default::default()
        },
        None,
    );
    budget.alloc_guard.try_reserve(4096).unwrap();
    let args = ["-u".into(), "-d".into(), "@0".into(), "+%4096Y".into()];
    LARGE_ALLOCATIONS.with(|count| count.set(Some(0)));
    let result = try_run_coreutil(
        "date",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    let allocations = LARGE_ALLOCATIONS.with(|count| count.replace(None).unwrap());
    assert_eq!(allocations, 0);
    assert!(
        result.stderr.contains("Memory budget exceeded"),
        "{}",
        result.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 4096);
    budget.alloc_guard.release(4096);
}
