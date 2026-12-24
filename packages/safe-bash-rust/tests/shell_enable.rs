use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn disable_and_reenable_builtin() {
    let result = shell().exec("enable -n echo; enable echo").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn disabled_builtins_use_path_and_cannot_be_forced_by_builtin() {
    let mut sh = shell();
    for script in [
        "enable -n echo",
        "builtin echo hidden",
        "command -v echo",
        "type -t echo",
        "echo visible",
        "enable echo",
        "builtin echo restored",
    ] {
        let result = sh.exec(script).unwrap();
        let expected = match script {
            "builtin echo hidden" => (1, "", "builtin: echo: not a shell builtin\n"),
            "command -v echo" => (0, "/bin/echo\n", ""),
            "type -t echo" => (0, "file\n", ""),
            "echo visible" => (0, "visible\n", ""),
            "builtin echo restored" => (0, "restored\n", ""),
            _ => (0, "", ""),
        };
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            expected,
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn disabled_builtins_respect_empty_path_and_builtin_fast_paths() {
    for command in [
        "echo hidden",
        "echo hidden <<< input",
        "command echo hidden",
        "builtin echo hidden",
        "mapfile -t lines <<< input",
        "builtin mapfile -t lines <<< input",
        "cd /",
        "set -e",
    ] {
        let result = shell()
            .exec(&format!("enable -n echo mapfile cd set; PATH=; {command}"))
            .unwrap();
        assert_eq!(
            result.exit_code,
            if command.starts_with("builtin ") {
                1
            } else {
                127
            },
            "{command}: {result:?}"
        );
        assert_eq!(result.stdout, "", "{command}");
    }
    for command in [
        "command -v echo",
        "type -t echo",
        "command -v cd",
        "type -t cd",
    ] {
        let result = shell()
            .exec(&format!("enable -n echo cd; PATH=; {command}"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{command}"
        );
    }
}

#[test]
fn disabled_builtin_uses_in_memory_executable_and_preserves_function_precedence() {
    use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/echo",
        b"#!/bin/bash\nprintf 'external:%s\\n' \"$1\"\n",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = sh.exec("chmod +x /echo; PATH=/; enable -n echo; echo argument; echo() { printf 'function\\n'; }; echo; command echo bypass; enable echo; command echo restored").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "external:argument\nfunction\nexternal:bypass\nrestored\n",
            ""
        )
    );
}

#[test]
fn enable_lists_sorted_inventory_and_filters_without_mutating() {
    let mut sh = shell();
    assert_eq!(sh.exec("enable -n echo export").unwrap().exit_code, 0);
    for (flags, expected) in [
        ("-n", "enable -n echo\nenable -n export\n"),
        ("-sn", "enable -n export\n"),
        ("-snp echo", "enable -n export\n"),
    ] {
        let result = sh.exec(&format!("enable {flags}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
    }
    let listing = sh.exec("enable -a").unwrap();
    let lines: Vec<_> = listing.stdout.lines().collect();
    let names: Vec<_> = lines
        .iter()
        .map(|line| line.split_whitespace().last().unwrap())
        .collect();
    assert!(names.windows(2).all(|pair| pair[0] < pair[1]));
    for name in ["enable", "builtin", "echo", "cd", "export"] {
        assert!(names.contains(&name));
    }
    assert!(lines.contains(&"enable -n echo"));
    assert!(lines.contains(&"enable -n export"));
    assert!(!sh.exec("enable").unwrap().stdout.contains("enable echo\n"));
    assert_eq!(
        sh.exec("enable -np ignored").unwrap().stdout,
        "enable -n echo\nenable -n export\n"
    );
    assert_eq!(sh.exec("enable -s echo").unwrap().exit_code, 0);
    assert_eq!(sh.exec("enable -n").unwrap().stdout, "enable -n export\n");
}

#[test]
fn enable_rejects_unknown_names_but_applies_valid_operands() {
    let mut sh = shell();
    let result = sh.exec("enable -n missing echo cat").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            1,
            "",
            "enable: missing: not a shell builtin\nenable: cat: not a shell builtin\n"
        )
    );
    assert_eq!(sh.exec("enable -n").unwrap().stdout, "enable -n echo\n");
    for flag in ["-z", "-f", "-d"] {
        let result = sh.exec(&format!("enable {flag}")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stderr.contains("invalid option"));
    }
    assert_eq!(sh.exec("enable -- echo").unwrap().exit_code, 0);
    assert_eq!(sh.exec("enable -n").unwrap().stdout, "");
}

#[test]
fn builtin_state_persists_but_is_isolated_between_shells_and_subshells() {
    let mut sh = shell();
    assert_eq!(sh.exec("enable -n echo").unwrap().exit_code, 0);
    let result = sh.exec("(enable -n; enable echo; builtin echo child); enable -n; bash -c 'builtin echo fresh'; enable -n").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "enable -n echo\nchild\nenable -n echo\nfresh\nenable -n echo\n",
            ""
        )
    );
    assert_eq!(
        shell().exec("builtin echo independent").unwrap().stdout,
        "independent\n"
    );
    let result = sh
        .exec("x=$(enable echo; builtin echo substitution); printf '%s\\n' \"$x\"; enable -n")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "substitution\nenable -n echo\n", "")
    );
    assert_eq!(
        sh.exec("enable -n enable; builtin enable echo")
            .unwrap()
            .exit_code,
        1
    );
}

#[test]
fn completion_lists_distinguish_enabled_and_disabled_builtins() {
    let mut sh = shell();
    assert_eq!(sh.exec("enable -n echo cd").unwrap().exit_code, 0);
    for (command, expected) in [
        ("compgen -A disabled", "cd\necho\n"),
        ("compgen -A enabled echo", ""),
        ("compgen -b echo", "echo\n"),
        ("PATH=; compgen -c cd", ""),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
    }
}
