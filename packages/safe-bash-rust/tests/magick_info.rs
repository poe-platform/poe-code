use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn info_dimensions_follow_operations_and_preserve_literal_separators() {
    let (mut shell, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/grid.ppm",
        b"P6\n3 2\n255\n\xff\0\0\0\xff\0\0\0\xff\xff\xff\0\0\xff\xff\xff\0\xff",
        &Default::default(),
    ))
    .unwrap();
    let files_before = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
        .unwrap()
        .len();
    for (options, expected) in [("", "3x2"), ("-resize 6x4!", "6x4"), ("-rotate 90", "2x3")] {
        let command =
            format!("magick grid.ppm {options} -format '/literal/λ:%wx%h|%%w|\\%h|%n:%s\\n' info:");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, format!("/literal/λ:{expected}|%w|%h|1:0\n"));
        assert!(result.stderr.is_empty());
    }
    assert_eq!(
        read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .len(),
        files_before
    );
}

#[test]
fn info_formats_each_current_image_in_list_order() {
    let (mut shell, _) = shell();
    for (options, expected) in [
        ("", "3x2|2:0;5x4|2:1;"),
        ("-reverse", "5x4|2:0;3x2|2:1;"),
        ("-resize 6x7!", "6x7|2:0;6x7|2:1;"),
        ("-delete 0", "5x4|1:0;"),
    ] {
        let command = format!(
            "magick -size 3x2 xc:red -size 5x4 xc:blue {options} -format '%wx%h|%n:%s;' info:"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn info_escapes_match_identify_without_reparsing_expansions() {
    let (mut shell, _) = shell();
    let result = shell.exec("magick -size 3x2 xc:red /input.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let template = r"%wx%h|%n:%s|%%w|\%h|%%%w|\\|\n\r\t|\N\R\T";
    let identify = shell
        .exec(&format!("identify -format '{template}' /input.png"))
        .unwrap();
    let convert = shell
        .exec(&format!("magick /input.png -format '{template}' info:"))
        .unwrap();
    assert_eq!(identify.exit_code, 0, "{}", identify.stderr);
    assert_eq!(convert.exit_code, 0, "{}", convert.stderr);
    assert_eq!(convert.stdout, identify.stdout);
    assert_eq!(convert.stdout, "3x2|1:0|%w|%h|%3|\\|\n\r\t|NRT");
}

#[test]
fn malformed_and_over_budget_info_do_not_publish_partial_output() {
    let (mut shell, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    for template in ["%w:%", "%w:%[fx:r", "%w:%[fx:unknown]", "%w:%[unclosed"] {
        let result = shell
            .exec(&format!("magick xc:red -format '{template}' info:/out"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{template}");
        assert!(
            result
                .stderr
                .contains("unsupported image format expression"),
            "{}",
            result.stderr
        );
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 1024,
        ..Default::default()
    });
    let template = "%w".repeat(600);
    let result = shell
        .exec(&format!(
            "magick xc:red xc:blue -format '{template}' info:/out"
        ))
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result.stderr.contains("image exceeds memory budget"),
        "{}",
        result.stderr
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        b"KEEP"
    );
}
