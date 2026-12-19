use super::*;
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn fixture(rotation: u8, axis: u8, indices: &[u16], wide: bool, padding: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    atom(&mut bytes, b"ftyp", |b| b.extend(b"avif\0\0\0\0avif"));
    atom(&mut bytes, b"meta", |b| {
        b.extend([0; 4]);
        atom(b, b"pitm", |b| b.extend([0, 0, 0, 0, 0, 1]));
        atom(b, b"iprp", |b| {
            atom(b, b"ipco", |b| {
                atom(b, b"ispe", |b| {
                    b.extend([0; 4]);
                    b.extend(3u32.to_be_bytes());
                    b.extend(2u32.to_be_bytes());
                });
                atom(b, b"irot", |b| b.push(rotation));
                atom(b, b"imir", |b| b.push(axis));
                for _ in 0..padding {
                    atom(b, b"zzzz", |b| b.extend([0; 32]));
                }
                // Neither a larger secondary image nor its rotation belongs to the primary.
                atom(b, b"ispe", |b| {
                    b.extend([0; 4]);
                    b.extend(900u32.to_be_bytes());
                    b.extend(800u32.to_be_bytes());
                });
                atom(b, b"irot", |b| b.push(1));
            });
            atom(b, b"ipma", |b| {
                b.extend([u8::from(wide), 0, 0, u8::from(wide)]);
                b.extend(2u32.to_be_bytes());
                for (id, associations) in [(1u32, indices), (2, &[2, 3][..])] {
                    if wide {
                        b.extend(id.to_be_bytes());
                    } else {
                        b.extend((id as u16).to_be_bytes());
                    }
                    b.push(associations.len() as u8);
                    for &index in associations {
                        if wide {
                            b.extend((index | 0x8000).to_be_bytes());
                        } else {
                            b.push(index as u8 | 0x80);
                        }
                    }
                }
            });
        });
    });
    bytes
}

fn identify(bytes: &[u8], expected: &str) {
    let (mut shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().clone();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.avif",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    for command in ["identify", "magick identify"] {
        for ping in ["-ping", ""] {
            let result = shell
                .exec(&format!(
                    "{command} {ping} -format '%w %h %[orientation]\\n' /input.avif"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "{command} {ping}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/input.avif",
            &Default::default()
        ))
        .unwrap(),
        bytes
    );
}

#[test]
fn original_avif_uses_display_geometry_without_decoding() {
    // Pillow fixture; ImageMagick 7.1.2-37 reports 640 427 TopLeft.
    let bytes = include_bytes!(
        "../../../safe-bash-command-imagemagick/src/fixtures/image-ast/avif/rot1mir1.avif"
    );
    identify(bytes, "640 427 TopLeft\n");
    let raw = header(bytes);
    assert_eq!(
        (raw.width, raw.height, raw.orientation),
        (427, 640, Some(7))
    );
    assert!(decode(bytes, 4 << 20).is_err());
}

#[test]
fn primary_transforms_compose_in_association_order() {
    for (axis, rotate_mirror, mirror_rotate) in [
        (0, [4, 5, 2, 7], [4, 7, 2, 5]),
        (1, [2, 7, 4, 5], [2, 5, 4, 7]),
    ] {
        for rotation in 0..4 {
            for (indices, expected) in [
                (vec![1, 2, 3], rotate_mirror[rotation as usize]),
                (vec![1, 3, 2], mirror_rotate[rotation as usize]),
                (vec![1, 2], [1, 8, 3, 6][rotation as usize]),
                (vec![1, 3], if axis == 0 { 4 } else { 2 }),
                (vec![1, 2, 2], [1, 3, 1, 3][rotation as usize]),
            ] {
                let bytes = fixture(rotation, axis, &indices, false, 0);
                let raw = header(&bytes);
                assert_eq!((raw.width, raw.height), (3, 2));
                assert_eq!(
                    raw.orientation,
                    Some(expected),
                    "rotation={rotation} axis={axis} indices={indices:?}"
                );
                identify(
                    &bytes,
                    if expected >= 5 {
                        "2 3 TopLeft\n"
                    } else {
                        "3 2 TopLeft\n"
                    },
                );
            }
        }
    }
}

#[test]
fn primary_selection_ignores_unassociated_properties_and_out_of_range_indices() {
    for (indices, expected) in [(vec![1], None), (vec![0, 300, 1, 3, 2, 32767], Some(7))] {
        let bytes = fixture(1, 0, &indices, true, 1000);
        let raw = header(&bytes);
        assert_eq!((raw.width, raw.height, raw.orientation), (3, 2, expected));
        identify(
            &bytes,
            if expected.is_some() {
                "2 3 TopLeft\n"
            } else {
                "3 2 TopLeft\n"
            },
        );
    }
}

#[test]
fn traversal_retains_only_selected_properties_and_handles_the_maximum_association_count() {
    let mut indices = vec![2; 255];
    indices[0] = 1;
    let bytes = fixture(1, 0, &indices, false, 1000);
    assert_eq!(header(&bytes).orientation, Some(3));
    identify(&bytes, "3 2 TopLeft\n");

    // A wide association can select a transform beyond the irrelevant properties.
    let bytes = fixture(0, 0, &[1, 1005], true, 1000);
    assert_eq!(header(&bytes).orientation, Some(8));
    identify(&bytes, "2 3 TopLeft\n");
}

#[test]
fn associated_transforms_take_precedence_over_exif() {
    let image = Raster {
        page: Default::default(),
        quantum: None, properties: Default::default(),
        resolution: Default::default(),
        width: 3,
        height: 2,
        alpha: false,
        gray: false,
        density: 72,
        orientation: Some(6),
        pixels: vec![[1, 2, 3, 255]; 6],
    };
    let mut bytes = encode(&image, "avif", 72, 4096).unwrap();
    let rotation = bytes.windows(4).position(|v| v == b"irot").unwrap() + 4;
    bytes[rotation] = 0;
    assert_eq!(header(&bytes).orientation, Some(1));
    assert_eq!(decode(&bytes, 4096).unwrap().pixels, image.pixels);
    identify(&bytes, "3 2 TopLeft\n");
}

#[test]
fn malformed_properties_and_associations_stay_within_their_boxes() {
    let original = fixture(1, 0, &[1, 2, 3], false, 0);
    for kind in [b"meta", b"iprp", b"ipco", b"ipma", b"irot", b"imir"] {
        let at = original.windows(4).position(|v| v == kind).unwrap() - 4;
        for size in [0u32, 1, 7, u32::MAX] {
            let mut bytes = original.clone();
            bytes[at..at + 4].copy_from_slice(&size.to_be_bytes());
            let raw = header(&bytes);
            assert!(raw.orientation.is_none_or(|o| (1..=8).contains(&o)));
        }
    }
    // An incomplete transform must not borrow a value from the following box.
    for (kind, expected) in [(b"irot", None), (b"imir", Some(8))] {
        let at = original.windows(4).position(|v| v == kind).unwrap() - 4;
        let mut bytes = original.clone();
        bytes[at..at + 4].copy_from_slice(&7u32.to_be_bytes());
        assert_eq!(header(&bytes).orientation, expected);
    }
    for end in 0..original.len() {
        let raw = header(&original[..end]);
        assert!(raw.orientation.is_none_or(|o| (1..=8).contains(&o)));
    }
}
