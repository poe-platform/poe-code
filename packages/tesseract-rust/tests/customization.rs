use poe_tesseract::cli::{Action, parse_tesseract};

#[test]
fn tesseract_accepts_recognition_customization() {
    for flags in [
        vec!["-c", "tessedit_char_whitelist=0123456789"],
        vec!["--oem", "3"],
        vec!["--user-words", "words.txt"],
        vec!["--user-patterns", "patterns.txt"],
        vec!["settings"],
    ] {
        let args: Vec<String> = ["scan.png", "stdout"]
            .into_iter()
            .chain(flags)
            .map(str::to_owned)
            .collect();
        assert!(
            matches!(parse_tesseract(&args), Ok(Action::Recognize(_))),
            "{args:?}"
        );
    }
}
