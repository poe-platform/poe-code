// Recorded QPDF 12.4.3 case: replace the image, retaining page content and Info.
pub const INPUT: &[u8] = include_bytes!("qpdf-json-admission.pdf");

pub fn update(samples: &[u8]) -> String {
    let data = safe_bash_byte_codec_engine::base::base64_encode(samples);
    format!(
        concat!(
            "{{\"qpdf\":[{{\"jsonversion\":2,\"pdfversion\":\"1.4\"}},",
            "{{\"obj:5 0 R\":{{\"stream\":{{\"dict\":{{\"/Type\":\"/XObject\",",
            "\"/Subtype\":\"/Image\",\"/Width\":2048,\"/Height\":4096,",
            "\"/ColorSpace\":\"/DeviceGray\",\"/BitsPerComponent\":8,",
            "\"/Interpolate\":false,\"/Decode\":[0,1],",
            "\"/Intent\":\"/RelativeColorimetric\"}},\"data\":\"{}\"}}}}}}]}}\n"
        ),
        data
    )
}

pub fn samples() -> Vec<u8> {
    (0u64..262144)
        .flat_map(|i| {
            let mut block = *b"pdf-json270:\0\0\0\0\0\0\0\0";
            block[12..].copy_from_slice(&i.to_le_bytes());
            safe_bash_checksum_engine::sha256_bytes(&block)
        })
        .collect()
}
