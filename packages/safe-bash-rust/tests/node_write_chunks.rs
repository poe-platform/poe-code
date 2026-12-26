use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_node_writes_across_the_quickjs_argument_limit() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/write.cjs",
        include_bytes!("fixtures/node-write-chunks.cjs"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for size in [0, 1, 65_535, 65_536, 65_537, 131_073] {
        let bytes: Vec<u8> = (0..size).map(|i| ((i * 37 + 11) & 255) as u8).collect();
        let input = [vec![0xee; 10], bytes.clone(), vec![0xee; 10]].concat();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for (path, expected) in [
            ("/whole", bytes.clone()),
            (
                "/positioned",
                [vec![0x7e; 2], bytes.clone(), vec![0x7e; 2]].concat(),
            ),
            ("/append", [vec![0x41, 0x42], bytes].concat()),
        ] {
            let result = shell
                .exec(&format!("node /write.cjs {size} {path}"))
                .unwrap_or_else(|error| panic!("size {size}, {path}: {error}"));
            assert_eq!(
                result.exit_code, 0,
                "size {size}, {path}: {}",
                result.stderr
            );
            assert_eq!(result.stdout, format!("{size}\n"));
            assert!(result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(actual, expected, "size {size}: {path}");
        }
    }
}

#[test]
fn native_node_binary_writes_keep_memory_and_output_limits() {
    for (limits, source, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_output_bytes: 65536,
                ..Default::default()
            },
            "fs.writeSync(fd,Buffer.alloc(131073))",
            "maxOutputBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 40 * 1024 * 1024,
                ..Default::default()
            },
            "const stringify=JSON.stringify; JSON.stringify=value=>{JSON.stringify=stringify;value[1]=100*1024*1024;return stringify(value)};fs.writeSync(fd,Buffer.alloc(1))",
            "Memory budget exceeded",
        ),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        let result = shell.exec(&format!(
            "node -e 'const fs=require(\"fs\"),fd=fs.openSync(\"/output\",\"w\");try{{{source}}}catch{{}}'"
        ));
        match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(result.stderr.contains(expected), "{}", result.stderr);
            }
            Err(error) => assert!(error.contains(expected), "{error}"),
        }
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                .unwrap()
                .is_empty()
        );
    }
}
