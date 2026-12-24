use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn svgo_preserves_authored_coordinate_system_and_precision() {
    // Recorded librsvg results for the CSS fixtures: both canvases are 20x20;
    // red bounds are [0,0,4,4] without viewBox, [0,0,8,8] with viewBox.
    // Preserve the complete SVG so CSS and later viewport resizing retain those
    // semantics, without invoking a reference rasterizer or testing our renderer.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/svgo-viewbox.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for case in cases.as_array().unwrap() {
        let source = case["source"].as_str().unwrap().as_bytes();
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input.svg",
            source,
            &Default::default(),
        ))
        .unwrap();
        for flags in ["", "--multipass"] {
            let result = shell
                .exec(&format!("svgo -q -p 2 {flags} -i input.svg -o output.svg"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}: {result:?}", case["name"]);
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            let output = run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/output.svg",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(
                String::from_utf8(output).unwrap().trim(),
                case["expected"].as_str().unwrap(),
                "{} {flags}",
                case["name"]
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.svg",
                &Default::default()
            ))
            .unwrap(),
            source
        );
    }
}
