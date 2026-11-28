use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_results_from_one_document_do_not_gain_document_separators() {
    for (input, options, expected) in [
        ("[true, false]\n", "'any, all'", "true\nfalse\n"),
        ("a: 1\nb: 2\n", "'.a, .b'", "1\n2\n"),
        ("a: 1\n---\na: 2\n", "'.a, .a'", "1\n1\n---\n2\n2\n"),
        ("a: 1\n---\na: 2\n", "-N '.a, .a'", "1\n1\n2\n2\n"),
        ("a: 1\n---\na: 2\n", "-ojson '.a, .a'", "1\n1\n2\n2\n"),
        (
            "a: 1\n---\na: 2\n",
            "'select(.a == 2) | (.a, .a)'",
            "2\n2\n",
        ),
        ("a: 1\n---\na: 2\n", "'[.a]'", "- 1\n- 2\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/input.yaml", input.as_bytes()).unwrap();
        let result = shell.exec(&format!("yq {options} /input.yaml")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn yq_keeps_source_boundaries_across_files_and_inplace_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/a.yaml", b"a: 1\n").unwrap();
    fs.write_file("/b.yaml", b"a: 2\n").unwrap();
    let result = shell.exec("yq '.a, .a' /a.yaml /b.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1\n1\n---\n2\n2\n");
    fs.write_file("/a.yaml", b"a: 1\n---\na: 2\n").unwrap();
    let result = shell.exec("yq -i '.a, .a' /a.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(fs.read_file("/a.yaml").unwrap(), b"1\n1\n---\n2\n2\n");
}
