use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SOURCE: &str = "architecture-beta\ngroup api(cloud)[API]\nservice db(database)[Database] in api\nservice web(server)[Web] in api\ndb:R --> L:web";

#[test]
fn native_only_mmdc_renders_architecture_services_and_connections() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.mmd",
        SOURCE.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("mmdc -i /input.mmd -o /output.svg").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let svg = String::from_utf8(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/output.svg",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    for expected in ["<svg", "<path", "Database", "API", "Web"] {
        assert!(svg.contains(expected), "missing {expected}");
    }
    assert_eq!(svg.matches("class=\"mmdc-node\"").count(), 2);
    assert_eq!(svg.matches("class=\"mmdc-edge\"").count(), 1);
}

#[test]
fn native_architecture_failure_and_cancellation_preserve_destination() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/output.svg",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.mmd",
        SOURCE.replace("L:web", "L:missing").as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("mmdc -i /input.mmd -o /output.svg").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("E_SYNTAX"), "{}", result.stderr);
    let cancel = CancellationToken::new();
    cancel.cancel();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.mmd",
        SOURCE.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec_cancellable(
        "mmdc -i /input.mmd -o /output.svg",
        Default::default(),
        cancel,
    );
    assert!(result.unwrap_err().contains("cancelled"));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/output.svg",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
}
