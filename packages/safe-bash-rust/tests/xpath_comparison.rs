use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn xpath_comparisons_preserve_node_sets_and_boolean_operands() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc",
        b"<r><a>1</a><a>3</a><b>2</b><b>3</b><v k='attr'/><n>+2</n></r>",
        &Default::default(),
    ))
    .unwrap();
    // Recorded from the published JS 1.0.1109 command, including empty sets.
    for (query, expected) in [
        ("boolean(//a = //b)", "true"),
        ("//a = //b", "true"),
        ("//a != //b", "true"),
        ("boolean(//v = \"attr\")", "false"),
        ("\"01\" = \"1\"", "false"),
        ("true() = //a", "true"),
        ("false() = //missing", "true"),
        ("\"q\" >= \"attr\"", "false"),
        ("true() < //b", "false"),
        ("//b > true()", "false"),
        ("true() >= //b", "true"),
        ("//b <= true()", "true"),
        ("false() < //b", "true"),
        ("//b > false()", "true"),
        ("true() > //missing", "true"),
        ("//missing < true()", "true"),
        ("false() <= //missing", "true"),
        ("//missing >= false()", "true"),
        ("1 < //b", "true"),
        ("//b > 1", "true"),
        ("//missing < 1", "false"),
        ("//b + 1", "3"),
        ("//b - 1", "1"),
        ("//b and false()", "false"),
        ("//missing or true()", "true"),
        ("sum(//missing)", "0"),
        ("sum(//n)", "NaN"),
        ("number(\"+1\")", "NaN"),
        ("number(\"Infinity\")", "NaN"),
        ("number(\"\u{a0}1\u{a0}\")", "NaN"),
        ("normalize-space(\"\u{a0}1\u{a0}\")", "\u{a0}1\u{a0}"),
    ] {
        let result = shell
            .exec(&format!("xmllint --xpath '{query}' /doc"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, format!("{expected}\n"), String::new()),
            "{query}"
        );
    }
}
