// Baseline 4:4:4 JPEG (JFIF or Adobe CMYK), with the same quantization tables as image-ast.
use super::png_pixels::Raster;
pub(super) use terminal_png_rust::jpeg::{ZIGZAG, cosines};
const LUMA_QUANT: [u8; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
    92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_QUANT: [u8; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];
const DC_LUMA_NRCODES: [u8; 17] = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHROMA_NRCODES: [u8; 17] = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const AC_LUMA_NRCODES: [u8; 17] = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_LUMA_VALUES: [u8; 162] = [
    1, 2, 3, 0, 4, 17, 5, 18, 33, 49, 65, 6, 19, 81, 97, 7, 34, 113, 20, 50, 129, 145, 161, 8, 35,
    66, 177, 193, 21, 82, 209, 240, 36, 51, 98, 114, 130, 9, 10, 22, 23, 24, 25, 26, 37, 38, 39,
    40, 41, 42, 52, 53, 54, 55, 56, 57, 58, 67, 68, 69, 70, 71, 72, 73, 74, 83, 84, 85, 86, 87, 88,
    89, 90, 99, 100, 101, 102, 103, 104, 105, 106, 115, 116, 117, 118, 119, 120, 121, 122, 131,
    132, 133, 134, 135, 136, 137, 138, 146, 147, 148, 149, 150, 151, 152, 153, 154, 162, 163, 164,
    165, 166, 167, 168, 169, 170, 178, 179, 180, 181, 182, 183, 184, 185, 186, 194, 195, 196, 197,
    198, 199, 200, 201, 202, 210, 211, 212, 213, 214, 215, 216, 217, 218, 225, 226, 227, 228, 229,
    230, 231, 232, 233, 234, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250,
];
const AC_CHROMA_NRCODES: [u8; 17] = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
const AC_CHROMA_VALUES: [u8; 162] = [
    0, 1, 2, 3, 17, 4, 5, 33, 49, 6, 18, 65, 81, 7, 97, 113, 19, 34, 50, 129, 8, 20, 66, 145, 161,
    177, 193, 9, 35, 51, 82, 240, 21, 98, 114, 209, 10, 22, 36, 52, 225, 37, 241, 23, 24, 25, 26,
    38, 39, 40, 41, 42, 53, 54, 55, 56, 57, 58, 67, 68, 69, 70, 71, 72, 73, 74, 83, 84, 85, 86, 87,
    88, 89, 90, 99, 100, 101, 102, 103, 104, 105, 106, 115, 116, 117, 118, 119, 120, 121, 122, 130,
    131, 132, 133, 134, 135, 136, 137, 138, 146, 147, 148, 149, 150, 151, 152, 153, 154, 162, 163,
    164, 165, 166, 167, 168, 169, 170, 178, 179, 180, 181, 182, 183, 184, 185, 186, 194, 195, 196,
    197, 198, 199, 200, 201, 202, 210, 211, 212, 213, 214, 215, 216, 217, 218, 226, 227, 228, 229,
    230, 231, 232, 233, 234, 242, 243, 244, 245, 246, 247, 248, 249, 250,
];

type Table = [(u16, u8); 256];
struct Entropy {
    out: Vec<u8>,
    bits: u32,
    left: u8,
}
impl Entropy {
    fn write(&mut self, (code, len): (u16, u8)) {
        self.bits = (self.bits << len) | u32::from(code);
        self.left += len;
        while self.left >= 8 {
            self.left -= 8;
            let b = (self.bits >> self.left) as u8;
            self.out.push(b);
            if b == 255 {
                self.out.push(0);
            }
        }
    }
    fn value(&mut self, table: &Table, zeros: usize, v: i32) {
        let len = (32 - v.unsigned_abs().leading_zeros()) as u8;
        self.write(table[(zeros << 4) + len as usize]);
        let bits = if v < 0 { (1 << len) - 1 + v } else { v };
        self.write((bits as u16, len));
    }
    fn block(&mut self, values: [i32; 64], prev: &mut i32, dc: &Table, ac: &Table) {
        self.value(dc, 0, values[0] - *prev);
        *prev = values[0];
        let mut zeros = 0;
        for v in &values[1..] {
            if *v == 0 {
                zeros += 1;
                continue;
            }
            while zeros >= 16 {
                self.write(ac[0xf0]);
                zeros -= 16;
            }
            self.value(ac, zeros, *v);
            zeros = 0;
        }
        if zeros != 0 {
            self.write(ac[0]);
        }
    }
}

fn segment(out: &mut Vec<u8>, marker: u8, body: &[u8]) {
    out.extend_from_slice(&[255, marker]);
    out.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(body);
}

fn coefficients(
    block: &[f64; 64],
    cos: &[[f64; 8]; 8],
    quant: &[u8; 64],
    order: &[usize; 64],
) -> [i32; 64] {
    // A nonnumeric quality produces zero quantizers; JS stores the nonfinite
    // coefficients as zeros in its Int32Array.
    if quant[0] == 0 {
        return [0; 64];
    }
    let mut temp = [[0.; 8]; 8];
    for (row, src) in temp.iter_mut().zip(block.as_chunks::<8>().0.iter()) {
        for (v, c) in row.iter_mut().zip(cos) {
            *v = src.iter().zip(c).map(|(s, t)| s * t).sum::<f64>() * 0.5;
        }
    }
    std::array::from_fn(|i| {
        let p = order[i];
        let sum: f64 = temp
            .iter()
            .zip(cos[p / 8])
            .map(|(row, c)| row[p % 8] * c)
            .sum();
        let value = sum * 0.5 / f64::from(quant[i]);
        // Math.round rounds negative half-integers towards zero.
        (value.floor() + f64::from(value - value.floor() >= 0.5)) as i32
    })
}



pub(super) enum Input<'a> {
    Raster(&'a Raster, f64, u32),
    Page { width: usize, height: usize, pixels: &'a [[u8; 4]], quality: u8, dpi: [u16; 2], color: &'a str },
    Pdf {
        width: usize,
        height: usize,
        pixels: &'a [[u8; 4]],
    },
}

pub(super) fn encode(input: Input<'_>, limit: usize) -> Result<Vec<u8>, &'static str> {
    let pdf = matches!(input, Input::Pdf { .. });
    let gray = matches!(input, Input::Page { color: "gray", .. });
    let cmyk = matches!(input, Input::Page { color: "cmyk", .. });
    let components = if gray { 1 } else if cmyk { 4 } else { 3 };
    let (w, h, pixels, quality, density, orientation) = match input {
        Input::Raster(im, q, dpi) => (
            im.width,
            im.height,
            im.pixels.as_slice(),
            q,
            [dpi; 2],
            im.orientation,
        ),
        Input::Page { width, height, pixels, quality, dpi, .. } => (width, height, pixels, f64::from(quality), dpi.map(u32::from), None),
        Input::Pdf {
            width,
            height,
            pixels,
        } => (width, height, pixels, 90., [72; 2], None),
    };
    if w == 0 || h == 0 || w > 65535 || h > 65535 {
        return Err("JPEG dimensions exceed 16-bit frame fields");
    }
    let mut out = vec![255, 216];
    let mut jfif = *b"JFIF\0\x01\x01\x01\x00\x48\x00\x48\x00\x00";
    for (field, dpi) in jfif[8..12].as_chunks_mut::<2>().0.iter_mut().zip(density) {
        field.copy_from_slice(&(dpi.max(1) as u16).to_be_bytes());
    }
    segment(&mut out, 0xe0, &jfif);
    if cmyk {
        // Adobe transform 0: four inverted CMYK channels, without YCbCr conversion.
        segment(&mut out, 0xee, b"Adobe\0d\0\0\0\0\0");
    }
    if let Some(o) = orientation {
        let mut payload = b"Exif\0\0".to_vec();
        payload.extend_from_slice(&super::image_header::encode_exif(o, density[0]));
        segment(&mut out, 0xe1, &payload);
    }
    let q = quality.round().clamp(1., 100.);
    let scale = if q < 50. {
        (5000. / q).floor()
    } else {
        200. - 2. * q
    };
    let order = ZIGZAG;
    let quant = [LUMA_QUANT, CHROMA_QUANT].map(|base| {
        order.map(|p| {
            ((f64::from(base[p]) * scale + 50.) / 100.)
                .floor()
                .clamp(1., 255.) as u8
        })
    });
    let mut dqt = Vec::new();
    for (i, q) in quant[..if pdf || gray || cmyk { 1 } else { 2 }].iter().enumerate() {
        dqt.push(i as u8);
        dqt.extend_from_slice(q);
    }
    segment(&mut out, 0xdb, &dqt);
    let chroma_table = u8::from(!pdf && !cmyk);
    let sof = [
        8,
        (h >> 8) as u8,
        h as u8,
        (w >> 8) as u8,
        w as u8,
        components as u8,
        1,
        17,
        0,
        2,
        17,
        chroma_table,
        3,
        17,
        chroma_table,
        4,
        17,
        0,
    ];
    if !pdf {
        segment(&mut out, 0xc0, &sof[..6 + components * 3]);
    }
    let mut dht = Vec::new();
    let tables = [
        (0, &DC_LUMA_NRCODES, &DC_VALUES[..]),
        (16, &AC_LUMA_NRCODES, &AC_LUMA_VALUES[..]),
        (1, &DC_CHROMA_NRCODES, &DC_VALUES[..]),
        (17, &AC_CHROMA_NRCODES, &AC_CHROMA_VALUES[..]),
    ]
    .map(|(id, counts, values)| {
        if (!pdf && !gray && !cmyk) || id & 1 == 0 {
            dht.push(id);
            dht.extend_from_slice(&counts[1..]);
            dht.extend_from_slice(values);
        }
        let mut table = [(0, 0); 256];
        let mut code = 0u16;
        let mut symbols = values.iter();
        for (len, &count) in counts.iter().enumerate().skip(1) {
            for sym in symbols.by_ref().take(count as usize) {
                table[*sym as usize] = (code, len as u8);
                code += 1;
            }
            code <<= 1;
        }
        table
    });
    segment(&mut out, 0xc4, &dht);
    if pdf {
        segment(&mut out, 0xc0, &sof[..15]);
    }
    let selector = chroma_table * 17;
    let color_scan = [3, 1, 0, 2, selector, 3, selector, 0, 63, 0];
    segment(&mut out, 0xda, if gray { &[1, 1, 0, 0, 63, 0] } else if cmyk { &[4, 1, 0, 2, 0, 3, 0, 4, 0, 0, 63, 0] } else { &color_scan });
    let mut writer = Entropy {
        out,
        bits: 0,
        left: 0,
    };
    let cos = cosines();
    let mut prev = [0; 4];
    for by in (0..h).step_by(8) {
        for bx in (0..w).step_by(8) {
            let mut channels = [[0.; 64]; 4];
            for i in 0..64 {
                let [r, g, b, a] = pixels[(by + i / 8).min(h - 1) * w + (bx + i % 8).min(w - 1)];
                let a = if pdf { 1. } else { f64::from(a) / 255. };
                let [r, g, b] = [r, g, b].map(|c| f64::from(c) * a + 255. * (1. - a));
                if cmyk {
                    // Remove the shared black component before inverting the ink samples.
                    // Decode reconstructs RGB as (1 - ink) * (1 - black).
                    let white = r.max(g).max(b);
                    for (channel, value) in channels[..3].iter_mut().zip([r, g, b]) {
                        channel[i] = if white == 0. { 127. } else { value * 255. / white - 128. };
                    }
                    channels[3][i] = white - 128.;
                    continue;
                }
                channels[0][i] = 0.299 * r + 0.587 * g + 0.114 * b - 128.;
                channels[1][i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
                channels[2][i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
            }
            for (i, channel) in channels[..components].iter().enumerate() {
                let chroma = usize::from(i != 0 && !pdf && !cmyk);
                writer.block(
                    coefficients(channel, &cos, &quant[chroma], &order),
                    &mut prev[i],
                    &tables[chroma * 2],
                    &tables[chroma * 2 + 1],
                );
            }
            if writer.out.len() > limit {
                return Err("output byte limit exceeded");
            }
        }
    }
    if writer.left != 0 {
        let pad = 8 - writer.left;
        writer.write(((1 << pad) - 1, pad));
    }
    writer.out.extend_from_slice(&[255, 217]);
    Ok(writer.out)
}
