use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}

// Recorded native Git pathname bytes. Spaces alone do not require quoting.
const CASES: &[(&str, &str, &str)] = &[
    ("plain.txt", "plain.txt", "plain.txt"),
    ("space name.txt", "space name.txt", "space name.txt"),
    ("tab\tname.txt", "\"tab\\tname.txt\"", "\"tab\\tname.txt\""),
    (
        "line\nname.txt",
        "\"line\\nname.txt\"",
        "\"line\\nname.txt\"",
    ),
    (
        "quote\"name.txt",
        "\"quote\\\"name.txt\"",
        "\"quote\\\"name.txt\"",
    ),
    (
        "back\\slash.txt",
        "\"back\\\\slash.txt\"",
        "\"back\\\\slash.txt\"",
    ),
    ("café.txt", "\"caf\\303\\251.txt\"", "café.txt"),
    (
        "\u{feff}lead.txt",
        "\"\\357\\273\\277lead.txt\"",
        "\u{feff}lead.txt",
    ),
    ("café\t.txt", "\"caf\\303\\251\\t.txt\"", "\"café\\t.txt\""),
];

#[test]
fn cached_and_staged_filename_bytes() {
    for &(name, quoted, unquoted) in CASES {
        let fs = MemoryFs::new();
        git(&fs, &["init", "-b", "main"]);
        fs.write_str(&format!("/repo/{name}"), "old\n");
        git(&fs, &["add", "."]);
        for (config, text) in [("true", quoted), ("false", unquoted)] {
            git(&fs, &["config", "core.quotePath", config]);
            for (flags, path, separator) in [(vec![], text, '\n'), (vec!["-z"], name, '\0')] {
                let mut args = vec!["ls-files"];
                args.extend(flags);
                assert_eq!(
                    git(&fs, &args).as_bytes(),
                    format!("{path}{separator}").as_bytes(),
                    "{name:?} {args:?} quotePath={config}"
                );
                args.push("--stage");
                assert_eq!(
                    git(&fs, &args).as_bytes(),
                    format!("100644 3367afdbbf91e638efe983616377c60477cc6612 0\t{path}{separator}")
                        .as_bytes(),
                    "{name:?} {args:?} quotePath={config}"
                );
            }
        }
    }
}

#[test]
fn selected_filename_bytes() {
    for &(name, quoted, _) in CASES {
        let fs = MemoryFs::new();
        git(&fs, &["init", "-b", "main"]);
        let path = format!("/repo/{name}");
        fs.write_str(&path, "old\n");
        for flag in ["--others", "--modified", "--deleted"] {
            if flag == "--modified" {
                git(&fs, &["add", "."]);
                fs.write_str(&path, "new\n");
            } else if flag == "--deleted" {
                fs.unlink(&path).unwrap();
            }
            assert_eq!(
                git(&fs, &["ls-files", flag]).as_bytes(),
                format!("{quoted}\n").as_bytes(),
                "{name:?} {flag}"
            );
            assert_eq!(
                git(&fs, &["ls-files", flag, "-z"]).as_bytes(),
                format!("{name}\0").as_bytes(),
                "{name:?} {flag} -z"
            );
        }
    }
}
