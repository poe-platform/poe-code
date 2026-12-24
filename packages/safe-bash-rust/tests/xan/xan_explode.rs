use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xan_explode_recorded_result_and_bounded_options() {
    // First case: recorded xan 0.62.0-rc.2 release 402b12355c991033e2bc275ac08564e4f57b8963.
    // Remaining cases exercise the supported separator-based profile without a reference process.
    for (args, input, expected) in [
        (
            "colors",
            "name,colors\na,red|blue\n",
            "name,colors\na,red\na,blue\n",
        ),
        (
            "colors",
            "name,colors\nZoë,\n東京,|blue|\n",
            "name,colors\nZoë,\n東京,\n東京,blue\n東京,\n",
        ),
        (
            "colors --sep=:: -k -r color",
            "name,colors\na,red::blue\n",
            "name,colors,color\na,red::blue,red\na,red::blue,blue\n",
        ),
        ("a,b", "a,b,c\nx|y,1|2,z\n", "a,b,c\nx,1,z\ny,2,z\n"),
        ("a,b --pad", "a,b\nx|y,1\n", "a,b\nx,1\ny,\n"),
        ("b,a -r 'B,A'", "a,b\nx|y,1|2\n", "A,B\nx,1\ny,2\n"),
        (
            "colors -D",
            "name,colors\na,\nb,|blue\n",
            "name,colors\nb,\nb,blue\n",
        ),
        ("-n 1", "a,red|blue\n", "a,red\na,blue\n"),
        (
            "-d';' colors --sep '💙'",
            "name;colors\na;red💙blue\n",
            "name,colors\na,red\na,blue\n",
        ),
        (
            "colors",
            "name,colors\na,\"red,green|\"\"blue\"\"\"\n",
            "name,colors\na,\"red,green\"\na,\"\"\"blue\"\"\"\n",
        ),
        (
            "colors -S",
            "name,colors\na,red|blue\n",
            "name,color\na,red\na,blue\n",
        ),
        ("-n 0", "red|blue\n", "red\nblue\n"),
        (
            "colors,colors",
            "name,colors\na,red|blue\n",
            "name,colors\na,red\na,blue\n",
        ),
        (
            "colors -o -",
            "name,colors\na,red|blue\n",
            "name,colors\na,red\na,blue\n",
        ),
        ("colors", "name,colors\n", "name,colors\n"),
        ("colors", "", ""),
        (
            "'!name,n'",
            "name,colors,n\na,red|blue,1\n",
            "name,colors,n\na,red,1\na,blue,1\n",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan explode {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_explode_rejects_invalid_input_without_publishing() {
    for (args, input) in [
        ("", "a,b\nx,y\n"),
        ("missing", "a,b\nx,y\n"),
        ("a,missing", "a,b\nx,y\n"),
        ("a[-9223372036854775808]", "a,b\nx,y\n"),
        ("'!a,b'", "a,b\nx,y\n"),
        ("a --wat", "a,b\nx,y\n"),
        ("a --sep", "a,b\nx,y\n"),
        ("a --sep ''", "a,b\nx,y\n"),
        ("a -d ab", "a,b\nx,y\n"),
        ("a -r x -S", "a,b\nx,y\n"),
        ("a -r x,y", "a,b\nx,y\n"),
        ("a,b", "a,b\nx|y,1\n"),
        ("a", "a,b\nx\n"),
        ("a first second", "a,b\nx,y\n"),
        ("a -e 'split(_) '", "a,b\nx,y\n"),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("printf KEEP >result.csv").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                &format!("xan explode -o result.csv {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert!(result.stderr.starts_with("xan explode:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn xan_explode_bounds_expansion_before_output() {
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 32,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 6,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        for output in ["", " -o result.csv"] {
            let mut shell = shell();
            shell.exec("printf KEEP >result.csv").unwrap();
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan explode colors{output}"),
                ExecOptions {
                    stdin: Some("name,colors\nlong retained name,red|blue|green|orange\n".into()),
                    ..Default::default()
                },
            );
            match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert!(result.stderr.contains(error), "{result:?}");
                    assert_eq!(result.stdout, "");
                    assert!(!result.used_typescript_bridge);
                }
                Err(message) => assert!(message.contains(error), "{message}"),
            }
            shell.set_limits(ShellLimits::default());
            assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
        }
    }
}

#[test]
fn xan_explode_uses_virtual_input_and_output_paths() {
    let mut shell = shell();
    assert_eq!(shell.exec("mkdir data && printf 'name,colors\na,red|blue\n' >data/x && printf OLD >data/result && chmod 640 data/result && ln data/x data/link").unwrap().exit_code, 0);
    for output in ["data/result", "data/new"] {
        let result = shell
            .exec(&format!("xan explode colors data/x --output={output}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec(&format!("cat {output}")).unwrap().stdout,
            "name,colors\na,red\na,blue\n"
        );
    }
    for path in ["missing/result", "data", "data/result/child"] {
        let result = shell
            .exec(&format!("xan explode colors data/x -o {path}"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("output file"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        shell
            .exec("stat -c %a data/result && cat data/x data/link && test ! -e missing")
            .unwrap()
            .stdout,
        "640\nname,colors\na,red|blue\nname,colors\na,red|blue\n"
    );
    let missing = shell.exec("xan explode colors missing.csv").unwrap();
    assert_ne!(missing.exit_code, 0);
    assert_eq!(missing.stdout, "");
    assert!(!missing.used_typescript_bridge);
}

#[test]
fn xan_explode_preserves_output_errors_across_virtual_filesystems() {
    super::xan_output::check_output(
        "explode colors",
        &[
            ("name,colors\na,red|blue\n", "name,colors\na,red\na,blue\n"),
            ("name,colors\nZoë,赤|青\n", "name,colors\nZoë,赤\nZoë,青\n"),
            ("name,colors\n", "name,colors\n"),
            ("", ""),
        ],
    );
}
