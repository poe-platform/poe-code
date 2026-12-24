use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn htmlq_rewrites_urls_like_pinned_upstream() {
    // htmlq 0.5.0, bfcb1d1d11a80fdd92c0dace1e7e559fbdb225cb, src/link.rs.
    // Recorded upstream URL-family output; no reference executable is needed.
    let input = r##"<a href="/root"></a><a href="child"></a><a href="?q"></a><a href="#f"></a><a href="//other.test/x"></a><a href="////host/x"></a>"##;
    let expected = "https://e.test/root\nhttps://e.test/dir/child\nhttps://e.test/dir/page?q\nhttps://e.test/dir/page#f\nhttps://other.test/x\nhost/x\n";
    for (input, options, expected) in [
        (input, "a -a href -b https://e.test/dir/page", expected),
        (
            r#"<a href="/////host/x"></a><area href="////host/x?q#f"><link href="////">"#,
            "'a, area, link' -a href -b https://e.test/dir/page",
            "host/x\nhost/x?q#f\n\n",
        ),
        (
            r#"<base href="https://e.test/dir/page"><a href="////host/x"></a>"#,
            "a -a href -B",
            "host/x\n",
        ),
        (r#"<a href="////host/x"></a>"#, "a -a href", "////host/x\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("printf %s '{input}' | htmlq {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{options}");
    }
}
