use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn yq_preserves_colons_in_quoted_mapping_keys() {
    for (input, expected) in [
        ("\"api:v2\": 4\n", "{\"api:v2\":4}\n"),
        ("'api:v2': 4\n", "{\"api:v2\":4}\n"),
        ("\"api:v2\": \"ready\"\n", "{\"api:v2\":\"ready\"}\n"),
        ("'api:v2': 'ready'\n", "{\"api:v2\":\"ready\"}\n"),
        (
            "parent:\n  \"api:v2\": 4\n",
            "{\"parent\":{\"api:v2\":4}}\n",
        ),
        ("- \"api:v2\": 4\n", "[{\"api:v2\":4}]\n"),
        ("- 'api:v2': 4\n", "[{\"api:v2\":4}]\n"),
        ("inline: {\"api:v2\": 4}\n", "{\"inline\":{\"api:v2\":4}}\n"),
        ("inline: {'api:v2': 4}\n", "{\"inline\":{\"api:v2\":4}}\n"),
        (
            "'api:v2': &api\n  version: 4\ncopy: *api\n",
            "{\"api:v2\":{\"version\":4},\"copy\":{\"version\":4}}\n",
        ),
        ("\"日本:api:v2\": 4\n", "{\"日本:api:v2\":4}\n"),
        (
            "\"api:v2\": >\n  first\n\n  second\n",
            "{\"api:v2\":\"first\\nsecond\\n\"}\n",
        ),
        (
            "'api:v2': |\n  # content\n\n  next\n",
            "{\"api:v2\":\"# content\\n\\nnext\\n\"}\n",
        ),
        ("plain: 4\n", "{\"plain\":4}\n"),
        ("\"api:v2\"\n", "\"api:v2\"\n"),
        ("'api:v2'\n", "\"api:v2\"\n"),
        ("- 'api:v2'\n", "[\"api:v2\"]\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "printf %s '{}' | yq -I 0 -p=yaml -o=json .",
                    input.replace('\'', "'\\''")
                ),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
    }
}

#[test]
fn yq_decodes_quoted_mapping_keys_in_block_flow_and_sequence_maps() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (key, expected) in [
        ("\"a\\tb\"", "\"a\\tb\""),
        ("\"it\\\"s\"", "\"it\\\"s\""),
        ("\"a\\\\b\"", "\"a\\\\b\""),
        ("\"\\u03bb\"", "\"λ\""),
        ("'it''s'", "\"it's\""),
        ("''", "\"\""),
        ("plain", "\"plain\""),
    ] {
        for (document, prefix) in [
            (format!("{key}: keep\n"), ""),
            (format!("{{{key}: keep}}\n"), ""),
            (format!("- {key}: keep\n"), ".[0] | "),
            (format!("[{{{key}: keep}}]\n"), ".[0] | "),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/doc.yaml",
                document.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("yq -ojson '{prefix}keys | .[0]' /doc.yaml"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{document}: {result:?}");
            assert_eq!(result.stdout, format!("{expected}\n"), "{document}");
        }
    }
}
