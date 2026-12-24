// On demand: cargo run --release --example sqlite_recursive_perf
use safe_bash_rust::Shell;
use std::time::Instant;
fn main() {
    let script = "sqlite3 :memory: \"WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000) SELECT sum(x) FROM n;\"";
    let mut times = Vec::new();
    // Three warmups, then nine output-validated samples.
    for i in 0..12 {
        let (mut shell, _) = Shell::with_memory_fs();
        let start = Instant::now();
        let result = shell.exec(script).unwrap();
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(result.stdout, "50005000\n");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        if i >= 3 {
            times.push(ms);
        }
    }
    times.sort_by(f64::total_cmp);
    println!("median_ms={} samples={times:?}", times[times.len() / 2]);
}
