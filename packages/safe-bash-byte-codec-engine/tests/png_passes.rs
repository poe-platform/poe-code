use safe_bash_byte_codec_engine::png::passes;

#[test]
fn png_pass_layouts() {
    for line in include_str!("fixtures/png-passes.txt").lines().filter(|line| !line.starts_with('#')) {
        let mut fields = line.split(';').map(|field| field.split_whitespace().map(|n| n.parse::<u32>().unwrap()).collect::<Vec<_>>());
        let header = fields.next().unwrap();
        let actual = passes(header[0], header[1], header[2] != 0)
            .map(|p| vec![p.x, p.y, p.dx, p.dy, p.width, p.height]).collect::<Vec<_>>();
        assert_eq!(actual, fields.collect::<Vec<_>>(), "{line}");
    }
}

#[test]
fn small_passes_cover_each_pixel_once() {
    for width in 0..20 {
        for height in 0..20 {
            let mut covered = vec![0; (width * height) as usize];
            for pass in passes(width, height, true) {
                for y in 0..pass.height {
                    for x in 0..pass.width {
                        covered[((pass.y + y * pass.dy) * width + pass.x + x * pass.dx) as usize] += 1;
                    }
                }
            }
            assert!(covered.iter().all(|&count| count == 1), "{width}x{height}");
        }
    }
}
