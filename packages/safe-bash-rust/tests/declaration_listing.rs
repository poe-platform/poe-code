use safe_bash_rust::Shell;

#[test]
fn associative_metadata_roundtrip_preserves_ansi_quoted_apostrophes() {
    for value in [r"\377\047", r"\n\047"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("declare -A arr; arr[k]=$'{value}'; dump=\"${{arr[@]@A}}\"; unset arr; eval \"$dump\"; printf '%q' \"${{arr[k]}}\"")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("$'{}\\''", if value.starts_with(r"\377") { r"\377" } else { r"\n" }));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn associative_key_quoting_is_shared_by_declarations_set_and_metadata() {
    for (key, quoted) in [("safe", "safe"), ("@", "\"@\""), ("a:~", "\"a:~\""), ("a b", "\"a b\"")] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(&format!("declare -A arr; key='{key}'; arr[$key]=value")).unwrap();
        let declaration = format!("arr=([{quoted}]=\"value\" )");
        for (source, expected) in [
            ("declare -p arr", format!("declare -A {declaration}\n")),
            ("dump=\"${arr[@]@A}\"; printf '%s\\n' \"$dump\"", format!("declare -A {declaration}\n")),
            ("dump=\"${arr[@]@K}\"; printf '%s\\n' \"$dump\"", format!("{quoted} \"value\" \n")),
        ] {
            let result = shell.exec(source).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, expected, "{key}: {source}");
            assert!(!result.used_typescript_bridge);
        }
        let result = shell.exec("set").unwrap();
        assert_eq!(result.stdout.lines().find(|line| line.starts_with("arr=")), Some(declaration.as_str()));
    }
}

#[test]
fn declaration_listings_preserve_all_attributes() {
    for (source, expected) in [
        ("declare -ir z_number=7; readonly -p", "declare -ir z_number=\"7\""),
        ("declare -ru z_case=mix; readonly -p", "declare -ru z_case=\"MIX\""),
        ("declare -nr z_ref=z_target; readonly -p", "declare -nr z_ref=\"z_target\""),
        ("declare -ix z_number=7; export -p", "declare -ix z_number=\"7\""),
        ("declare -ax z_array=([2]=\"two words\"); export -p", "declare -ax z_array=([2]=\"two words\")"),
        ("declare -air z_array=(2 3); readonly -ap", "declare -air z_array=([0]=\"2\" [1]=\"3\")"),
        ("declare -rx z_both=value; readonly -p", "declare -rx z_both=\"value\""),
        ("declare -rx z_both=value; export -p", "declare -rx z_both=\"value\""),
        ("declare -ar z_unset; readonly -p", "declare -ar z_unset"),
        ("declare -ar z_empty=(); readonly -p", "declare -ar z_empty=()"),
        ("readonly z_scalar=one; declare -ar z_array=(2 3); readonly -ap", "declare -ar z_array=([0]=\"2\" [1]=\"3\")"),
        ("export -p z_named=value; declare -p z_named", "declare -x z_named=\"value\""),
        ("readonly -p z_named=value; declare -p z_named", "declare -r z_named=\"value\""),
        ("declare -ilrx z_number=7; readonly -p", "declare -irxl z_number=\"7\""),
        ("declare -irux z_number=7; export -p", "declare -irxu z_number=\"7\""),
        ("sh -c 'declare -ir z_number=7; readonly -p'", "readonly z_number=\"7\""),
        ("sh -c 'declare -ax z_array=(2 3); export -p'", "export -a z_array=([0]=\"2\" [1]=\"3\")"),
        ("declare z_plain=plain; declare -rx z_marked=marked; declare -rp", "declare -rx z_marked=\"marked\""),
        ("declare z_plain=plain; declare -ix z_number=7; declare -ip", "declare -ix z_number=\"7\""),
        ("declare z_plain=plain; declare -u z_case=mix; declare -up", "declare -u z_case=\"MIX\""),
        ("declare -r z_read=r; declare -x z_export=x; declare -rx z_both=rx; declare -rxp", "declare -rx z_both=\"rx\"\ndeclare -x z_export=\"x\"\ndeclare -r z_read=\"r\""),
        ("declare -a z_array=(two); declare -ar z_read=(one); readonly z_scalar=s; declare -arp", "declare -ar z_read=([0]=\"one\")"),
        ("declare -l z_lower=L; declare -u z_upper=u; declare -ulp", "declare -l z_lower=\"l\"\ndeclare -u z_upper=\"U\""),
        ("declare -l z_lower=L; declare -u z_upper=u; declare -lup", "declare -l z_lower=\"l\"\ndeclare -u z_upper=\"U\""),
        ("declare z_plain=plain; declare -r z_read=r; declare -r +r -p", "declare -r z_read=\"r\""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{source}");
        let actual: Vec<_> = result.stdout.lines().filter(|line| line.contains(" z_")).collect();
        assert_eq!(actual.join("\n"), expected, "{source}");
        assert!(!result.used_typescript_bridge);
    }
}
