use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};
#[test]
fn winansi_punctuation_has_visible_contours() {
    let pdf = include_bytes!("../fixtures/pdf-winansi.pdf");
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    let args = ["-png", "-r", "144", "/input.pdf", "/page"].map(String::from);
    let result = try_run_archive_command(
        "pdftocairo",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = try_run_archive_command(
        "convert",
        &["/page-1.png", "/page.ppm"].map(String::from),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let ppm = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.ppm",
        &Default::default(),
    ))
    .unwrap();
    let pixels = ppm.strip_prefix(b"P6\n400 200\n255\n").unwrap();
    for (name, left, right) in [("em dash", 103, 126), ("euro", 134, 147)] {
        assert!(
            (90..109).any(|y| (left..right).any(|x| pixels[(y * 400 + x) * 3] < 100)),
            "{name} disappeared"
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &Default::default()
        ))
        .unwrap(),
        pdf
    );
}
