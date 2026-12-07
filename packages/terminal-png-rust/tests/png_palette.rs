use terminal_png_rust::png;

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    out.extend_from_slice(&png::crc32(&out[start..]).to_be_bytes());
}

fn header(width: usize, height: usize, depth: u8, color: u8, interlace: bool) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = [0; 13];
    ihdr[..4].copy_from_slice(&(width as u32).to_be_bytes());
    ihdr[4..8].copy_from_slice(&(height as u32).to_be_bytes());
    ihdr[8..].copy_from_slice(&[depth, color, 0, 0, u8::from(interlace)]);
    chunk(&mut out, b"IHDR", &ihdr);
    out
}

#[test]
fn indexed_palettes_must_be_complete_and_bounded() {
    for depth in [1, 2, 4, 8] {
        for palette in [
            None,
            Some(vec![]),
            Some(vec![1, 2]),
            Some(vec![1, 2, 3, 4]),
            Some(vec![0; 3 * 257]),
        ] {
            let mut bytes = header(1, 1, depth, 3, false);
            if let Some(palette) = palette {
                chunk(&mut bytes, b"PLTE", &palette);
            }
            chunk(&mut bytes, b"IDAT", &png::deflate(&[0, 0]));
            chunk(&mut bytes, b"IEND", &[]);
            assert!(
                png::decode(&bytes, 4096).is_err(),
                "invalid palette at depth {depth}"
            );
            assert!(terminal_png_rust::image_header::Png::read(&bytes, |_| Ok(())).is_err());
        }
    }
}

#[test]
fn indexed_palette_must_precede_all_image_data_and_appear_once() {
    for late in [false, true] {
        let mut bytes = header(1, 1, 1, 3, false);
        chunk(
            &mut bytes,
            if late { b"IDAT" } else { b"PLTE" },
            if late { &[] } else { &[1, 2, 3] },
        );
        chunk(&mut bytes, b"PLTE", &[4, 5, 6]);
        chunk(&mut bytes, b"IDAT", &png::deflate(&[0, 0]));
        chunk(&mut bytes, b"IEND", &[]);
        assert!(png::decode(&bytes, 4096).is_err());
        assert!(terminal_png_rust::image_header::Png::read(&bytes, |_| Ok(())).is_err());
    }
}

#[test]
fn indexed_pixels_cannot_refer_to_missing_palette_entries() {
    for depth in [1, 2, 4, 8] {
        let mut bytes = header(1, 1, depth, 3, false);
        chunk(&mut bytes, b"PLTE", &[10, 20, 30]);
        chunk(&mut bytes, b"IDAT", &png::deflate(&[0, 1 << (8 - depth)]));
        chunk(&mut bytes, b"IEND", &[]);
        assert_eq!(
            png::decode(&bytes, 4096).err(),
            Some("PNG invalid colormap index")
        );
    }
}

#[test]
fn packed_and_interlaced_palettes_preserve_transparency_and_padding() {
    for depth in [1u8, 2, 4, 8] {
        for interlace in [false, true] {
            for (width, height) in [(1, 1), (3, 2), (17, 19)] {
                for entries in [1, 1usize << depth] {
                    let palette: Vec<u8> = (0..entries)
                        .flat_map(|i| [i as u8, (i * 71) as u8, (i * 131) as u8])
                        .collect();
                    let alpha = &([0u8, 128, 255])[..entries.min(3)];
                    let mut bytes = header(width, height, depth, 3, interlace);
                    chunk(&mut bytes, b"PLTE", &palette);
                    chunk(&mut bytes, b"tRNS", alpha);
                    let passes = if interlace {
                        &[
                            (0, 0, 8, 8),
                            (4, 0, 8, 8),
                            (0, 4, 4, 8),
                            (2, 0, 4, 4),
                            (0, 2, 2, 4),
                            (1, 0, 2, 2),
                            (0, 1, 1, 2),
                        ][..]
                    } else {
                        &[(0, 0, 1, 1)][..]
                    };
                    let mut raw = Vec::new();
                    for &(x0, y0, dx, dy) in passes {
                        if width <= x0 || height <= y0 {
                            continue;
                        }
                        for y in (y0..height).step_by(dy) {
                            raw.push(0);
                            let mut row = vec![
                                255u8;
                                ((width - x0).div_ceil(dx) * usize::from(depth))
                                    .div_ceil(8)
                            ];
                            for (column, x) in (x0..width).step_by(dx).enumerate() {
                                let bit = column * usize::from(depth);
                                let shift = 8 - usize::from(depth) - bit % 8;
                                let mask = ((1u16 << depth) - 1) as u8;
                                row[bit / 8] = (row[bit / 8] & !(mask << shift))
                                    | (((y * width + x) % entries) as u8) << shift;
                            }
                            raw.extend(row);
                        }
                    }
                    chunk(&mut bytes, b"IDAT", &png::deflate(&raw));
                    chunk(&mut bytes, b"IEND", &[]);
                    let decoded = png::decode(&bytes, 65536).unwrap();
                    assert_eq!((decoded.width, decoded.height), (width, height));
                    for (i, pixel) in decoded.pixels.iter().enumerate() {
                        let index = i % entries;
                        assert_eq!(
                            *pixel,
                            [
                                palette[index * 3],
                                palette[index * 3 + 1],
                                palette[index * 3 + 2],
                                *alpha.get(index).unwrap_or(&255)
                            ]
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn truecolor_optional_palettes_do_not_replace_color_samples() {
    for color in [2, 6] {
        for depth in [8, 16] {
            let mut bytes = header(1, 1, depth, color, false);
            chunk(&mut bytes, b"PLTE", &[200, 100, 50]);
            let channels = if color == 2 { 3 } else { 4 };
            let mut raw = vec![0];
            for value in [10, 20, 30, 128].into_iter().take(channels) {
                raw.push(value);
                if depth == 16 {
                    raw.push(value);
                }
            }
            chunk(&mut bytes, b"IDAT", &png::deflate(&raw));
            chunk(&mut bytes, b"IEND", &[]);
            assert_eq!(
                png::decode(&bytes, 4096).unwrap().pixels,
                [[10, 20, 30, if color == 2 { 255 } else { 128 }]]
            );
        }
    }
}

#[test]
fn unused_palette_entries_are_compatible_with_libpng() {
    let palette: Vec<u8> = (0..256)
        .flat_map(|i| [i as u8, (i * 71) as u8, (i * 131) as u8])
        .collect();
    for depth in [1, 2, 4] {
        let index = (1usize << depth) - 1;
        let mut bytes = header(1, 1, depth, 3, false);
        chunk(&mut bytes, b"PLTE", &palette);
        chunk(
            &mut bytes,
            b"IDAT",
            &png::deflate(&[0, (index as u8) << (8 - depth)]),
        );
        chunk(&mut bytes, b"IEND", &[]);
        assert_eq!(
            png::decode(&bytes, 4096).unwrap().pixels,
            [[
                palette[index * 3],
                palette[index * 3 + 1],
                palette[index * 3 + 2],
                255
            ]]
        );
    }
}
