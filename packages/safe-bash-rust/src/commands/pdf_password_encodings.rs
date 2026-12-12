// qpdf password repair uses its PDFDoc, WinAnsi and MacRoman mappings,
// including combining accents rather than the system charset mappings.
const PDF_LOW: &[u16] = &[0x2d8, 0x2c7, 0x2c6, 0x2d9, 0x2dd, 0x2db, 0x2da, 0x2dc];
const PDF: &[u16] = &[
    0xfffd, 0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x192, 0x2044, 0x2039, 0x203a, 0x2212,
    0x2030, 0x201e, 0x201c, 0x201d, 0x2018, 0x2019, 0x201a, 0x2122, 0xfb01, 0xfb02, 0x141, 0x152,
    0x160, 0x178, 0x17d, 0x131, 0x142, 0x153, 0x161, 0x17e, 0xfffd, 0x20ac,
];
const WIN: &[u16] = &[
    0x20ac, 0xfffd, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039,
    0x152, 0xfffd, 0x17d, 0xfffd, 0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
    0x303, 0x2122, 0x161, 0x203a, 0x153, 0xfffd, 0x17e, 0x178, 0xa0,
];
const MAC: &[u16] = &[
    0xc4, 0xc5, 0xc7, 0xc9, 0xd1, 0xd6, 0xdc, 0xe1, 0xe0, 0xe2, 0xe4, 0xe3, 0xe5, 0xe7, 0xe9, 0xe8,
    0xea, 0xeb, 0xed, 0xec, 0xee, 0xef, 0xf1, 0xf3, 0xf2, 0xf4, 0xf6, 0xf5, 0xfa, 0xf9, 0xfb, 0xfc,
    0x2020, 0xb0, 0xa2, 0xa3, 0xa7, 0x2022, 0xb6, 0xdf, 0xae, 0xa9, 0x2122, 0x301, 0x308, 0xfffd,
    0xc6, 0xd8, 0xfffd, 0xb1, 0xfffd, 0xfffd, 0xa5, 0x3bc, 0xfffd, 0xfffd, 0xfffd, 0xfffd, 0xfffd,
    0x1d43, 0x1d52, 0xfffd, 0xe6, 0xf8, 0xbf, 0xa1, 0xac, 0xfffd, 0x192, 0xfffd, 0xfffd, 0xab,
    0xbb, 0x2026, 0xfffd, 0xc0, 0xc3, 0xd5, 0x152, 0x153, 0x2013, 0x2014, 0x201c, 0x201d, 0x2018,
    0x2019, 0xf7, 0xfffd, 0xff, 0x178, 0x2044, 0xa4, 0x2039, 0x203a, 0xfb01, 0xfb02, 0x2021, 0xb7,
    0x201a, 0x201e, 0x2030, 0xc2, 0xca, 0xc1, 0xcb, 0xc8, 0xcd, 0xce, 0xcf, 0xcc, 0xd3, 0xd4,
    0xfffd, 0xd2, 0xda, 0xdb, 0xd9, 0x131, 0x2c6, 0x303, 0x304, 0x306, 0x307, 0x30a, 0x327, 0x30b,
    0x328, 0x2c7,
];

fn decode(bytes: &[u8], encoding: usize) -> String {
    bytes
        .iter()
        .map(|&b| {
            let c = match (encoding, b) {
                (0, 24..=31) => PDF_LOW[(b - 24) as usize],
                (0, 127..=160) => PDF[(b - 127) as usize],
                (0, 173) => 0xfffd,
                (1, 128..=160) => WIN[(b - 128) as usize],
                (2, 128..=255) => MAC[(b - 128) as usize],
                _ => b as u16,
            };
            char::from_u32(c as u32).unwrap()
        })
        .collect()
}

fn encode(text: &str, encoding: usize) -> Option<Vec<u8>> {
    if encoding == 0
        && ["þÿ", "ÿþ", "ï»¿"]
            .iter()
            .any(|prefix| text.starts_with(prefix))
    {
        return None;
    }
    text.chars()
        .map(|c| {
            let c = c as u32;
            if encoding == 0 && matches!(c, 24..=31 | 127 | 173) {
                return None;
            }
            if c < 128 || encoding != 2 && (161..256).contains(&c) {
                return Some(c as u8);
            }
            let scalar = u16::try_from(c).ok()?;
            match encoding {
                0 => PDF_LOW
                    .iter()
                    .position(|v| *v == scalar)
                    .map(|i| i as u8 + 24)
                    .or_else(|| {
                        PDF[1..]
                            .iter()
                            .position(|v| *v == scalar)
                            .map(|i| i as u8 + 128)
                    }),
                1 if scalar != 0xfffd => {
                    WIN.iter().position(|v| *v == scalar).map(|i| i as u8 + 128)
                }
                2 if scalar != 0xfffd => {
                    MAC.iter().position(|v| *v == scalar).map(|i| i as u8 + 128)
                }
                _ => None,
            }
        })
        .collect()
}

pub(in super::super) fn candidates(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut out = vec![bytes.to_vec()];
    if bytes.is_ascii() {
        return out;
    }
    let text = match bytes {
        [0xfe, 0xff, rest @ ..] => Some(String::from_utf16_lossy(
            &rest
                .as_chunks::<2>().0.iter()
                .map(|p| u16::from_be_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )),
        [0xff, 0xfe, rest @ ..] => Some(String::from_utf16_lossy(
            &rest
                .as_chunks::<2>().0.iter()
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )),
        _ => std::str::from_utf8(bytes).ok().map(str::to_owned),
    };
    if let Some(text) = text {
        out.extend((0..3).filter_map(|encoding| encode(&text, encoding)));
    } else {
        let decoded: Vec<_> = (0..3).map(|encoding| decode(bytes, encoding)).collect();
        out.extend(decoded.iter().map(|text| text.as_bytes().to_vec()));
        for (source, text) in decoded.iter().enumerate() {
            out.extend(
                (0..3)
                    .filter(|target| *target != source)
                    .filter_map(|target| encode(text, target)),
            );
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    out.retain(|candidate| seen.insert(candidate.clone()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairs_utf8_and_legacy_password_bytes_in_native_order() {
        assert_eq!(
            candidates("•".as_bytes()),
            vec![vec![0xe2, 0x80, 0xa2], vec![0x80], vec![0x95], vec![0xa5]]
        );
        assert_eq!(
            candidates(&[0x80]),
            vec![
                vec![0x80],
                "•".as_bytes().to_vec(),
                "€".as_bytes().to_vec(),
                "Ä".as_bytes().to_vec(),
                vec![0x95],
                vec![0xa5],
                vec![0xa0],
                vec![0xc4]
            ]
        );
        assert!(candidates("\u{303}".as_bytes()).contains(&vec![0x98]));
        assert!(candidates("\u{304}".as_bytes()).contains(&vec![0xf8]));
        assert!(candidates("�".as_bytes()).contains(&vec![0x9f]));
        assert_eq!(
            candidates(&[0xfe, 0xff, 0x20, 0xac]),
            vec![vec![0xfe, 0xff, 0x20, 0xac], vec![0xa0], vec![0x80]]
        );
        assert_eq!(candidates("雪".as_bytes()), vec!["雪".as_bytes().to_vec()]);
        assert_eq!(candidates(b"reader"), vec![b"reader".to_vec()]);
    }
}
