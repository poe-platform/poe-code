use safe_bash_rust::Shell;

#[test]
fn structured_commands_encode_utf8_with_standard_padding() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, newline) in [("jq -r @base64", "\n"), ("yq -p=json -o=base64 .", "")] {
        for (input, expected) in [
            (r#""""#, ""),
            (r#""f""#, "Zg=="),
            (r#""fo""#, "Zm8="),
            (r#""foo""#, "Zm9v"),
            (r#""é""#, "w6k="),
            (r#""\u0000ÿ""#, "AMO/"),
        ] {
            let result = shell
                .exec(&format!("printf %s '{input}' | {command}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(
                result.stdout,
                format!("{expected}{newline}"),
                "{command}: {input}"
            );
        }
    }
}
