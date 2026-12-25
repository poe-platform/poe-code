use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn png_json_scalars_match_native_exiftool() {
    // PNGs authored and JSON values recorded with ExifTool 13.59,
    // commit 2200871d9cef988051d2a99d67df3bda6cbb30a8. No native process at test time.
    let fixtures: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/exiftool-png-scalars.json")).unwrap();
    let mut failures = Vec::new();
    for fixture in fixtures {
        let tag = fixture["tag"].as_str().unwrap();
        let bytes = base64_decode(fixture["png"].as_str().unwrap()).unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.png",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                ..Default::default()
            },
        );
        for (flags, expected) in [
            ("-j", "json"),
            ("-j -n", "json"),
            ("-j -api structformat=jsonq", "jsonq"),
            ("-j -n -api structformat=jsonq", "jsonq"),
        ] {
            let result = shell
                .exec(&format!("exiftool {flags} -{tag} in.png"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
            let want = serde_json::json!([{"SourceFile": "in.png", tag: fixture[expected]}]);
            if actual != want {
                failures.push(format!(
                    "{tag}={} {flags}: {actual}, expected {want}",
                    fixture["value"]
                ));
            }
        }
        let text = shell.exec(&format!("exiftool -b -{tag} in.png")).unwrap();
        assert_eq!((text.exit_code, text.stderr.as_str()), (0, ""));
        assert!(!text.used_typescript_bridge);
        assert_eq!(text.stdout, fixture["value"].as_str().unwrap());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
