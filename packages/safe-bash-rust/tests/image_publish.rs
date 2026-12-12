use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn image_publication_preserves_canvas_and_cropped_pixels() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("magick -size 512x512 'xc:#1155aaff' /output.tiff")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let encoded = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.tiff",
        &Default::default(),
    ))
    .unwrap();
    let decoded = terminal_png_rust::tiff::Tiff::parse(&encoded, 8 << 20)
        .unwrap()
        .decode()
        .unwrap();
    assert_eq!((decoded.width, decoded.height), (512, 512));
    assert!(decoded.pixels.iter().all(|p| *p == [17, 85, 170, 255]));

    let mut pixels = vec![0; 512 * 512 * 4];
    let mut seed = 12345u32;
    for byte in &mut pixels {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let source = terminal_png_rust::png::encode(512, 512, &pixels).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.png",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("magick /input.png -crop 511x511+1+1 +repage /crop.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/crop.png",
        &Default::default(),
    ))
    .unwrap();
    let decoded = terminal_png_rust::png::decode(&output, 8 << 20).unwrap();
    assert_eq!((decoded.width, decoded.height), (511, 511));
    for y in 0..511 {
        assert_eq!(
            &decoded.pixels.as_flattened()[y * 511 * 4..(y + 1) * 511 * 4],
            &pixels[((y + 1) * 512 + 1) * 4..((y + 2) * 512) * 4]
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.png",
            &Default::default()
        ))
        .unwrap(),
        source
    );
}
