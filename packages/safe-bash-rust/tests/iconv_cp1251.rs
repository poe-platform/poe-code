use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn iconv_cp1251_maps_every_defined_byte_and_lists_aliases() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes: Vec<u8> = (0..=255).filter(|byte| *byte != 0x98).collect();
    // Windows-1251 preserves ASCII; byte 98 is undefined.
    let expected = (0..=0x7f).map(char::from).collect::<String>()
        + "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—™љ›њќћџ\u{a0}ЎўЈ¤Ґ¦§Ё©Є«¬\u{ad}®Ї°±Ііґµ¶·ё№є»јЅѕїАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя";
    for (path, contents) in [
        (b"/input".as_slice(), bytes.as_slice()),
        (b"/unicode", expected.as_bytes()),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            contents,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let listed = shell.exec("iconv -l").unwrap();
    for alias in ["CP1251", "WINDOWS-1251"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//")),
            "{listed:?}"
        );
        let result = shell
            .exec(&format!(
                "iconv -f {} -t UTF-8 input",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let result = shell
            .exec(&format!("iconv -f UTF-8 -t {alias} unicode"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), bytes);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
