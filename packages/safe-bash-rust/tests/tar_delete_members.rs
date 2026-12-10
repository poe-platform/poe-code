use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(fs: &MemoryVfs) -> Shell {
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn tar_delete_preserves_distinct_member_names_and_contents() {
    for name in [
        "receipt.txt".to_owned(),
        format!("{}receipt.txt", "a".repeat(110)),
    ] {
        let fs = MemoryVfs::new();
        let mut sh = shell(&fs);
        let seed = sh.exec(&format!(
            "printf 'Archived receipt' > {name} && tar -cf accounts.tar ./{name} && printf 'New receipt' > {name} && tar -rf accounts.tar {name}"
        )).unwrap();
        assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
        let original = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/accounts.tar",
            &Default::default(),
        ))
        .unwrap();
        for (selection, retained, contents) in [
            (name.clone(), format!("./{name}\n"), "Archived receipt"),
            (format!("./{name}"), format!("{name}\n"), "New receipt"),
            (
                format!("--wildcards '{name}*'"),
                format!("./{name}\n"),
                "Archived receipt",
            ),
            (
                format!("--wildcards './{name}*'"),
                format!("{name}\n"),
                "New receipt",
            ),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/accounts.tar",
                &original,
                &Default::default(),
            ))
            .unwrap();
            let deleted = sh
                .exec(&format!("tar --delete -f accounts.tar {selection}"))
                .unwrap();
            assert_eq!(
                (
                    deleted.exit_code,
                    deleted.stdout.as_str(),
                    deleted.stderr.as_str()
                ),
                (0, "", ""),
                "{selection}"
            );
            assert!(!deleted.used_typescript_bridge);
            let listed = sh.exec("tar -tf accounts.tar").unwrap();
            assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
            assert_eq!(listed.stdout, retained, "{selection}");
            let extracted = sh.exec("tar -xOf accounts.tar").unwrap();
            assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
            assert_eq!(extracted.stdout, contents, "{selection}");
        }
        for selection in [
            format!("././{name}"),
            format!("--occurrence=2 {name}"),
            format!("'{name}*'"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/accounts.tar",
                &original,
                &Default::default(),
            ))
            .unwrap();
            let result = sh
                .exec(&format!("tar --delete -f accounts.tar {selection}"))
                .unwrap();
            assert_eq!(result.exit_code, 2, "{selection}: {result:?}");
            assert!(
                result.stderr.contains("member not found:"),
                "{}",
                result.stderr
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/accounts.tar",
                    &Default::default()
                ))
                .unwrap(),
                original,
                "{selection}"
            );
        }
    }
}

#[test]
fn tar_delete_directory_selection_keeps_dot_prefixed_siblings() {
    let fs = MemoryVfs::new();
    let mut sh = shell(&fs);
    let seed = sh.exec("mkdir dir && printf old > dir/receipt.txt && tar -cf accounts.tar ./dir && printf new > dir/receipt.txt && tar -rf accounts.tar dir").unwrap();
    assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/accounts.tar",
        &Default::default(),
    ))
    .unwrap();
    for (selection, retained, contents) in [
        ("dir", "./dir/\n./dir/receipt.txt\n", "old"),
        ("dir/", "./dir/\n./dir/receipt.txt\n", "old"),
        ("./dir", "dir/\ndir/receipt.txt\n", "new"),
        ("--wildcards 'dir*'", "./dir/\n./dir/receipt.txt\n", "old"),
        ("--wildcards 'd?r'", "./dir/\n./dir/receipt.txt\n", "old"),
        ("--wildcards './dir*'", "dir/\ndir/receipt.txt\n", "new"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/accounts.tar",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let result = sh.exec(&format!("tar --delete -f accounts.tar {selection} && tar -tf accounts.tar && tar -xOf accounts.tar")).unwrap();
        assert_eq!(result.exit_code, 0, "{selection}: {}", result.stderr);
        assert_eq!(
            result.stdout,
            format!("{retained}{contents}"),
            "{selection}"
        );
    }
}

#[test]
fn tar_delete_occurrence_counts_only_the_requested_spelling() {
    let fs = MemoryVfs::new();
    let mut sh = shell(&fs);
    let result = sh.exec("printf old > receipt.txt && tar -cf accounts.tar ./receipt.txt && printf first > receipt.txt && tar -rf accounts.tar receipt.txt && printf second > receipt.txt && tar -rf accounts.tar receipt.txt && tar --delete --occurrence=2 -f accounts.tar receipt.txt && tar -tf accounts.tar && tar -xOf accounts.tar").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "./receipt.txt\nreceipt.txt\noldfirst");
}
