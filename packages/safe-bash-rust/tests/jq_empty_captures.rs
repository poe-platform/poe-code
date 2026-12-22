use safe_bash_rust::Shell;

#[test]
fn empty_captures_retain_jq_utf8_byte_positions() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded jq 1.7.1 results: global empty matches visit every UTF-8 byte
    // position, including positions inside multibyte characters.
    for (input, count) in [("", 1), ("ab", 3), ("é", 3), ("🦊a", 6)] {
        for (flags, expected) in [("g", count), ("", 1), ("gn", 0)] {
            let script =
                format!("printf '%s' '\"{input}\"' | jq -c '[capture(\"\";\"{flags}\")]|length'");
            let result = shell.exec(&script).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, format!("{expected}\n").as_str(), ""),
                "{script}"
            );
        }
    }
}
