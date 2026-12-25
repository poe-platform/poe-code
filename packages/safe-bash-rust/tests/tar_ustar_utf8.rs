use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ustar_utf8_names_fit_encoded_name_and_prefix_fields() {
    // GNU tar 1.35 accepts UTF-8 bytes in USTAR, including completely full fields.
    for (prefix, name) in [
        (String::new(), "ascii.txt".into()),
        (String::new(), "文.txt".into()),
        (String::new(), "é".repeat(50)),
        (format!("{}é", "文".repeat(51)), "é".repeat(50)),
        (format!("{}/文", "é".repeat(75)), "a".repeat(98)),
    ] {
        let path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        if !prefix.is_empty() {
            assert_eq!(
                shell
                    .exec(&format!("mkdir -p '{prefix}'"))
                    .unwrap()
                    .exit_code,
                0
            );
        }
        let result = shell.exec(&format!(
            "printf data > '{path}' && tar -cf a.tar -b1 --format=ustar --mtime=@1 --numeric-owner --owner=0 --group=0 '{path}'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{path}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let archive =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
        assert_eq!(archive.len(), 2048);
        assert_eq!(archive[156], b'0');
        assert_eq!(&archive[257..265], b"ustar\x0000");
        assert_eq!(&archive[..name.len()], name.as_bytes());
        assert!(archive[name.len()..100].iter().all(|&b| b == 0));
        assert_eq!(&archive[345..345 + prefix.len()], prefix.as_bytes());
        assert!(archive[345 + prefix.len()..500].iter().all(|&b| b == 0));
        let result = shell.exec(&format!(
            "tar -tf a.tar && mkdir restored && tar -xf a.tar -C restored && cat 'restored/{path}'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("{path}\ndata"));
        assert!(!result.used_typescript_bridge);
    }
}
