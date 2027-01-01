use svg_renderer_rust::font::Font;
use svg_renderer_rust::{
    font::select_face,
    raster::{Options, render},
};

#[test]
fn font_names_and_style_flags_come_from_the_supplied_bytes() {
    let font = Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap();
    assert_eq!(font.family_name(), Some("TestTTF"));
    assert!(!font.is_bold());
    assert!(!font.is_italic());
}

#[test]
fn authored_family_controls_measurement_and_glyph_rendering() {
    let original = include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf");
    let mut alternate = original.to_vec();
    for (old, new) in [
        (b"TestTTF".as_slice(), b"AltFace".as_slice()),
        (
            b"\0T\0e\0s\0t\0T\0T\0F".as_slice(),
            b"\0A\0l\0t\0F\0a\0c\0e".as_slice(),
        ),
    ] {
        for at in 0..alternate.len() - old.len() {
            if &alternate[at..at + old.len()] == old {
                alternate[at..at + old.len()].copy_from_slice(new);
            }
        }
    }
    let count = u16::from_be_bytes([alternate[4], alternate[5]]) as usize;
    let table = (0..count)
        .map(|i| 12 + i * 16)
        .find(|&at| &alternate[at..at + 4] == b"hmtx")
        .unwrap();
    let at = u32::from_be_bytes(alternate[table + 8..table + 12].try_into().unwrap()) as usize;
    alternate[at + 4..at + 6].copy_from_slice(&1000u16.to_be_bytes());
    let fonts = [Font::new(original).unwrap(), Font::new(&alternate).unwrap()];
    assert_eq!(select_face(&fonts, "AltFace", false, false, 'A' as u32), 1);
    let svg = "<svg width='80' height='40'><text x='50' y='25' font-size='20' text-anchor='end' font-family='AltFace'>AB</text></svg>";
    let chosen = render(
        svg,
        Options {
            fonts: &fonts,
            ..Options::default()
        },
    )
    .unwrap();
    let expected = render(
        svg,
        Options {
            fonts: &fonts[1..],
            ..Options::default()
        },
    )
    .unwrap();
    assert!(chosen.rgba == expected.rgba);
}
