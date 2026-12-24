use safe_bash_rust::commands::structured::try_run_structured_command;
use safe_bash_rust::{ExecutionBudget, MemoryVfs};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct AllocationSpy;
thread_local! {
    static ALLOCATIONS: Cell<Option<(usize, usize)>> = const { Cell::new(None) };
}
fn observe(size: usize) {
    ALLOCATIONS.with(|count| {
        if let Some((calls, bytes)) = count.get() {
            count.set(Some((calls + 1, bytes + size)));
        }
    });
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
fn htmlq_sibling_storage_grows_linearly() {
    // Count real allocation work, including copies that are freed immediately.
    // Four times the input must not approach sixteen times the work.
    for selector in ["p", "p + p", "p ~ p", "p:nth-of-type(odd)"] {
        let mut measurements = Vec::new();
        for count in [64, 256] {
            let input = format!("<div>{}</div>", "<p class='item'>x</p>".repeat(count));
            let fs = MemoryVfs::new().fuse();
            let budget = ExecutionBudget::default();
            let args = [selector.into(), "-t".into()];
            let env = Default::default();
            ALLOCATIONS.with(|value| value.set(Some((0, 0))));
            let result =
                try_run_structured_command("htmlq", &args, &input, "/", &env, &fs, &budget)
                    .unwrap();
            measurements.push(ALLOCATIONS.with(|value| value.replace(None).unwrap()));
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let matches = match selector {
                "p" => count,
                "p:nth-of-type(odd)" => count / 2,
                _ => count - 1,
            };
            assert_eq!(result.stdout, "x\n".repeat(matches));
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
        let [(small_calls, small_bytes), (large_calls, large_bytes)] = measurements[..] else {
            unreachable!()
        };
        assert!(
            large_calls <= 5 * small_calls,
            "{selector}: allocation calls {measurements:?}"
        );
        assert!(
            large_bytes <= 5 * small_bytes,
            "{selector}: allocated bytes {measurements:?}"
        );
    }
}

#[test]
fn htmlq_preserves_sibling_chains_ancestors_and_type_positions() {
    let input = "<main><div><i>A</i> text <p id='b'>B<b>b</b></p><!-- gap --><p id='c'>C<b>c</b></p><i>D</i><p id='e'>E<b>e</b></p></div><aside><p>F</p></aside></main>";
    let cases = [
        ("i + p", "Bb\nEe\n"),
        ("i + p + p", "Cc\n"),
        ("i ~ p + p", "Cc\n"),
        ("p + i ~ p", "Ee\n"),
        ("main > div > i + p > b", "b\ne\n"),
        ("main div i ~ p b", "b\nc\ne\n"),
        ("p:first-of-type", "Bb\nF\n"),
        ("p:last-of-type", "Ee\nF\n"),
        ("p:only-of-type", "F\n"),
        ("p:nth-of-type(2)", "Cc\n"),
        ("p:nth-last-of-type(2)", "Cc\n"),
        ("p:nth-child(3)", "Cc\n"),
        ("p:nth-last-child(1)", "Ee\nF\n"),
        ("p:nth-of-type(2) + i + p:last-of-type", "Ee\n"),
        ("p:not(:first-of-type)", "Cc\nEe\n"),
        ("aside p:first-child:last-child", "F\n"),
        ("i + p, p:nth-of-type(2)", "Bb\nCc\nEe\n"),
    ];
    for (selector, expected) in cases {
        let result = try_run_structured_command(
            "htmlq",
            &[selector.into(), "-t".into()],
            input,
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{selector}"
        );
        assert_eq!(result.stdout, expected, "{selector}");
    }
}
