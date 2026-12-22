use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grouped_xpath_filters_continue_paths_and_union_in_document_order() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let xml = "<r><x id=\"a\"><n id=\"first\">10</n><n>20</n></x><x id=\"b\"><n>30</n></x></r>";
    for (query, expected) in [
        ("string((//n)[1]/@id)", "first\n"),
        ("count((//x)[last()]//n)", "1\n"),
        ("string((//x)[1]/n[2])", "20\n"),
        ("count((//n)[1] | //x)", "3\n"),
        ("count(//x | (//n)[1])", "3\n"),
        ("count((//n)[1] | (//n)[1])", "1\n"),
        ("name((//n)[last()]/..)", "x\n"),
        ("(//n)[3] | (//n)[1]", "<n id=\"first\">10</n>\n<n>30</n>\n"),
    ] {
        let result = shell
            .exec(&format!("printf %s '{xml}' | xmllint --xpath '{query}' -"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{query}"
        );
    }
}
