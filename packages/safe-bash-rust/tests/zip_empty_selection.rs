use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};

#[test]
fn include_filters_create_empty_archives_without_replacing_existing_archives() {
    for existing in [false, true] {
        for mode in ["", "-u", "-f"] {
            for filter in ["-i absent", "-x '*'"] {
                let (mut shell, fs) = Shell::with_memory_fs();
                assert_eq!(shell.exec("printf payload > /file").unwrap().exit_code, 0);
                let before = if existing {
                    assert_eq!(shell.exec("zip -q /out.zip /file").unwrap().exit_code, 0);
                    Some(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/out.zip",
                            &Default::default(),
                        ))
                        .unwrap(),
                    )
                } else {
                    None
                };
                let script = format!("zip -q {mode} /out.zip /file {filter}");
                let result = shell.exec(&script).unwrap();
                let creates_empty = !existing && filter.starts_with("-i");
                assert_eq!(
                    result.exit_code,
                    if creates_empty { 0 } else { 12 },
                    "{script}: {result:?}"
                );
                assert!(!result.used_typescript_bridge);
                if let Some(before) = before {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/out.zip",
                            &Default::default()
                        ))
                        .unwrap(),
                        before
                    );
                } else if creates_empty {
                    let archive = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/out.zip",
                        &Default::default(),
                    ))
                    .unwrap();
                    assert_eq!(archive, [b"PK\x05\x06".as_slice(), &[0; 18]].concat());
                } else {
                    assert_eq!(shell.exec("test ! -e /out.zip").unwrap().exit_code, 0);
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/file", &Default::default()))
                        .unwrap(),
                    b"payload"
                );
            }
        }
    }
}
