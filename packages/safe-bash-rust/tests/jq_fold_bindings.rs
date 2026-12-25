use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::Arc;

struct AllocationSpy;
thread_local! {
    static ALLOCATIONS: Cell<Option<usize>> = const { Cell::new(None) };
}
fn observe(size: usize) {
    ALLOCATIONS.with(|count| {
        if let Some(bytes) = count.get() {
            count.set(Some(bytes + size));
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

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn folds_do_not_copy_unused_payloads_for_each_item() {
    let mut shell = shell();
    for payload_size in [65536, 1048576] {
        for rows in [100, 1000] {
            let input = serde_json::json!({
                "unused": "x".repeat(payload_size),
                "rows": (0..rows).map(|i| serde_json::json!({"value": i % 17})).collect::<Vec<_>>()
            })
            .to_string();
            let expected = format!("{}\n", (0..rows).map(|i| i % 17).sum::<usize>());
            for fold in [
                "reduce .rows[] as $x (0; . + $x.value)",
                "last(foreach .rows[] as $x (0; . + $x.value; .))",
            ] {
                let mut bytes = Vec::new();
                for prefix in ["", ".unused as $unused | "] {
                    let command = format!("jq -c '{prefix}{fold}'");
                    let options = ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    };
                    ALLOCATIONS.with(|value| value.set(Some(0)));
                    let result = shell.exec_with_options(&command, options).unwrap();
                    bytes.push(ALLOCATIONS.with(|value| value.replace(None).unwrap()));
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stdout.as_str(),
                            result.stderr.as_str()
                        ),
                        (0, expected.as_str(), ""),
                        "{command}"
                    );
                    assert!(!result.used_typescript_bridge);
                }
                // Binding the payload may copy it a few times, independently of
                // the item count. Count freed copies too; elapsed time is irrelevant.
                assert!(
                    bytes[1] <= bytes[0] + 16 * payload_size,
                    "{fold}, {rows} rows, {payload_size} bytes: unbound/bound allocations {bytes:?}"
                );
            }
        }
    }
}

#[test]
fn fold_bindings_preserve_lexical_scope_and_generators() {
    for (filter, expected) in [
        (
            "99 as $x | [(reduce (1,2) as $x (0; . + $x)), $x]",
            "[3,99]\n",
        ),
        (
            "10 as $outer | reduce (1,2) as $x (0; . + $x + $outer)",
            "23\n",
        ),
        (
            "99 as $x | [foreach (1,2) as $x (0; . + $x; [.,$x]), $x]",
            "[[1,1],[3,2],99]\n",
        ),
        ("10 as $x | reduce ($x,$x+1) as $x ($x; . + $x)", "31\n"),
        (
            "99 as $x | reduce (1,2) as $x (0; . + (reduce (3,4) as $x (0; . + $x)) + $x)",
            "17\n",
        ),
        ("reduce (1,2) as $x (0; . + $x | 100 as $x | .)", "3\n"),
        (
            "10 as $x | def outer: $x; [foreach (1,2) as $x (0; . + outer; [.,$x,outer])]",
            "[[10,1,10],[20,2,10]]\n",
        ),
        ("[reduce (1,2) as $x ((0,10); . + $x)]", "[3,13]\n"),
        (
            "[foreach (1,2) as $x (0; (.+$x,.+$x+10); [.,$x])]",
            "[[1,1],[11,1],[13,2],[23,2]]\n",
        ),
        (
            "[limit(1; foreach (1,error(\"unused\")) as $x (0; . + $x; .))]",
            "[1]\n",
        ),
        (
            "99 as $x | [(reduce empty as $x (7; error(\"unused\"))), $x]",
            "[7,99]\n",
        ),
        (
            "99 as $x | [(try reduce (1,2) as $x (0; error(\"stop\")) catch $x), $x]",
            "[99,99]\n",
        ),
    ] {
        let result = shell().exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn folds_keep_cancellation_and_shared_loop_limits() {
    for fold in ["reduce", "foreach"] {
        let mut shell = shell();
        let command =
            format!("jq -nc '10 as $outer | {fold} (1,2) as $x (0; until(. == $x; . + 1))'");
        let token = CancellationToken::new();
        token.cancel();
        assert_eq!(
            shell
                .exec_cancellable(&command, ExecOptions::default(), token)
                .unwrap_err(),
            "Execution aborted: cancelled"
        );
        shell.set_limits(ShellLimits {
            max_loop_iterations: 1,
            ..Default::default()
        });
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 5);
        assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
        assert_eq!(result.stdout, if fold == "reduce" { "" } else { "1\n" });
        assert!(!result.used_typescript_bridge);
    }
}
