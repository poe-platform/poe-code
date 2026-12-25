#![cfg(not(target_arch = "wasm32"))]
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_python_threads_share_state_and_join() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(
            r#"python -c 'import threading
values = []
def compute():
 values.append(sum(range(100)))
 print("done")
t = threading.Thread(target=compute)
t.start()
t.join()
assert not t.is_alive()
assert values == [4950]
gate = threading.Event()
def spin():
 while not gate.is_set(): pass
t = threading.Thread(target=spin)
t.start()
t.join(0.002)
assert t.is_alive()
gate.set()
t.join()
print(sum(range(100)))'"#,
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "done\n4950\n", "")
    );
    assert!(!result.used_typescript_bridge);
}
