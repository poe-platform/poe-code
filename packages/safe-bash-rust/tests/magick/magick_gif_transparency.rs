use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_converts_gif_transparent_sentinels_without_a_palette_entry() {
    let bytes = include_bytes!(
        "../../../terminal-png-rust/tests/fixtures/gif/transparent-sentinel-local-disposal3.gif"
    );
    let expected = include_bytes!(
        "../../../terminal-png-rust/tests/fixtures/gif/transparent-sentinel-local-disposal3.rgba"
    );
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/animation.gif",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, reference) in [
        ("/animation.gif[0]", &expected[..12]),
        ("/animation.gif[1]", &expected[12..24]),
        ("/animation.gif[2]", &expected[24..]),
    ] {
        let result = shell
            .exec(&format!("magick '{input}' -depth 8 rgba:/out.rgba"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let rgba = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.rgba",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(rgba, reference, "{input}");
    }
    let result = shell.exec("magick '/animation.gif[1]' /out.png").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    let image = terminal_png_rust::png::decode(&png, 1 << 20).unwrap();
    assert_eq!((image.width, image.height), (3, 1));
    assert_eq!(image.pixels.as_flattened(), &expected[12..24]);
}
