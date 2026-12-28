// Expected bytes recorded from native Git 2.56.1. Tests do not invoke host Git.
use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}

fn check(name: &str, expected: [&str; 5]) {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    let path = format!("/repo/{name}");
    fs.write_str(&path, "old\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    fs.write_str(&path, "new\n");
    let queries: [&[&str]; 5] = [
        &["diff"],
        &["-c", "core.quotePath=false", "diff"],
        &["diff", "--name-only"],
        &["diff", "--name-status"],
        &["diff", "--numstat"],
    ];
    for (args, expected) in queries.into_iter().zip(expected) {
        ok(&fs, &["config", "core.quotePath", "true"]);
        assert_eq!(ok(&fs, args).as_bytes(), expected.as_bytes(), "{name:?} {args:?}");
    }
}

#[test]
fn diff_plain_filename() {
    check("plain.txt", [
        "diff --git a/plain.txt b/plain.txt\nindex 3367afd..3e75765 100644\n--- a/plain.txt\n+++ b/plain.txt\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git a/plain.txt b/plain.txt\nindex 3367afd..3e75765 100644\n--- a/plain.txt\n+++ b/plain.txt\n@@ -1 +1 @@\n-old\n+new\n",
        "plain.txt\n",
        "M\tplain.txt\n",
        "1\t1\tplain.txt\n",
    ]);
}

#[test]
fn diff_space_filename() {
    check("space name.txt", [
        "diff --git a/space name.txt b/space name.txt\nindex 3367afd..3e75765 100644\n--- a/space name.txt\t\n+++ b/space name.txt\t\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git a/space name.txt b/space name.txt\nindex 3367afd..3e75765 100644\n--- a/space name.txt\t\n+++ b/space name.txt\t\n@@ -1 +1 @@\n-old\n+new\n",
        "space name.txt\n",
        "M\tspace name.txt\n",
        "1\t1\tspace name.txt\n",
    ]);
}

#[test]
fn diff_tab_filename() {
    check("tab\tname.txt", [
        "diff --git \"a/tab\\tname.txt\" \"b/tab\\tname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/tab\\tname.txt\"\n+++ \"b/tab\\tname.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git \"a/tab\\tname.txt\" \"b/tab\\tname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/tab\\tname.txt\"\n+++ \"b/tab\\tname.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "\"tab\\tname.txt\"\n",
        "M\t\"tab\\tname.txt\"\n",
        "1\t1\t\"tab\\tname.txt\"\n",
    ]);
}

#[test]
fn diff_newline_filename() {
    check("line\nname.txt", [
        "diff --git \"a/line\\nname.txt\" \"b/line\\nname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/line\\nname.txt\"\n+++ \"b/line\\nname.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git \"a/line\\nname.txt\" \"b/line\\nname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/line\\nname.txt\"\n+++ \"b/line\\nname.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "\"line\\nname.txt\"\n",
        "M\t\"line\\nname.txt\"\n",
        "1\t1\t\"line\\nname.txt\"\n",
    ]);
}

#[test]
fn diff_quote_filename() {
    check("quote\"name.txt", [
        "diff --git \"a/quote\\\"name.txt\" \"b/quote\\\"name.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/quote\\\"name.txt\"\n+++ \"b/quote\\\"name.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git \"a/quote\\\"name.txt\" \"b/quote\\\"name.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/quote\\\"name.txt\"\n+++ \"b/quote\\\"name.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "\"quote\\\"name.txt\"\n",
        "M\t\"quote\\\"name.txt\"\n",
        "1\t1\t\"quote\\\"name.txt\"\n",
    ]);
}

#[test]
fn diff_backslash_filename() {
    check("back\\slash.txt", [
        "diff --git \"a/back\\\\slash.txt\" \"b/back\\\\slash.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/back\\\\slash.txt\"\n+++ \"b/back\\\\slash.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git \"a/back\\\\slash.txt\" \"b/back\\\\slash.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/back\\\\slash.txt\"\n+++ \"b/back\\\\slash.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "\"back\\\\slash.txt\"\n",
        "M\t\"back\\\\slash.txt\"\n",
        "1\t1\t\"back\\\\slash.txt\"\n",
    ]);
}

#[test]
fn diff_utf8_filename() {
    check("café.txt", [
        "diff --git \"a/caf\\303\\251.txt\" \"b/caf\\303\\251.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/caf\\303\\251.txt\"\n+++ \"b/caf\\303\\251.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git a/café.txt b/café.txt\nindex 3367afd..3e75765 100644\n--- a/café.txt\n+++ b/café.txt\n@@ -1 +1 @@\n-old\n+new\n",
        "\"caf\\303\\251.txt\"\n",
        "M\t\"caf\\303\\251.txt\"\n",
        "1\t1\t\"caf\\303\\251.txt\"\n",
    ]);
}

#[test]
fn diff_bom_filename() {
    check("\u{feff}lead.txt", [
        "diff --git \"a/\\357\\273\\277lead.txt\" \"b/\\357\\273\\277lead.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/\\357\\273\\277lead.txt\"\n+++ \"b/\\357\\273\\277lead.txt\"\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git a/\u{feff}lead.txt b/\u{feff}lead.txt\nindex 3367afd..3e75765 100644\n--- a/\u{feff}lead.txt\n+++ b/\u{feff}lead.txt\n@@ -1 +1 @@\n-old\n+new\n",
        "\"\\357\\273\\277lead.txt\"\n",
        "M\t\"\\357\\273\\277lead.txt\"\n",
        "1\t1\t\"\\357\\273\\277lead.txt\"\n",
    ]);
}

#[test]
fn diff_controls_filename() {
    check("café \x07\x08\x0b\x0c\r\x1b\x7f.txt", [
        "diff --git \"a/caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\" \"b/caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\t\n+++ \"b/caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\t\n@@ -1 +1 @@\n-old\n+new\n",
        "diff --git \"a/café \\a\\b\\v\\f\\r\\033\\177.txt\" \"b/café \\a\\b\\v\\f\\r\\033\\177.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/café \\a\\b\\v\\f\\r\\033\\177.txt\"\t\n+++ \"b/café \\a\\b\\v\\f\\r\\033\\177.txt\"\t\n@@ -1 +1 @@\n-old\n+new\n",
        "\"caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\n",
        "M\t\"caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\n",
        "1\t1\t\"caf\\303\\251 \\a\\b\\v\\f\\r\\033\\177.txt\"\n",
    ]);
}

#[test]
fn diff_stat_binary_and_unquoted_utf8_paths() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    let path = "/repo/café\t/file.txt";
    fs.write_str(path, "old\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    fs.write_str(path, "new\n");
    assert_eq!(ok(&fs, &["diff", "--stat"]), " \"caf\\303\\251\\t/file.txt\" | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n");
    ok(&fs, &["config", "core.quotePath", "false"]);
    for (args, expected) in [
        (vec!["diff", "--stat"], " \"café\\t/file.txt\" | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n"),
        (vec!["diff", "--name-only"], "\"café\\t/file.txt\"\n"),
        (vec!["diff", "--name-status"], "M\t\"café\\t/file.txt\"\n"),
        (vec!["diff", "--numstat"], "1\t1\t\"café\\t/file.txt\"\n"),
    ] {
        assert_eq!(ok(&fs, &args), expected, "{args:?}");
    }
    ok(&fs, &["config", "core.quotePath", "true"]);
    fs.write_str(path, "new\0");
    assert_eq!(ok(&fs, &["diff"]), "diff --git \"a/caf\\303\\251\\t/file.txt\" \"b/caf\\303\\251\\t/file.txt\"\nindex 3367afd..c984a04 100644\nBinary files \"a/caf\\303\\251\\t/file.txt\" and \"b/caf\\303\\251\\t/file.txt\" differ\n");
    assert_eq!(ok(&fs, &["diff", "--numstat"]), "-\t-\t\"caf\\303\\251\\t/file.txt\"\n");
}
