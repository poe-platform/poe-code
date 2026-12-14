use safe_bash_rust::Shell;

#[test]
fn yq_reads_root_flow_collections_without_inventing_mapping_keys() {
    for (input, expected) in [
        ("[{ok: true}, 1]", "[{\"ok\":true},1]\n"),
        ("[1, {ok: true}]", "[1,{\"ok\":true}]\n"),
        (
            "{threshold: 3, values: [4, 5]}",
            "{\"threshold\":3,\"values\":[4,5]}\n",
        ),
        (
            "{nested: {ok: true}, values: [null, false]}",
            "{\"nested\":{\"ok\":true},\"values\":[null,false]}\n",
        ),
        (
            "{\"api:v2\": \"ready, now\"} # comment",
            "{\"api:v2\":\"ready, now\"}\n",
        ),
        ("# comment\n[{ok: true}, 1]\n", "[{\"ok\":true},1]\n"),
        (
            "[{ok: true}]\n---\n{ok: false}\n",
            "[{\"ok\":true}]\n{\"ok\":false}\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '%s' '{input}' | yq -I0 -o=json '.'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "");
    }
}
