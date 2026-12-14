use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_collects_empty_filtered_contexts_without_evaluating_the_body() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for mode in ["eval", "eval-all"] {
        for input in ["", "a: 1\n---\na: 2\n"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.yml",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for (expression, output) in [
                ("select(false) | []", "[]\n"),
                ("select(false) | [.]", "[]\n"),
                ("select(false) | [[.]]", "[]\n"),
                ("select(false) | [1]", "[]\n"),
                ("select(false) | [1 + {}]", "[]\n"),
                ("select(false) | [] | filename", "\"\"\n"),
                ("select(false) | [] | documentIndex", "0\n"),
                ("select(false)", ""),
            ] {
                let result = shell
                    .exec(&format!(
                        "yq {mode} -e -ojson -I0 '{expression}' /input.yml"
                    ))
                    .unwrap();
                let matched = !output.is_empty();
                assert_eq!(
                    result.exit_code,
                    if matched { 0 } else { 1 },
                    "{mode} {expression}: {result:?}"
                );
                assert_eq!(
                    result.stdout,
                    output.repeat(if mode == "eval" && !input.is_empty() {
                        2
                    } else {
                        1
                    })
                );
                assert_eq!(
                    result.stderr,
                    if matched {
                        ""
                    } else {
                        "Error: no matches found\n"
                    }
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
