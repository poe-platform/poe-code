use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir r; printf a > r/a.txt; printf b > 'r/a&b'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

fn tree(shell: &mut Shell, args: &str) -> String {
    let result = shell
        .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    assert!(!result.used_typescript_bridge);
    result.stdout
}

fn links(html: &str) -> Vec<&str> {
    html.split("href=\"")
        .skip(1)
        .map(|s| s.split('"').next().unwrap())
        .collect()
}

// Ordered URLs and labels from the tree 2.2.1 HTML audit. CSS, whitespace,
// generator credits, and full document bytes are deliberately not compared.
#[test]
fn html_matches_recorded_link_inventory() {
    let html = tree(&mut shell(), "-H /base r");
    assert!(html.starts_with("<!DOCTYPE html>\n"));
    assert!(html.ends_with("</html>\n"));
    assert!(html.contains("<title>Directory Tree</title>"));
    assert!(html.contains("<h1>Directory Tree</h1>"));
    assert_eq!(links(&html), ["/baser/", "/baser/a%26b", "/baser/a.txt"]);
    assert!(html.contains(">a&amp;b</a>"));
    assert!(html.contains("1 directory, 2 files"));
}

#[test]
fn nolinks_keeps_escaped_inventory() {
    let html = tree(&mut shell(), "-H /base --nolinks r");
    assert!(links(&html).is_empty());
    assert!(html.contains("a&amp;b"));
    assert!(html.contains("a.txt"));
    assert!(html.contains("1 directory, 2 files"));
}

#[test]
fn title_and_link_attributes_are_escaped() {
    let html = tree(&mut shell(), "-H '/base?x=\"&y=' -T 'Title & <x>' r");
    assert!(html.contains("<title>Title &amp; &lt;x&gt;</title>"));
    assert!(html.contains("<h1>Title &amp; &lt;x&gt;</h1>"));
    assert_eq!(links(&html)[0], "/base?x=&quot;&amp;y=r/");
    assert!(!html.contains("<x>"));
}

#[test]
fn nested_links_keep_paths_when_labels_are_short_and_filters_apply() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("mkdir -p r/sub/deep; touch 'r/sub/a #%.txt' r/sub/deep/file r/.hidden")
            .unwrap()
            .exit_code,
        0
    );
    let html = tree(&mut shell, "-H /base/ -P '*.txt' -L 2 --noreport r");
    assert_eq!(
        links(&html),
        [
            "/base/r/",
            "/base/r/a.txt",
            "/base/r/sub/",
            "/base/r/sub/a%20%23%25.txt",
            "/base/r/sub/deep/"
        ]
    );
    assert!(html.contains(">a #%.txt</a>"));
    assert!(!html.contains("directories,"));
    let full = tree(&mut shell, "-ifH/base/ -L1 --noreport r");
    assert!(full.contains(">r/a.txt</a>"));
    assert!(!full.contains("|--"));
}

#[test]
fn format_precedence_and_non_html_controls() {
    let mut shell = shell();
    let text = tree(&mut shell, "r");
    assert_eq!(tree(&mut shell, "--nolinks -T ignored r"), text);
    assert_eq!(
        tree(&mut shell, "-H /base -Ji r"),
        tree(&mut shell, "-Ji r")
    );
    assert_eq!(
        tree(&mut shell, "-H /base -Xi r"),
        tree(&mut shell, "-Xi r")
    );
    assert_eq!(
        links(&tree(&mut shell, "-JXH/base r")),
        ["/baser/", "/baser/a%26b", "/baser/a.txt"]
    );
}

#[test]
fn missing_html_option_arguments_fail() {
    for flag in ["-H", "-T"] {
        let result = shell().exec(&format!("tree {flag}")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stdout.is_empty());
        assert_eq!(
            result.stderr,
            format!("tree: option requires an argument -- '{}'\n", &flag[1..])
        );
    }
}

#[test]
fn empty_multiple_and_missing_roots_preserve_document_structure() {
    let mut shell = shell();
    assert_eq!(shell.exec("mkdir empty").unwrap().exit_code, 0);
    let html = tree(&mut shell, "-H /base/ --noreport empty r/a.txt");
    assert_eq!(links(&html), ["/base/empty/", "/base/r/a.txt"]);
    assert_eq!(html.matches("<!DOCTYPE html>").count(), 1);
    let result = shell.exec("tree -H /base 'missing<&' empty").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.contains("missing&lt;&amp;"));
    assert!(result.stdout.ends_with("</body>\n</html>\n"));
    assert_eq!(links(&result.stdout), ["/baseempty/"]);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn current_directory_links_and_symlink_targets_are_safe() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("ln -s '<script>&' r/link; cd r")
            .unwrap()
            .exit_code,
        0
    );
    let html = tree(&mut shell, "-H /base/");
    assert_eq!(
        links(&html),
        ["/base/", "/base/a%26b", "/base/a.txt", "/base/link"]
    );
    assert!(html.contains("&lt;script&gt;&amp;"));
    assert!(!html.contains("<script>"));
}

#[test]
fn html_encodes_utf8_paths_and_escapes_info_comments() {
    let mut shell = shell();
    let setup = shell
        .exec("touch 'r/é<\"'; printf 'r/a.txt\\n\\t<script>& comment\\n' > info")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let html = tree(&mut shell, "-AH /base/ --infofile info r");
    assert_eq!(
        links(&html),
        [
            "/base/r/",
            "/base/r/a%26b",
            "/base/r/a.txt",
            "/base/r/%C3%A9%3C%22"
        ]
    );
    assert!(html.contains("é&lt;&quot;"));
    assert!(html.contains("&lt;script&gt;&amp;"));
    assert!(!html.contains("<script>"));
    assert!(!html.contains('\u{1b}'));
}

#[test]
fn html_obeys_filesystem_and_output_budgets() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        let error = shell.exec("tree -H /base r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
