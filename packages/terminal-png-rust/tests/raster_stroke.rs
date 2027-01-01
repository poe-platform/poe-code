use terminal_png_rust::raster::render;

#[test]
fn stroked_rectangle_keeps_its_outline_when_fill_is_none() {
    let image = render("<svg width='10' height='10'><rect x='2' y='2' width='6' height='6' fill='none' stroke='#ff0000' stroke-width='1'/></svg>").unwrap();
    let at = (20 * image.width as usize + 8) * 4;
    assert_eq!(&image.rgba[at..at + 4], &[255, 0, 0, 255]);
    let center = (20 * image.width as usize + 20) * 4;
    assert_eq!(&image.rgba[center..center + 4], &[0, 0, 0, 0]);
}
