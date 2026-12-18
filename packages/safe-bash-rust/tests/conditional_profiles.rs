use safe_bash_rust::Shell;

// Recorded with GNU Bash 5.2, C/C.utf8/en_US.utf8. No host commands or files in tests.
fn check(script: &str, expected: &str) {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell.exec(script).unwrap();
    assert_eq!((out.exit_code, out.stderr.as_str()), (0, ""), "{script}");
    assert_eq!(out.stdout, expected, "{script}");
    assert!(!out.used_typescript_bridge);
}

#[test]
fn conditional_descriptor_paths_follow_virtual_open_and_closed_descriptors() {
    check(
        r#"
[[ -e /dev/stdout ]]; echo stdout:$?
[[ -e /dev/stdin && -e /dev/stderr ]]; echo streams:$?
[[ -e /dev/fd/9 ]]; echo missing:$?
exec 9> /file
printf payload >&9
[[ -e /dev/fd/9 && -f /dev/fd/9 && -s /dev/fd/9 ]]; echo file:$?
[[ -d /dev/fd/9 || -p /dev/fd/9 ]]; echo kind:$?
exec 9>&-
[[ -e /dev/fd/9 ]]; echo closed:$?
[[ -e /file && -s /file ]]; echo retained:$?
cat /file
"#,
        "stdout:0\nstreams:0\nmissing:1\nfile:0\nkind:1\nclosed:1\nretained:0\npayload",
    );
}

#[test]
fn conditional_locale_patterns_and_regex_classes() {
    check(
        r#"
for loc in C C.utf8 en_US.utf8; do
 LC_ALL=$loc
 [[ a == [a-z] ]]; printf '%s:%s' "$loc" "$?"
 [[ é == [[:alpha:]] ]]; printf ':%s' "$?"
 [[ é =~ [[:alpha:]] ]]; printf ':%s' "$?"
 [[ é =~ [a-z] ]]; printf ':%s' "$?"
 [[ a == [[.a.]] && e == [[=e=]] ]]; printf ':%s' "$?"
 [[ a =~ [[.a.]] && e =~ [[=e=]] ]]; printf ':%s\n' "$?"
done
"#,
        "C:0:1:1:1:0:0\nC.utf8:0:0:0:1:0:0\nen_US.utf8:0:0:0:0:0:0\n",
    );
}

#[test]
fn conditional_backreferences_keep_captures_and_quoted_literals() {
    check(
        r#"
LC_ALL=C.utf8
re='^(a|ab)\1$'
[[ abab =~ $re ]]; printf '%s:%s:%s\n' "$?" "${BASH_REMATCH[0]}" "${BASH_REMATCH[1]}"
[[ aba =~ $re ]]; printf '%s:%s\n' "$?" "${#BASH_REMATCH[@]}"
re='^(é+)\1$'
[[ éééé =~ $re ]]; printf '%s:%s:%s\n' "$?" "${BASH_REMATCH[0]}" "${BASH_REMATCH[1]}"
[[ 'a+b' =~ 'a+b' ]]; printf '%s:%s\n' "$?" "${BASH_REMATCH[0]}"
re='(a)\2'
[[ aa =~ $re ]] 2>/dev/null; printf 'invalid:%s:%s\n' "$?" "${BASH_REMATCH[0]}"
"#,
        "0:abab:ab\n1:0\n0:éééé:éé\n0:a+b\ninvalid:2:a+b\n",
    );
}

#[test]
fn conditional_descriptor_identity_survives_unlink_and_duplication() {
    check(
        r#"
printf data > /original
exec 9< /original
exec 8<&9
rm /original
[[ -e /dev/fd/9 && -f /dev/fd/9 && -s /dev/fd/9 ]]; echo unlinked:$?
exec 9<&-
[[ ! -e /dev/fd/9 && -e /dev/fd/8 && -f /dev/fd/8 ]]; echo duplicated:$?
read -u8 value
printf '%s\n' "$value"
[[ -e /original ]]; echo removed:$?
"#,
        "unlinked:0\nduplicated:0\ndata\nremoved:1\n",
    );
}

#[test]
fn conditional_backtracking_consumes_the_execution_budget() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_loop_iterations: 100,
        ..Default::default()
    });
    let error = shell
        .exec("re='^(a|aa)+b$'; [[ aaaaaaaaaaaaaaaaaaaaaaaa =~ $re ]]")
        .unwrap_err();
    assert!(error.contains("maxLoopIterations"), "{error}");
}

#[test]
fn conditional_locale_precedence_casefolding_and_equivalence() {
    check(
        r#"
unset LC_ALL
LANG=C LC_CTYPE=C.utf8 LC_COLLATE=en_US.utf8
[[ é == [[:alpha:]] && é =~ [[=e=]] ]]; echo categories:$?
LC_ALL=C
[[ é == [[:alpha:]] || é =~ [[=e=]] ]]; echo override:$?
LC_ALL=C.utf8
shopt -s nocasematch
re='^(é)\1$'
[[ Éé =~ $re ]]; printf 'fold:%s:%s\n' "$?" "${BASH_REMATCH[1]}"
[[ É == [[:lower:]] ]]; echo globclass:$?
[[ É =~ [[:lower:]] ]]; echo regexclass:$?
[[ é =~ ^.$ ]]; echo unicode:$?
LC_ALL=C
[[ é =~ ^.$ ]]; echo bytes:$?
"#,
        "categories:0\noverride:1\nfold:0:É\nglobclass:1\nregexclass:0\nunicode:0\nbytes:1\n",
    );
}
