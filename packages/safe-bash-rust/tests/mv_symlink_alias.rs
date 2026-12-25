use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn mv_rejects_source_symlinks_to_the_destination_without_mutation() {
    for (source, referent) in [("link", "target"), ("sub/link", "../target"), ("link", "/target")] {
        for flags in ["", "-f", "-i", "-u"] {
            let fs = MemoryVfs::new();
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
                cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
            });
            let setup = shell.exec(&format!("mkdir sub; printf PAYLOAD > target; ln target keep; ln -s {referent} {source}")).unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell.exec(&format!("mv {flags} {source} target")).unwrap();
            assert_eq!(result.exit_code, 1, "{source} {flags}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, format!("mv: '{source}' and 'target' are the same file\n"));
            let after = shell.exec(&format!("stat -c '%F %h' target; cat target keep; readlink {source}")).unwrap();
            assert_eq!(after.exit_code, 0, "{after:?}");
            assert_eq!(after.stdout, format!("regular file 2\nPAYLOADPAYLOAD{referent}\n"));
        }
    }
}

#[test]
fn mv_keeps_symlinks_movable_to_distinct_destinations_and_with_backups() {
    for (referent, command, inspection, expected) in [
        ("target", "mv link other", "readlink other; cat target", "target\nPAYLOAD"),
        ("missing", "mv link target", "readlink target", "missing\n"),
        ("target", "ln -s target other; mv link other", "readlink other; cat target", "target\nPAYLOAD"),
        ("target", "mv -b link target", "readlink target; cat target~", "target\nPAYLOAD"),
        ("keep", "ln target keep; mv link target", "readlink target; cat keep", "keep\nPAYLOAD"),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        assert_eq!(shell.exec(&format!("printf PAYLOAD > target; ln -s {referent} link")).unwrap().exit_code, 0);
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        let after = shell.exec(inspection).unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, expected);
    }
}
