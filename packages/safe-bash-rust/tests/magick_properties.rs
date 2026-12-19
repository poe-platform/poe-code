use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

#[test]
fn set_properties_survive_png_encoding_without_changing_pixels() {
    let original = b"P6\n3 2\n255\n\xff\0\0\0\xff\0\0\0\xff\xff\xff\0\0\xff\xff\xff\0\xff";
    for (options, expected) in [
        ("-set comment audit", "audit"),
        ("-set comment old -set comment replacement", "replacement"),
        ("-set comment old +set comment", ""),
        ("-set comment old -set comment ''", ""),
        ("+set comment", ""),
        ("-set comment '-resize'", "-resize"),
        ("-set comment '-help'", "-help"),
        ("-set comment '-version'", "-version"),
        ("-set comment '-list'", "-list"),
        ("-set comment '-composite'", "-composite"),
        ("-set comment 'café 🦀'", "café 🦀"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/grid.ppm",
            original,
            &Default::default(),
        ))
        .unwrap();
        let command = format!("magick /grid.ppm {options} /out.png");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let encoded =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
        let image = png::decode(&encoded, 1 << 20).unwrap();
        assert_eq!((image.width, image.height), (3, 2));
        assert_eq!(
            image
                .pixels
                .iter()
                .flat_map(|p| p[..3].iter().copied())
                .collect::<Vec<_>>(),
            &original[11..]
        );
        let info = shell
            .exec("identify -format '%[comment]' /out.png")
            .unwrap();
        assert_eq!(info.exit_code, 0, "{}", info.stderr);
        assert_eq!(info.stdout, expected, "{command}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/grid.ppm",
                &Default::default()
            ))
            .unwrap(),
            original
        );
    }
}

#[test]
fn properties_follow_each_image_and_survive_reencoding() {
    let (mut shell, _) = Shell::with_memory_fs();
    for command in [
        "magick -size 3x2 xc:red -set comment first -set label retained /first.png",
        "magick /first.png -flop /roundtrip.png",
        "magick /roundtrip.png -set comment replaced xc:blue +adjoin /scene.png",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    }
    let result = shell.exec("identify -format '%[comment]|%[label];' /first.png /roundtrip.png /scene-0.png /scene-1.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "first|retained;first|retained;replaced|retained;|;"
    );
    let result = shell
        .exec("magick /roundtrip.png +set comment /removed.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell
        .exec("identify -format '%[comment]|%[label]' /removed.png")
        .unwrap();
    assert_eq!(result.stdout, "|retained");
}

#[test]
fn missing_set_operands_do_not_publish_an_image() {
    for options in ["-set", "-set comment", "+set"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("magick xc:red {options} /out.png"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}");
        assert!(
            result.stderr.contains("missing argument"),
            "{}",
            result.stderr
        );
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err()
        );
    }
}

#[test]
fn existing_png_text_properties_are_replaced_and_removed() {
    let source = png::encode(1, 1, &[19, 31, 47, 255]).unwrap();
    let mut original = source[..33].to_vec();
    for text in [b"Comment\0original".as_slice(), b"label\0keep"] {
        original.extend((text.len() as u32).to_be_bytes());
        let start = original.len();
        original.extend(b"tEXt");
        original.extend(text);
        original.extend(png::crc32(&original[start..]).to_be_bytes());
    }
    original.extend(&source[33..]);
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/original.png",
        &original,
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        (
            "identify -format '%[comment]|%[label]' /original.png",
            "original|keep",
        ),
        ("magick /original.png -set comment changed /changed.png", ""),
        (
            "identify -format '%[comment]|%[label]' /changed.png",
            "changed|keep",
        ),
        ("magick /changed.png +set comment /removed.png", ""),
        (
            "identify -format '%[comment]|%[label]' /removed.png",
            "|keep",
        ),
        (
            "magick /removed.png -set comment '-set' -format '%[comment]' info:",
            "-set",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{command}");
    }
    let removed = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/removed.png",
        &Default::default(),
    ))
    .unwrap();
    let mut chunks = &removed[8..];
    let mut properties = Vec::new();
    while chunks.len() >= 12 {
        let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        assert_eq!(
            png::crc32(&chunks[4..8 + len]),
            u32::from_be_bytes(chunks[8 + len..12 + len].try_into().unwrap())
        );
        if &chunks[4..8] == b"iTXt" {
            properties.push(chunks[8..8 + len].to_vec());
        }
        chunks = &chunks[len + 12..];
    }
    assert_eq!(properties, vec![b"label\0\0\0\0\0keep".to_vec()]);
    assert_eq!(
        png::decode(&removed, 1024).unwrap().pixels,
        [[19, 31, 47, 255]]
    );
}

#[test]
fn compressed_png_properties_survive_edits() {
    for (kind, header, value, expected) in [
        (
            b"zTXt",
            b"label\0\0".as_slice(),
            b"caf\xe9".as_slice(),
            "café",
        ),
        (
            b"iTXt",
            b"label\0\x01\0en\0Label\0".as_slice(),
            "crab 🦀".as_bytes(),
            "crab 🦀",
        ),
    ] {
        let source = png::encode(1, 1, &[19, 31, 47, 255]).unwrap();
        let mut payload = header.to_vec();
        payload.extend(png::deflate(value));
        let mut original = source[..33].to_vec();
        original.extend((payload.len() as u32).to_be_bytes());
        let start = original.len();
        original.extend(kind);
        original.extend(payload);
        original.extend(png::crc32(&original[start..]).to_be_bytes());
        original.extend(&source[33..]);
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/original.png",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("magick /original.png -set comment added /out.png")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell
            .exec("identify -format '%[label]|%[comment]' /out.png")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}|added"));
    }
}
