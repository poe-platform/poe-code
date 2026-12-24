use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn htmlq_pretty_preserves_mixed_inline_and_block_transitions() {
    // Recorded htmlq 0.5.0 (bfcb1d1d11a80fdd92c0dace1e7e559fbdb225cb) output.
    // Reference tools are never invoked by this test.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, selector, expected) in [
        (
            "<div>A<span>B</span><p>C</p>D</div>",
            "div",
            "\n<div>A<span>B</span>\n  <p>C\n  </p>\n  D\n</div>\n",
        ),
        (
            "<div><span>X</span></div>",
            "div",
            "\n<div><span>X</span>\n</div>\n",
        ),
        ("<pre> \n </pre>", "pre", "\n<pre>\n</pre>\n"),
        (
            "<html><head></head><body><p>a<br>b</p></body></html>",
            "html",
            "\n<html>\n  <head>\n  </head>\n  <body>\n    <p>\n      a\n      <br>\n      \n      b\n    </p>\n  </body>\n</html>\n",
        ),
        (
            "<html><head></head><body><p>a<img src=\"x\">b</p></body></html>",
            "html",
            "\n<html>\n  <head>\n  </head>\n  <body>\n    <p>\n      a<img src=\"x\">b\n    </p>\n  </body>\n</html>\n",
        ),
    ] {
        let result = shell
            .exec(&format!("printf %s '{input}' | htmlq {selector} -p"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{input}");
    }
}

#[test]
fn htmlq_pretty_keeps_text_spaces_and_resets_between_selected_nodes() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf %s \"<div> A <span> B </span> C </div><span>D</span>\" | htmlq -p div span")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        "\n<div> A <span> B </span> C \n</div>\n<span> B </span>\n<span>D</span>\n"
    );
}

#[test]
fn htmlq_pretty_writes_to_virtual_output_and_leaves_compact_output_unchanged() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf %s '<div>A<span>B</span><p>C</p>D</div>' > /input.html; htmlq div -p -f /input.html -o /pretty.html; cat /pretty.html; htmlq div -f /input.html")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        "\n<div>A<span>B</span>\n  <p>C\n  </p>\n  D\n</div>\n<div>A<span>B</span><p>C</p>D</div>\n"
    );
}
