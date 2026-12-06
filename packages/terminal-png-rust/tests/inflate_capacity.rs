use terminal_png_rust::inflate::{deflate_member, inflate_raw_bounded};

#[test]
fn decoded_capacity_stays_within_the_output_limit() {
    for length in [0, 1, 7, 8, 9, 65535, 65536, 65537, 131073, 1049088] {
        let plain: Vec<u8> = (0..length).map(|i| (i % 251) as u8).collect();
        let compressed = terminal_png_rust::png::deflate(&plain);
        let (decoded, used) = inflate_raw_bounded(&compressed[2..], length).unwrap();
        assert_eq!(decoded, plain);
        assert_eq!(used + 6, compressed.len());
        assert!(
            decoded.capacity() <= length,
            "{length} bytes reserved {}",
            decoded.capacity()
        );
        let mut output = b"prefix".to_vec();
        let maximum = output.len() + length;
        assert_eq!(
            deflate_member(&compressed[2..], length, Some(&mut output)).unwrap(),
            used
        );
        assert_eq!(&output[..6], b"prefix");
        assert_eq!(&output[6..], plain);
        assert!(
            output.capacity() <= maximum,
            "{maximum} bytes reserved {}",
            output.capacity()
        );
    }
}

#[test]
fn stored_blocks_bound_growth_without_reserving_an_unused_limit() {
    let plain = vec![42; 131073];
    let mut compressed = Vec::new();
    for (index, block) in plain.chunks(65535).enumerate() {
        compressed.push(u8::from(index == 2));
        let len = block.len() as u16;
        compressed.extend_from_slice(&len.to_le_bytes());
        compressed.extend_from_slice(&(!len).to_le_bytes());
        compressed.extend_from_slice(block);
    }
    let (decoded, used) = inflate_raw_bounded(&compressed, plain.len()).unwrap();
    assert_eq!(decoded, plain);
    assert_eq!(used, compressed.len());
    assert!(
        decoded.capacity() <= plain.len(),
        "reserved {}",
        decoded.capacity()
    );
    let (decoded, _) = inflate_raw_bounded(&[0x73, 0x04, 0x00], usize::MAX).unwrap();
    assert_eq!(decoded, b"A");
    assert!(decoded.capacity() <= 8);
    assert!(inflate_raw_bounded(&compressed, plain.len() - 1).is_err());
}
