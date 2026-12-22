use safe_bash_rust::{CommandResult, Shell};
use std::sync::Arc;

#[test]
fn command_completion_uses_native_builtins_functions_aliases_and_registered_commands() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "completion-host",
        Arc::new(|context| {
            Ok(CommandResult {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
                cwd: context.cwd.clone(),
                env: context.env.clone(),
            })
        }),
    );
    let result = shell
        .exec("alias completion-alias=true; completion_function() { :; }; compgen -c")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    let names: Vec<_> = result.stdout.lines().collect();
    for name in [
        "compgen",
        "cd",
        "if",
        "sort",
        "wc",
        "bash",
        "sh",
        "zsh",
        "completion-host",
        "completion-alias",
        "completion_function",
    ] {
        assert!(names.contains(&name), "missing {name}");
    }
    assert!(!result.used_typescript_bridge);
    let pipeline = shell.exec("compgen -c | sort -u | wc -l").unwrap();
    let unique: std::collections::BTreeSet<_> = names.into_iter().collect();
    assert_eq!(pipeline.stdout.trim(), unique.len().to_string());
    assert_eq!(pipeline.stderr, "");
    assert_eq!(pipeline.exit_code, 0);
}

#[test]
fn completion_reads_only_the_virtual_filesystem_and_shell_state() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("mkdir -p /commands /work/sub; touch /commands/cg-tool /commands/plain /work/alpha /work/beta; chmod +x /commands/cg-tool; PATH=/commands; compgen -c cg-; cd /work; compgen -d s; compgen -f al; compgen -G 'b*' ignored").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "cg-tool\nsub\nalpha\nbeta\n");
    assert_eq!(result.stderr, "");
    let result = shell.exec("local_name=one; export export_name=two; declare -a array_name=(x); compgen -A variable local_; compgen -A export export_; compgen -A arrayvar array_").unwrap();
    assert_eq!(result.stdout, "local_name\nexport_name\narray_name\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn bash_53_completion_semantics() {
    // Recorded from Bash 5.3; execution uses only the native in-memory shell.
    for (name, source, stdout, status, diagnostics) in [
        (
            "help after action",
            "compgen -a --help",
            "compgen: compgen [-V varname] [-abcdefgjksuv] [-o option] [-A action] [-G globpat] [-W wordlist] [-F function] [-C command] [-X filterpat] [-P prefix] [-S suffix] [word]\n    Display possible completions depending on the options.\n    \n    Intended to be used from within a shell function generating possible\n    completions.  If the optional WORD argument is present, generate matches\n    against WORD.\n    \n    If the -V option is supplied, store the possible completions in the indexed\n    array VARNAME instead of printing them to the standard output.\n    \n    Exit Status:\n    Returns success unless an invalid option is supplied or an error occurs.\n",
            2,
            false,
        ),
        (
            "help as wordlist",
            "compgen -W --help",
            "--help\n",
            0,
            false,
        ),
        (
            "mixed action order",
            "alias cg_alias=:; cg_function(){ :; }; cg_var=1; cg_array=(); export cg_export=1; compgen -A alias -A function -A variable -A export -A arrayvar cg_",
            "cg_alias\ncg_array\ncg_export\ncg_function\ncg_array\ncg_export\ncg_var\n",
            0,
            false,
        ),
        (r###"no args"###, r###"compgen"###, r###""###, 0, false),
        (
            r###"word only"###,
            r###"compgen word"###,
            r###""###,
            0,
            false,
        ),
        (
            r###"separator only"###,
            r###"compgen --"###,
            r###""###,
            0,
            false,
        ),
        (
            r###"empty W"###,
            r###"compgen -W ''"###,
            r###""###,
            1,
            false,
        ),
        (
            r###"prefix only"###,
            r###"compgen -P x"###,
            r###""###,
            1,
            false,
        ),
        (
            r###"duplicates"###,
            r###"compgen -W 'b a b c'"###,
            r###"b
a
b
c
"###,
            0,
            false,
        ),
        (
            r###"repeat W"###,
            r###"compgen -W 'a b' -W 'c d'"###,
            r###"c
d
"###,
            0,
            false,
        ),
        (
            r###"extra args"###,
            r###"compgen -W 'foo bar' foo bar"###,
            r###"foo
"###,
            0,
            false,
        ),
        (
            r###"all short flags valid"###,
            r###"compgen -A imaginary"###,
            r###""###,
            2,
            true,
        ),
        (r###"W missing"###, r###"compgen -W"###, r###""###, 2, true),
        (
            r###"invalid o"###,
            r###"compgen -o invalid"###,
            r###""###,
            2,
            true,
        ),
        (r###"invalid p"###, r###"compgen -p"###, r###""###, 2, true),
        (
            r###"W expansions"###,
            r###"compgen -W 'a{1,2} ~ "$HOME" $((1+2)) "two words" a\ b *.txt' "###,
            r###"a1
a2
/home/example
/home/example
3
two words
a b
*.txt
"###,
            0,
            false,
        ),
        (
            r###"IFS colon"###,
            r###"IFS=:; compgen -W 'a:b "c:d" e:f'"###,
            r###"a
b c:d e
f
"###,
            0,
            false,
        ),
        (
            r###"IFS empty"###,
            r###"IFS=; compgen -W 'a "b c" d'"###,
            r###"a b c d
"###,
            0,
            false,
        ),
        (
            r###"IFS empty fields"###,
            r###"IFS=:; compgen -W "a::b:""###,
            r###"a
b
"###,
            0,
            false,
        ),
        (
            r###"IFS substitutions"###,
            r###"IFS=:; x="one two:three"; compgen -W '$x "$x"'"###,
            r###"one two
three one two:three
"###,
            0,
            false,
        ),
        (
            r###"literal operators"###,
            r###"compgen -W 'a;echo INJECT | b & c > d (foo)'"###,
            r###"a;echo
INJECT
|
b
&
c
>
d
(foo)
"###,
            0,
            false,
        ),
        (
            r###"unclosed quote"###,
            r###"compgen -W '"bad'"###,
            r###"bad
"###,
            0,
            false,
        ),
        (
            r###"unclosed apostrophe"###,
            r###"compgen -W "'bad""###,
            r###"bad
"###,
            0,
            false,
        ),
        (
            r###"W quoted empty"###,
            r###"compgen -V out -W '"" a'; declare -p out"###,
            r###"declare -a out=([0]="" [1]="a")
"###,
            0,
            false,
        ),
        (
            r###"W quoted newline"###,
            r###"compgen -W '"$(printf "a\nb\n")"' -V out; declare -p out"###,
            r###"declare -a out=([0]=$'a\nb')
"###,
            0,
            false,
        ),
        (
            r###"filter invert"###,
            r###"compgen -W 'aa bb ab ac' -X '!a*'"###,
            r###"aa
ab
ac
"###,
            0,
            false,
        ),
        (
            r###"filter nocase"###,
            r###"shopt -s nocasematch; compgen -W 'aa Ab Ac' -X 'a*'"###,
            r###""###,
            1,
            false,
        ),
        (
            r###"filter extglob off"###,
            r###"compgen -W 'aaa aab abb acc' -X 'a@(aa|bb)'"###,
            r###"aaa
aab
abb
acc
"###,
            0,
            false,
        ),
        (
            r###"filter extglob on"###,
            r###"shopt -s extglob; compgen -W 'aaa aab abb acc' -X 'a@(aa|bb)'"###,
            r###"aab
acc
"###,
            0,
            false,
        ),
        (
            r###"prefix remains case sensitive"###,
            r###"shopt -s nocasematch; compgen -W 'Abc abc' a"###,
            r###"abc
"###,
            0,
            false,
        ),
        (
            r###"affix"###,
            r###"compgen -W 'apple apricot pear' -X '*cot' -P '[' -S ']' ap"###,
            r###"[apple]
"###,
            0,
            false,
        ),
        (
            r###"V normal"###,
            r###"compgen -V out -W 'b a b'; declare -p out"###,
            r###"declare -a out=([0]="b" [1]="a" [2]="b")
"###,
            0,
            false,
        ),
        (
            r###"V alone"###,
            r###"out=(old); compgen -V out; s=$?; declare -p out; exit $s"###,
            r###"declare -a out=()
"###,
            1,
            false,
        ),
        (
            r###"V none"###,
            r###"out=(old); compgen -V out -W ''; s=$?; declare -p out; exit $s"###,
            r###"declare -a out=()
"###,
            1,
            false,
        ),
        (
            r###"V scalar"###,
            r###"out=old; compgen -V out -W 'a b'; declare -p out"###,
            r###"declare -a out=([0]="a" [1]="b")
"###,
            0,
            false,
        ),
        (
            r###"V integer"###,
            r###"declare -i out=1; compgen -V out -W '2 3'; declare -p out"###,
            r###"declare -ai out=([0]="2" [1]="3")
"###,
            0,
            false,
        ),
        (
            r###"V assoc"###,
            r###"declare -A out=([old]=yes); compgen -V out -W 'a b'; s=$?; declare -p out; exit $s"###,
            r###"declare -A out=([old]="yes" )
"###,
            1,
            true,
        ),
        (
            r###"V readonly"###,
            r###"readonly out=old; compgen -V out -W 'a b'; s=$?; declare -p out; exit $s"###,
            r###"declare -r out="old"
"###,
            1,
            true,
        ),
        (
            r###"V subscript"###,
            r###"compgen -V 'out[2]' -W 'a b'"###,
            r###""###,
            2,
            true,
        ),
        (
            r###"V invalid"###,
            r###"compgen -V bad-name -W 'a b'"###,
            r###""###,
            2,
            true,
        ),
        (
            r###"V nameref"###,
            r###"declare -n ref=out; compgen -V ref -W 'a b'; declare -p ref out"###,
            r###"declare -n ref="out"
declare -a out=([0]="a" [1]="b")
"###,
            0,
            false,
        ),
        (
            r###"V local"###,
            r###"f(){ local out=(old); compgen -V out -W 'a b'; declare -p out; }; out=global; f; declare -p out"###,
            r###"declare -a out=([0]="a" [1]="b")
declare -- out="global"
"###,
            0,
            false,
        ),
        (
            r###"F args"###,
            r###"f(){ printf 'call:<%s>:<%s>:<%s>\n' "$1" "$2" "$3"; changed=yes; COMPREPLY=(other 'two words' ''); return 8; }; changed=no; compgen -F f pref; printf '%s:%s\n' "$changed" "${COMPREPLY-unset}""###,
            r###"call:<compgen>:<pref>:<>
other
two words

yes:unset
"###,
            0,
            true,
        ),
        (
            r###"F existing scalar"###,
            r###"COMPREPLY=old; f(){ :; }; compgen -F f; printf '%s\n' "${COMPREPLY-unset}""###,
            r###"old
unset
"###,
            0,
            true,
        ),
        (
            r###"F variables"###,
            r###"f(){ declare -p COMP_LINE COMP_POINT COMP_KEY COMP_TYPE COMP_WORDS COMP_CWORD; }; compgen -F f"###,
            r###"declare -- COMP_LINE=""
declare -- COMP_POINT="0"
declare -- COMP_KEY="0"
declare -- COMP_TYPE="0"
declare -a COMP_WORDS=()
declare -- COMP_CWORD="-1"
"###,
            1,
            true,
        ),
        (
            r###"F 124"###,
            r###"f(){ return 124; }; compgen -F f -W a"###,
            r###""###,
            1,
            true,
        ),
        (
            r###"F missing"###,
            r###"compgen -F missing -W yes"###,
            r###"yes
"###,
            0,
            true,
        ),
        (
            r###"F assoc"###,
            r###"declare -A COMPREPLY=([x]=ax); f(){ :; }; compgen -V out -F f; s=$?; declare -p out; exit $s"###,
            r###"declare -a out=()
"###,
            1,
            true,
        ),
        (
            r###"F local"###,
            r###"COMPREPLY=(global); f(){ local COMPREPLY=(local); }; compgen -F f"###,
            r###"global
"###,
            0,
            true,
        ),
        (
            r###"F V COMPREPLY"###,
            r###"f(){ COMPREPLY=(out); }; compgen -V COMPREPLY -F f; declare -p COMPREPLY"###,
            r###"declare -a COMPREPLY=([0]="out")
"###,
            0,
            true,
        ),
        (
            r###"C args"###,
            r###"compgen -C 'printf "args:<%s>:<%s>:<%s>\n"' word"###,
            r###"args:<compgen>:<word>:<>
"###,
            0,
            true,
        ),
        (
            r###"C scope"###,
            r###"x=before; compgen -C 'x=after; printf "%s\n" "$x"; :'; printf '%s\n' "$x""###,
            r###"after
before
"###,
            0,
            true,
        ),
        (
            r###"C empty lines"###,
            r###"compgen -V out -C 'printf "a\n\nb\n"'; declare -p out"###,
            r###"declare -a out=([0]="a" [1]="b")
"###,
            0,
            true,
        ),
        (
            r###"C failed status"###,
            r###"compgen -C 'printf "ok\n"; false' "###,
            r###"ok
"###,
            0,
            true,
        ),
        (
            r###"C variables"###,
            r###"f(){ printf '%s:%s:%s:%s\n' "$COMP_LINE" "$COMP_POINT" "$COMP_KEY" "$COMP_TYPE"; }; compgen -C f"###,
            r###":0:0:0
"###,
            0,
            true,
        ),
        (
            r###"C escaped newline"###,
            r###"f(){ printf '%s' 'a\
b
'; }; compgen -V out -C f; declare -p out"###,
            r###"declare -a out=([0]=$'a\\\nb')
"###,
            0,
            true,
        ),
        (
            r###"V callback validation"###,
            r###"f(){ changed=yes; COMPREPLY=(a); }; compgen -V bad-name -F f; printf 'changed=%s\n' "$changed""###,
            r###"changed=
"###,
            0,
            true,
        ),
        (
            r###"V callback readonly"###,
            r###"f(){ changed=yes; COMPREPLY=(a); }; readonly out=old; compgen -V out -F f; printf 'changed=%s\n' "$changed""###,
            r###"changed=yes
"###,
            0,
            true,
        ),
        (
            r###"alias and function order"###,
            r###"alias cg_z=true cg_a=true; cg_z(){ :; }; cg_a(){ :; }; compgen -a -A function cg_"###,
            r###"cg_a
cg_z
cg_a
cg_z
"###,
            0,
            false,
        ),
        (
            r###"declared vars"###,
            r###"cg_scalar=; declare cg_unset; declare -a cg_array; declare -A cg_assoc; declare -n cg_ref=cg_scalar; export cg_export; compgen -v cg_; compgen -A arrayvar cg_; compgen -e cg_"###,
            r###"cg_ref
cg_scalar
"###,
            1,
            false,
        ),
        (
            r###"assigned vars"###,
            r###"cg_scalar=; cg_empty=(); cg_vals=(a b); declare -A cg_map=([a]=b); export cg_export=; compgen -v cg_; compgen -A arrayvar cg_; compgen -e cg_"###,
            r###"cg_empty
cg_export
cg_map
cg_scalar
cg_vals
cg_empty
cg_map
cg_vals
cg_export
"###,
            0,
            false,
        ),
        (
            r###"keyword order"###,
            r###"compgen -k"###,
            r###"if
then
else
elif
fi
case
esac
for
select
while
until
do
done
in
function
time
{
}
!
[[
]]
coproc
"###,
            0,
            false,
        ),
        (
            r###"signal names"###,
            r###"compgen -A signal"###,
            r###"EXIT
SIGHUP
SIGINT
SIGQUIT
SIGILL
SIGTRAP
SIGABRT
SIGBUS
SIGFPE
SIGKILL
SIGUSR1
SIGSEGV
SIGUSR2
SIGPIPE
SIGALRM
SIGTERM
SIGSTKFLT
SIGCHLD
SIGCONT
SIGSTOP
SIGTSTP
SIGTTIN
SIGTTOU
SIGURG
SIGXCPU
SIGXFSZ
SIGVTALRM
SIGPROF
SIGWINCH
SIGIO
SIGPWR
SIGSYS
SIGJUNK(32)
SIGJUNK(33)
SIGRTMIN
SIGRTMIN+1
SIGRTMIN+2
SIGRTMIN+3
SIGRTMIN+4
SIGRTMIN+5
SIGRTMIN+6
SIGRTMIN+7
SIGRTMIN+8
SIGRTMIN+9
SIGRTMIN+10
SIGRTMIN+11
SIGRTMIN+12
SIGRTMIN+13
SIGRTMIN+14
SIGRTMIN+15
SIGRTMAX-14
SIGRTMAX-13
SIGRTMAX-12
SIGRTMAX-11
SIGRTMAX-10
SIGRTMAX-9
SIGRTMAX-8
SIGRTMAX-7
SIGRTMAX-6
SIGRTMAX-5
SIGRTMAX-4
SIGRTMAX-3
SIGRTMAX-2
SIGRTMAX-1
SIGRTMAX
DEBUG
ERR
RETURN
"###,
            0,
            false,
        ),
        (
            r###"bashdefault plain"###,
            r###"PATH=; compgen -o bashdefault ec"###,
            r###""###,
            1,
            false,
        ),
        (
            r###"bashdefault dollar"###,
            r###"cg_one=x; cg_two=y; compgen -o bashdefault '$cg_'"###,
            r###"$cg_one
$cg_two
"###,
            0,
            false,
        ),
        (
            r###"bashdefault braces"###,
            r###"cg_one=x; compgen -o bashdefault '${cg_'"###,
            r###"${cg_one}
"###,
            0,
            false,
        ),
        (
            r###"repeat action"###,
            r###"alias cg_a=true; compgen -aa -A alias cg_"###,
            r###"cg_a
"###,
            0,
            false,
        ),
        (
            r###"C escaped trailing newline"###,
            r###"f(){ printf '%s' 'a\
'; }; compgen -C f -V out; declare -p out"###,
            r###"declare -a out=([0]="a\\")
"###,
            0,
            true,
        ),
        (
            r###"C escaped two newlines"###,
            r###"f(){ printf '%s' 'a\

'; }; compgen -C f -V out; declare -p out"###,
            r###"declare -a out=([0]="a\\")
"###,
            0,
            true,
        ),
        (
            r###"C only slash newline"###,
            r###"f(){ printf '%s' '\
'; }; compgen -C f -V out; declare -p out"###,
            r###"declare -a out=([0]="\\")
"###,
            0,
            true,
        ),
        (
            r###"V nameref element"###,
            r###"arr=(old); declare -n ref='arr[2]'; compgen -V ref -W 'a b'; s=$?; declare -p arr ref; exit $s"###,
            r###"declare -a arr=([0]="old")
declare -n ref="arr[2]"
"###,
            1,
            true,
        ),
        (
            r###"V unbound nameref"###,
            r###"declare -n ref; compgen -V ref -W 'a b'; s=$?; declare -p ref; exit $s"###,
            r###"declare -a ref=([0]="a" [1]="b")
"###,
            0,
            true,
        ),
        (
            r###"W assignment"###,
            r###"compgen -W '${foo:=bar}'; printf '%s\n' "$foo""###,
            r###"bar
bar
"###,
            0,
            false,
        ),
        (
            r###"F failure return"###,
            r###"f(){ COMPREPLY=(a); return 1; }; set -e; compgen -F f; printf survived"###,
            r###"a
survived"###,
            0,
            true,
        ),
        (
            r###"C failure return"###,
            r###"set -e; compgen -C 'false'; printf survived"###,
            r###""###,
            1,
            true,
        ),
        (
            r###"W nested positional"###,
            r###"set -- 'a b' c; compgen -V out -W '"$@"'; declare -p out"###,
            r###"declare -a out=([0]="a b" [1]="c")
"###,
            0,
            false,
        ),
        (
            r###"prefix empty"###,
            r###"compgen -W '"" a' -P pre -S suf"###,
            r###"presuf
preasuf
"###,
            0,
            false,
        ),
        (
            r###"C existing vars"###,
            r###"COMP_WORDS=(before); COMP_CWORD=8; f(){ printf '%s:%s\n' "${COMP_WORDS[0]}" "$COMP_CWORD"; }; compgen -C f; printf '%s:%s\n' "${COMP_WORDS-unset}" "${COMP_CWORD-unset}""###,
            r###"before:8
unset:unset
"###,
            0,
            true,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_env("HOME", "/home/example");
        shell.set_env("LC_ALL", "C");
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (result.stdout.as_str(), result.exit_code),
            (stdout, status),
            "{name}: {}",
            result.stderr
        );
        assert_eq!(
            !result.stderr.is_empty(),
            diagnostics,
            "{name}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn mcp_style_executables_are_discovered_only_through_path_or_explicit_prefix() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("mkdir -p /mcp/example/tools; printf 'touch /invoked' > /mcp/example/tools/mcp-search; touch /mcp/example/tools/mcp-resource; chmod +x /mcp/example/tools/mcp-search").unwrap();
    let absent = shell.exec("compgen -c mcp-search").unwrap();
    assert_eq!(absent.stdout, "");
    assert_eq!(absent.exit_code, 1);
    let found = shell.exec("compgen -c /mcp/example/tools/mcp-").unwrap();
    assert_eq!(found.stdout, "/mcp/example/tools/mcp-search\n");
    assert_eq!(found.stderr, "");
    let path = shell
        .exec("PATH=/mcp/example/tools; compgen -c mcp-search; test ! -e /invoked")
        .unwrap();
    assert_eq!(path.stdout, "mcp-search\n");
    assert_eq!(path.exit_code, 0);
    let disabled = shell
        .exec("chmod -x /mcp/example/tools/mcp-search; compgen -c mcp-search")
        .unwrap();
    assert_eq!(disabled.stdout, "");
    assert_eq!(disabled.exit_code, 1);
}

#[test]
fn completion_files_jobs_and_database_includes_match_native_state() {
    for (source, stdout) in [
        (
            "mkdir -p /work/alpha-dir; touch /work/alpha; HOME=/work; compgen -f '~/a'; compgen -d '~/a'",
            "~/alpha\n~/alpha-dir\n~/alpha-dir\n",
        ),
        ("mkdir /work; compgen -c /work/.", "/work/.\n/work/..\n"),
        ("sleep .05 & compgen -j; wait", "sleep\n"),
        (
            "f() { sleep .05; }; f argument & compgen -A running; wait",
            "f\n",
        ),
        (
            "mkdir /etc; printf '1 h1\n$include /child\n2 h2\n' > /etc/hosts; printf '3 child\n' > /child; compgen -A hostname",
            "h1\nchild\nh2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(result.stdout, stdout, "{source}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn completion_cannot_hide_exhausted_resources_with_a_filter_or_fallback() {
    for command in [
        "compgen -f",
        "compgen -G '*' -X '*'",
        "compgen -o default",
        "compgen -W 'a b c' -X '*'",
        "compgen -F many -X '*'",
        "compgen -C many -X '*'",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell
            .exec("touch a b c; many() { COMPREPLY=(a b c); printf 'a\nb\nc\n'; }")
            .unwrap();
        let mut limits = shell.limits().clone();
        limits.max_expansion_fields = 2;
        shell.set_limits(limits);
        let result = shell.exec(command);
        assert!(
            result.is_err()
                || result
                    .as_ref()
                    .is_ok_and(|result| result.exit_code != 0 && !result.stderr.is_empty()),
            "{command}: {result:?}"
        );
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let mut limits = shell.limits().clone();
    limits.max_expansion_bytes = 32;
    shell.set_limits(limits);
    let result = shell.exec("compgen -W 'a b c' -P 'long-prefix-value'");
    assert!(
        result.is_err()
            || result
                .as_ref()
                .is_ok_and(|result| result.exit_code != 0 && !result.stderr.is_empty()),
        "{result:?}"
    );
}

#[test]
fn filename_directory_expansion_does_not_execute_substitutions() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell
        .exec("mkdir -p /work; touch /work/alpha; HOME=/work")
        .unwrap();
    for prefix in ["~/", "$HOME/", "${HOME}/", "${UNSET:-$HOME}/", "\"$HOME\"/"] {
        let result = shell.exec(&format!("compgen -f '{prefix}a'")).unwrap();
        assert_eq!(result.stdout, format!("{prefix}alpha\n"));
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
    let result = shell.exec("compgen -f '$(touch /invoked; printf /work)/a'; compgen -f '`touch /invoked; printf /work`/a'; test ! -e /invoked").unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
}

#[test]
fn dynamic_variable_discovery_does_not_consume_randomness() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("RANDOM=42").unwrap();
    let expected = shell.exec("printf '%s' \"$RANDOM\"").unwrap().stdout;
    shell.exec("RANDOM=42").unwrap();
    let discovery = shell.exec("compgen -v RANDOM; compgen -v SECONDS").unwrap();
    assert_eq!(discovery.stdout, "RANDOM\nSECONDS\n");
    assert_eq!(
        shell.exec("printf '%s' \"$RANDOM\"").unwrap().stdout,
        expected
    );
    let absent = shell
        .exec("unset RANDOM SECONDS; compgen -v RANDOM; compgen -v SECONDS")
        .unwrap();
    assert_eq!(absent.stdout, "");
    assert_eq!(absent.exit_code, 1);
}

#[test]
fn path_directories_remain_literal_and_user_home_lookup_uses_virtual_passwd() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("mkdir -p '/$HOME' /work /etc; touch '/$HOME/completion-tool' /work/alpha; chmod +x '/$HOME/completion-tool'; printf 'sample:x:1000:1000:Sample:/work:/bin/bash\n' > /etc/passwd").unwrap();
    let path = shell
        .exec("PATH='/$HOME'; compgen -c completion-tool")
        .unwrap();
    assert_eq!(path.stdout, "completion-tool\n");
    assert_eq!(path.stderr, "");
    let home = shell.exec("compgen -f '~sample/a'").unwrap();
    assert_eq!(home.stdout, "~sample/alpha\n");
    assert_eq!(home.stderr, "");
}

#[test]
fn nested_directory_substitutions_and_dangling_globs_follow_bash() {
    let (mut shell, _) = Shell::with_memory_fs();
    let nested = shell
        .exec("compgen -f '${MISSING:-$(printf nested >&2)}/a'")
        .unwrap();
    assert_eq!(nested.stderr, "nested");
    assert_eq!(nested.exit_code, 1);
    for prefix in ["<", ">"] {
        let result = shell
            .exec(&format!("compgen -f '{prefix}(printf invoked >&2)/a'"))
            .unwrap();
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 1);
    }
    shell.exec("ln -s absent dangling-cg").unwrap();
    for source in ["compgen -G dangling-cg", "compgen -G 'dangling-*'"] {
        let result = shell.exec(source).unwrap();
        assert_eq!(result.stdout, "dangling-cg\n");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn filter_ampersands_are_bounded_before_they_multiply_the_word() {
    let (mut shell, _) = Shell::with_memory_fs();
    let mut limits = shell.limits().clone();
    limits.max_expansion_bytes = 128;
    shell.set_limits(limits);
    let result = shell.exec("compgen -W a -X '&&&&&&&&&&&&&&&&' abcdefghijklmnop");
    assert!(
        result.is_err()
            || result
                .as_ref()
                .is_ok_and(|result| result.exit_code != 0 && !result.stderr.is_empty()),
        "{result:?}"
    );
}
