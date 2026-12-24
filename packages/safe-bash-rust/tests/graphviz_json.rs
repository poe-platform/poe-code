use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_dot_and_neato_publish_graphviz_json_to_stdout_and_virtual_files() {
    for command in ["dot", "neato"] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let source = "digraph G { node [shape=box,fixedsize=true,width=1,height=.5,label=\"\"]; a -> b; b -> c; }";
        for output in ["", "-o /graph.json"] {
            let result = shell
                .exec(&format!(
                    "printf '%s' '{source}' | {command} -Tjson {output}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let text = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat /graph.json").unwrap().stdout
            };
            let graph: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(graph["name"], "G");
            assert_eq!(graph["xdotversion"], "1.7");
            assert!(graph.get("nodes").is_none());
            assert_eq!(graph["objects"].as_array().unwrap().len(), 3);
            for (index, name) in ["a", "b", "c"].into_iter().enumerate() {
                assert_eq!(graph["objects"][index]["_gvid"], index);
                assert_eq!(graph["objects"][index]["name"], name);
                assert!(graph["objects"][index]["pos"].is_string());
                assert!(
                    graph["objects"][index]["_draw_"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|op| matches!(op["op"].as_str(), Some("p" | "P" | "b" | "B")))
                );
            }
            for index in 0..2 {
                let edge = &graph["edges"][index];
                assert_eq!(edge["tail"], index);
                assert_eq!(edge["head"], index + 1);
                assert!(
                    edge["_draw_"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|op| op["op"] == "b")
                );
                assert!(
                    edge["_hdraw_"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|op| op["op"] == "P")
                );
            }
        }
        shell.exec("printf keep >/graph.json").unwrap();
        for args in ["-Tjson", "-Tjson -Kinvalid", "-Tinvalid"] {
            let result = shell
                .exec(&format!(
                    "printf '%s' 'digraph {{ a -> }}' | {command} {args} -o /graph.json"
                ))
                .unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(result.stdout.is_empty());
            assert!(!result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("cat /graph.json").unwrap().stdout, "keep");
        }
    }
}
