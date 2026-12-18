use super::*;
use std::cell::Cell;

thread_local! {
    static DISPATCHES: Cell<usize> = const { Cell::new(0) };
    static GUARDED: Cell<bool> = const { Cell::new(false) };
}

pub(super) fn dispatch() {
    if GUARDED.get() {
        let count = DISPATCHES.get() + 1;
        DISPATCHES.set(count);
        assert!(count <= 4, "alias expansion exceeded bounded dispatch guard");
    }
}

fn run(fs: &MemoryFs, args: &[&str], stdin: &[u8]) -> (CliResult, usize) {
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) { GUARDED.set(false); }
    }
    GUARDED.set(true);
    DISPATCHES.set(0);
    let _guard = Guard;
    let result = execute_git_cli_with_input(fs, "/repo", args, &MockHttpServer::new(), stdin);
    (result, DISPATCHES.get())
}

fn repository(config: &str) -> MemoryFs {
    let fs = MemoryFs::new();
    crate::init(&fs, Some("/repo"), None, false, None).unwrap();
    fs.write_str("/repo/.git/config", config);
    fs
}

#[test]
fn alias_cycles_stop_at_first_repeated_alias() {
    for (config, steps) in [("[alias]\n a = b\n b = a\n", 3), ("[alias]\n a = a\n", 2)] {
        let fs = repository(config);
        for _ in 0..2 {
            let (result, count) = run(&fs, &["a"], b"unchanged");
            assert_ne!(result.exit_code, 0);
            assert_eq!(result.stderr, "fatal: alias loop detected: a\n");
            assert_eq!(count, steps);
        }
        fs.write_str("/repo/.git/config", "[alias]\n a = b\n b = version\n");
        let (result, count) = run(&fs, &["a"], b"unchanged");
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("git version {}\n", version()));
        assert_eq!(count, 3);
    }
}

#[test]
fn alias_chains_preserve_arguments_and_binary_stdin() {
    let fs = repository("[alias]\n a = b -w\n b = hash-object\n");
    let input = b"hello\0\xff\n";
    for _ in 0..2 {
        let (result, count) = run(&fs, &["a", "--stdin"], input);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(count, 3);
        let oid = result.stdout.trim();
        let (blob, _) = run(&fs, &["cat-file", "blob", oid], &[]);
        assert_eq!(blob.exit_code, 0, "{}", blob.stderr);
        assert_eq!(blob.stdout_bytes.as_deref(), Some(input.as_slice()));
    }
}
