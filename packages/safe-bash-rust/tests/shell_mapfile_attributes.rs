use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn mapfile_and_readarray_share_attribute_conversion() {
    for command in ["mapfile", "readarray"] {
        for (setup, flags, input, expected) in [
            ("declare -au values", "-t", "café\nstraße\n", "CAFÉ:STRAßE"),
            ("declare -al values", "-t", "İΣÉ\nABC\n", "iσé:abc"),
            ("declare -ai values", "-t", "2+3\n4+5\n", "5:9"),
            ("declare -ai values=(7 8)", "-t", "values[1]+1\nvalues[0]+2\n", "1:3"),
            ("declare -ai values=(7 8)", "-t -O 1", "values[0]+1\nvalues[1]+2\n", "7:8:10"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.exec(&format!("LC_ALL=C.UTF-8; {setup}; declare -n ref=values")).unwrap();
            let result = shell.exec_with_options(&format!("{command} {flags} ref; printf '%s:%s' \"${{values[0]}}\" \"${{values[1]}}\"; if [[ ${{#values[@]}} == 3 ]]; then printf ':%s' \"${{values[2]}}\"; fi"), ExecOptions { stdin: Some(input.into()), ..Default::default() }).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{command}: {setup}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("declare -p ref").unwrap().stdout, "declare -n ref=\"values\"\n");
        }
    }
}

#[test]
fn mapfile_callback_sees_original_text_before_conversion_and_failure() {
    let (mut shell, _) = Shell::with_memory_fs();
    let case = shell.exec("LC_ALL=C.UTF-8; declare -au values; cb() { printf 'cb:%s:%s:' \"$1\" \"$2\"; }; mapfile -t -C cb -c 1 values <<< $'café\\nabc'; printf '%s:%s' \"${values[0]}\" \"${values[1]}\"").unwrap();
    assert_eq!((case.exit_code, case.stderr.as_str(), case.stdout.as_str()), (0, "", "cb:0:café:cb:1:abc:CAFÉ:ABC"));
    let failure = shell.exec("unset values; declare -ai values=(7 8); mapfile -t -C cb -c 1 values <<< $'2+3\\n1+'; printf after").unwrap();
    assert_eq!((failure.exit_code, failure.stdout.as_str()), (1, "cb:0:2+3:cb:1:1+:"));
    assert!(failure.stderr.contains("syntax error"), "{failure:?}");
    assert_eq!(shell.exec("printf '%s:%s' \"${values[0]}\" \"${#values[@]}\"").unwrap().stdout, "5:1");
}

#[test]
fn mapfile_rejects_non_indexed_targets_before_clearing() {
    for (setup, diagnostic) in [
        ("declare -A values=([key]=keep); declare -n ref=values", "not an indexed array"),
        ("values=(keep); declare -n ref='values[0]'", "not a valid identifier"),
        ("declare -ar values=(keep); declare -n ref=values", "readonly variable"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(setup).unwrap();
        let result = shell.exec("mapfile -t ref <<< abc").unwrap();
        assert_eq!(result.exit_code, 1, "{setup}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert_eq!(shell.exec("printf '%s' \"${values[@]}\"").unwrap().stdout, "keep");
    }
}

#[test]
fn mapfile_checks_converted_byte_length_before_publishing() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("LC_ALL=C.UTF-8; declare -au values").unwrap();
    shell.set_limits(ShellLimits { max_expansion_bytes: 32, ..Default::default() });
    let error = shell.exec_with_options("mapfile -t values", ExecOptions {
        stdin: Some(format!("{}\n", "ȿ".repeat(16))), ..Default::default()
    }).unwrap_err();
    assert!(error.contains("maxExpansionBytes"), "{error}");
    assert_eq!(shell.exec("printf '%s' \"${#values[@]}\"").unwrap().stdout, "0");
}

#[test]
fn mapfile_converts_unbound_namerefs_and_keeps_warnings_on_errors() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -nu ref; mapfile -t ref <<< abc; declare -p ref").unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (0, "declare -au ref=([0]=\"ABC\")\n"));
    assert!(result.stderr.contains("ref: removing nameref attribute"), "{result:?}");
    let readonly = shell.exec("declare -rn locked; mapfile -t locked <<< abc").unwrap();
    assert_eq!(readonly.exit_code, 1);
    assert!(readonly.stderr.contains("locked: removing nameref attribute"));
    assert!(readonly.stderr.contains("locked: readonly variable"));
    assert_eq!(shell.exec("declare -p locked").unwrap().stdout, "declare -r locked\n");
    let failure = shell.exec("declare -ni broken; mapfile -t broken <<< '1+'; printf after").unwrap();
    assert_eq!((failure.exit_code, failure.stdout.as_str()), (1, ""));
    assert!(failure.stderr.contains("broken: removing nameref attribute"), "{failure:?}");
    assert!(failure.stderr.contains("syntax error"), "{failure:?}");
}

#[test]
fn mapfile_counts_array_entries_created_by_integer_conversion() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("declare -ai values").unwrap();
    shell.set_limits(ShellLimits { max_expansion_fields: 4, ..Default::default() });
    let result = shell.exec_with_options("mapfile -t values", ExecOptions {
        stdin: Some("values[10]=1,values[11]=2,values[12]=3,values[13]=4\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("slot limit exceeded"), "{result:?}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("printf '%s:%s' \"${#values[@]}\" \"${values[0]-missing}\"").unwrap().stdout, "4:missing");
}
