use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn read_array_applies_attributes_in_field_order() {
    for (source, expected) in [
        ("declare -au values=(old old); read -ra values <<< 'café straße'; printf '%s:%s' \"${values[0]}\" \"${values[1]}\"", "CAFÉ:STRAßE"),
        ("declare -al values; read -ra values <<< 'İΣÉ ABC'; printf '%s:%s' \"${values[0]}\" \"${values[1]}\"", "iσé:abc"),
        ("declare -ai values=(7 8); read -ra values <<< '2+3 4+5'; printf '%s:%s' \"${values[0]}\" \"${values[1]}\"", "5:9"),
        ("declare -ai values=(7 8); read -ra values <<< 'values[1]+1 values[0]+2'; printf '%s:%s' \"${values[0]}\" \"${values[1]}\"", "1:3"),
        ("declare -ai values; n=1; read -ra values <<< 'n++ n++'; printf '%s:%s:%s' \"${values[0]}\" \"${values[1]}\" \"$n\"", "1:2:3"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("LC_ALL=C.UTF-8; {source}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn read_array_follows_namerefs_without_replacing_them() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("LC_ALL=C.UTF-8; declare -au values=(old old old); declare -n ref=values; declare -n outer=ref; read -ra outer <<< 'café abc'; printf '%s:%s:%s:%s:%s' \"${values[0]}\" \"${values[1]}\" \"${#values[@]}\" \"${!ref}\" \"${!outer}\"").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", "CAFÉ:ABC:2:values:values"));
    assert_eq!(shell.exec("declare -p outer").unwrap().stdout, "declare -n outer=\"ref\"\n");
    let empty = shell.exec("read -ra outer <<< ''; printf '%s:%s' \"${#values[@]}\" \"${!ref}\"; values[0]=café; printf ':%s' \"${values[0]}\"").unwrap();
    assert_eq!((empty.exit_code, empty.stderr.as_str(), empty.stdout.as_str()), (0, "", "0:values:CAFÉ"));
}

#[test]
fn read_array_converts_an_unbound_nameref_with_a_warning() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -nu ref; read -ra ref <<< 'abc def'; printf '%s:%s' \"${ref[0]}\" \"${ref[1]}\"").unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (0, "ABC:DEF"));
    assert!(result.stderr.contains("ref: removing nameref attribute"), "{result:?}");
    let listing = shell.exec("declare -p ref").unwrap();
    assert_eq!(listing.stdout, "declare -au ref=([0]=\"ABC\" [1]=\"DEF\")\n");
    let readonly = shell.exec("declare -rn locked; read -ra locked <<< abc").unwrap();
    assert_eq!(readonly.exit_code, 1);
    assert!(readonly.stderr.contains("locked: removing nameref attribute"));
    assert!(readonly.stderr.contains("locked: readonly variable"));
    assert_eq!(shell.exec("declare -p locked").unwrap().stdout, "declare -r locked\n");
    let invalid = shell.exec("declare -ni broken; read -ra broken <<< '1+'; printf after").unwrap();
    assert_eq!((invalid.exit_code, invalid.stdout.as_str()), (1, ""));
    assert!(invalid.stderr.contains("broken: removing nameref attribute"), "{invalid:?}");
    assert!(invalid.stderr.contains("syntax error"), "{invalid:?}");
}

#[test]
fn read_array_rejects_non_indexed_targets_without_destroying_them() {
    for (setup, destination, diagnostic, expected) in [
        ("declare -A values=([key]=keep)", "values", "not an indexed array", "keep"),
        ("declare -A values=([key]=keep); declare -n ref=values", "ref", "not an indexed array", "keep"),
        ("values=(keep); declare -n ref='values[0]'", "ref", "not a valid identifier", "keep"),
        ("declare -ar values=(keep); declare -n ref=values", "ref", "readonly variable", "keep"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(setup).unwrap();
        let result = shell.exec(&format!("read -ra {destination} <<< 'abc def'")).unwrap();
        assert_eq!(result.exit_code, 1, "{setup}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert_eq!(shell.exec("printf '%s' \"${values[@]}\"").unwrap().stdout, expected);
    }
}

#[test]
fn read_integer_array_retains_earlier_fields_on_fatal_arithmetic() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -ai values=(7 8); read -ra values <<< '2+3 1+'; printf after").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stdout.is_empty(), "{result:?}");
    assert!(result.stderr.contains("syntax error"), "{result:?}");
    assert_eq!(shell.exec("printf '%s:%s' \"${values[0]}\" \"${#values[@]}\"").unwrap().stdout, "5:1");
}

#[test]
fn read_array_checks_converted_field_size_before_publishing() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("LC_ALL=C.UTF-8; declare -au values=(old)").unwrap();
    shell.set_limits(ShellLimits { max_expansion_bytes: 32, ..Default::default() });
    let error = shell.exec_with_options("read -ra values", ExecOptions {
        stdin: Some(format!("{}\n", "ȿ".repeat(16))),
        ..Default::default()
    }).unwrap_err();
    assert!(error.contains("maxExpansionBytes"), "{error}");
    assert_eq!(shell.exec("printf '%s' \"${#values[@]}\"").unwrap().stdout, "0");
}

#[test]
fn read_array_counts_entries_created_by_integer_conversion() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("declare -ai values").unwrap();
    shell.set_limits(ShellLimits { max_expansion_fields: 4, ..Default::default() });
    let result = shell.exec_with_options("read -ra values", ExecOptions {
        stdin: Some("values[10]=1,values[11]=2,values[12]=3,values[13]=4\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("slot limit exceeded"), "{result:?}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("printf '%s:%s' \"${#values[@]}\" \"${values[0]-missing}\"").unwrap().stdout, "4:missing");
}
