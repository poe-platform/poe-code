use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Two uncompressed 8x6 pages from an independently produced TIFF: red, then blue.
const PACKET: &[u8] = &[
    73, 73, 42, 0, 8, 0, 0, 0, 10, 0, 0, 1, 4, 0, 1, 0, 0, 0, 8, 0, 0, 0, 1, 1, 4, 0, 1, 0, 0, 0,
    6, 0, 0, 0, 2, 1, 3, 0, 3, 0, 0, 0, 134, 0, 0, 0, 3, 1, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 6, 1, 3,
    0, 1, 0, 0, 0, 2, 0, 0, 0, 17, 1, 4, 0, 1, 0, 0, 0, 140, 0, 0, 0, 21, 1, 3, 0, 1, 0, 0, 0, 3,
    0, 0, 0, 22, 1, 4, 0, 1, 0, 0, 0, 6, 0, 0, 0, 23, 1, 4, 0, 1, 0, 0, 0, 144, 0, 0, 0, 28, 1, 3,
    0, 1, 0, 0, 0, 1, 0, 0, 0, 40, 1, 0, 0, 8, 0, 8, 0, 8, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255,
    0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0,
    0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255,
    0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0,
    0, 255, 0, 0, 0, 0, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 10, 0, 0, 1, 4, 0, 1, 0, 0, 0, 8, 0, 0, 0,
    1, 1, 4, 0, 1, 0, 0, 0, 6, 0, 0, 0, 2, 1, 3, 0, 3, 0, 0, 0, 166, 1, 0, 0, 3, 1, 3, 0, 1, 0, 0,
    0, 1, 0, 0, 0, 6, 1, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0, 17, 1, 4, 0, 1, 0, 0, 0, 172, 1, 0, 0, 21,
    1, 3, 0, 1, 0, 0, 0, 3, 0, 0, 0, 22, 1, 4, 0, 1, 0, 0, 0, 6, 0, 0, 0, 23, 1, 4, 0, 1, 0, 0, 0,
    144, 0, 0, 0, 28, 1, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 8, 0, 8, 0, 8, 0, 0, 0, 255, 0,
    0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255,
    0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0,
    0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255,
    0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0,
];

#[test]
fn magick_tiff_pages_preserve_selection_and_sequence() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/packet.tif",
        PACKET,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    for (input, colors) in [
        ("packet.tif[1]", vec![[0, 0, 255]]),
        ("packet.tif[0]", vec![[255, 0, 0]]),
        ("packet.tif[-1]", vec![[0, 0, 255]]),
        (
            "packet.tif[1,0,1]",
            vec![[0, 0, 255], [255, 0, 0], [0, 0, 255]],
        ),
        ("packet.tif[0-1]", vec![[255, 0, 0], [0, 0, 255]]),
        ("packet.tif", vec![[255, 0, 0], [0, 0, 255]]),
    ] {
        let result = shell
            .exec(&format!("magick '{input}' -depth 8 rgb:out.rgb"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let expected: Vec<u8> = colors.iter().flat_map(|color| color.repeat(48)).collect();
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.rgb", &Default::default())).unwrap(),
            expected,
            "{input}"
        );
    }
    for command in [
        "magick 'packet.tif[1]' page.png",
        "magick page.png -depth 8 rgb:out.rgb",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.rgb", &Default::default())).unwrap(),
        [0, 0, 255].repeat(48)
    );
    for command in [
        "magick packet.tif pages.gif",
        "magick 'pages.gif[0-1]' -depth 8 rgb:out.rgb",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.rgb", &Default::default())).unwrap(),
        [[255, 0, 0].repeat(48), [0, 0, 255].repeat(48)].concat()
    );
}

#[test]
fn magick_tiff_rejects_broken_directory_chains() {
    for next in [8u32, 1, u32::MAX] {
        let mut bytes = PACKET.to_vec();
        let directory = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let count =
            u16::from_le_bytes(bytes[directory..directory + 2].try_into().unwrap()) as usize;
        let link = directory + 2 + count * 12;
        bytes[link..link + 4].copy_from_slice(&next.to_le_bytes());
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/broken.tif",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
        let result = shell.exec("magick /broken.tif /out.png").unwrap();
        assert_ne!(result.exit_code, 0, "{next}: {result:?}");
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err()
        );
    }
}
