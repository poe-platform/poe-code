use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

pub(super) fn check_output(command: &str, cases: &[(&str, &str)]) {
    let filesystems: [Arc<dyn FuseFileSystem>; 3] = [
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        ),
        Arc::new(
            OverlayFuse::new(
                Arc::new(MemoryVfs::new().fuse()),
                Arc::new(MemoryVfs::new().fuse()),
            )
            .unwrap(),
        ),
    ];
    for (profile, fs) in filesystems.into_iter().enumerate() {
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for &(input, expected) in cases {
            let setup = shell
                .exec(&format!(
                    "printf '%s' '{input}' >data.csv && ln data.csv source-link && mkdir folder && printf KEEP >plain && printf 'long existing output' >existing && chmod 640 existing"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for option in ["-o", "--output"] {
                for (target, reason) in [
                    ("missing/output", "ENOENT"),
                    ("folder", "EISDIR"),
                    ("plain/child", "ENOTDIR"),
                ] {
                    let result = shell
                        .exec(&format!("xan {command} data.csv {option} {target}"))
                        .unwrap();
                    assert_eq!(
                        result.exit_code, 1,
                        "profile {profile}, {command}, {input:?}, {target}: {result:?}"
                    );
                    assert_eq!(result.stdout, "", "{result:?}");
                    assert!(result.stderr.starts_with("xan: "), "{result:?}");
                    assert!(result.stderr.contains("output file"), "{result:?}");
                    assert!(result.stderr.contains(target), "{result:?}");
                    assert!(result.stderr.contains(reason), "{result:?}");
                    assert!(!result.used_typescript_bridge);
                }
                for target in ["created", "existing"] {
                    let result = shell
                        .exec(&format!("xan {command} data.csv {option} {target}"))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                    assert_eq!(result.stdout, "", "{result:?}");
                    assert_eq!(result.stderr, "", "{result:?}");
                    assert!(!result.used_typescript_bridge);
                    let output = shell.exec(&format!("cat {target}")).unwrap();
                    assert_eq!(output.exit_code, 0, "{output:?}");
                    assert_eq!(output.stdout, expected);
                }
                let cleanup = shell.exec("rm created && test ! -e created").unwrap();
                assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
            }
            let stdout = shell.exec(&format!("xan {command} data.csv")).unwrap();
            assert_eq!(stdout.exit_code, 0, "{stdout:?}");
            assert_eq!(stdout.stderr, "");
            assert_eq!(stdout.stdout, expected);
            let preserved = shell
                .exec("test -d folder && test ! -e missing && stat -c %a existing && cat data.csv source-link plain")
                .unwrap();
            assert_eq!(preserved.exit_code, 0, "{preserved:?}");
            assert_eq!(preserved.stdout, format!("640\n{input}{input}KEEP"));
            let cleanup = shell
                .exec("rm -r data.csv source-link folder plain existing && test ! -e data.csv && test ! -e source-link && test ! -e folder && test ! -e plain && test ! -e existing")
                .unwrap();
            assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
        }
    }
}

#[test]
fn xan_transform_propagates_output_errors_and_preserves_successful_writes() {
    check_output(
        "transform name 'upper(name)'",
        &[
            ("name,score\nAda,8\nBo,3\n", "name,score\nADA,8\nBO,3\n"),
            ("name,score\nZoë,8\n東京,3\n", "name,score\nZOË,8\n東京,3\n"),
            ("name,score\n", "name,score\n"),
            ("", ""),
        ],
    );
}

#[test]
fn xan_select_propagates_output_errors_and_preserves_successful_writes() {
    check_output(
        "select name",
        &[
            ("name,score\nAda,8\nBo,3\n", "name\nAda\nBo\n"),
            ("name,score\nZoë,8\n東京,3\n", "name\nZoë\n東京\n"),
            ("name,score\n", "name\n"),
        ],
    );
}

#[test]
fn xan_to_json_pretty_prints_arrays_and_keeps_json_lines_compact() {
    // Recorded from xan 0.62.0-rc.2 (402b12355c991033e2bc275ac08564e4f57b8963).
    let input = "name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n";
    let expected = "[\n  {\n    \"name\": \"bob\",\n    \"n\": 2,\n    \"g\": \"a\"\n  },\n  {\n    \"name\": \"alice\",\n    \"n\": 4,\n    \"g\": \"b\"\n  },\n  {\n    \"name\": \"carol\",\n    \"n\": 3,\n    \"g\": \"a\"\n  }\n]\n";
    check_output("to json", &[(input, expected), ("name,n,g\n", "[]\n")]);
    check_output("to json --omit", &[("a,b\n,\n", "[\n  {}\n]\n")]);
    for format in ["jsonl", "ndjson"] {
        check_output(
            &format!("to {format}"),
            &[(
                input,
                "{\"name\":\"bob\",\"n\":2,\"g\":\"a\"}\n{\"name\":\"alice\",\"n\":4,\"g\":\"b\"}\n{\"name\":\"carol\",\"n\":3,\"g\":\"a\"}\n",
            )],
        );
    }
}

#[test]
fn xan_to_propagates_output_errors_and_preserves_successful_writes() {
    check_output(
        "to jsonl",
        &[
            (
                "name,score\nAda,8\nBo,3\n",
                "{\"name\":\"Ada\",\"score\":8}\n{\"name\":\"Bo\",\"score\":3}\n",
            ),
            (
                "name,score\nZoë,8\n東京,3\n",
                "{\"name\":\"Zoë\",\"score\":8}\n{\"name\":\"東京\",\"score\":3}\n",
            ),
            ("name,score\n", ""),
        ],
    );
}

#[test]
fn xan_fill_propagates_output_errors_and_preserves_successful_writes() {
    check_output(
        "fill",
        &[
            ("a,b\n1,\n,2\n", "a,b\n1,\n1,2\n"),
            ("a,b\n", "a,b\n"),
            ("", ""),
        ],
    );
}
