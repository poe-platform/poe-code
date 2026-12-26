use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn forced_symbolic_links_preserve_their_resolved_target() {
    for command in [
        "ln -sf l target",
        "ln -sfn l target",
        "ln -sfT l target",
        "ln -sfr l target",
        "ln -sif l target",
        "ln -sf --backup=none l target",
        "ln --symbolic --force --no-dereference l target",
        "ln --symbolic --force --no-target-directory l target",
        "ln -sf chain target",
        "ln -sf l alias/target",
        "ln -sf links/target .",
        "ln -sf links/target",
        "ln -sf -t . links/target",
        "ln -sfn --target-directory=alias links/target",
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf src >target; ln -s target l; ln -s l chain; ln -s . alias; mkdir links; ln -s ../target links/target").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(result.stderr.contains("same file"), "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let options = safe_bash_rust::vfs::fuse_runtime::ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        };
        let after = stat_fuse_path(fs.as_ref(), b"/target", &options).unwrap();
        assert_eq!(after.metadata.kind, before.metadata.kind, "{command}");
        assert_eq!(
            after.metadata.identity, before.metadata.identity,
            "{command}"
        );
        for path in [b"/target".as_slice(), b"/l", b"/chain", b"/links/target"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
                b"src",
                "{command}"
            );
        }
    }
}

#[test]
fn forced_symbolic_links_still_replace_distinct_entries() {
    for (setup, command, link, contents) in [
        (
            "printf other >source",
            "ln -sf source target",
            "source\n",
            "other",
        ),
        (
            "ln target source",
            "ln -sf source target",
            "source\n",
            "src",
        ),
        (
            "ln target other; ln -s other source",
            "ln -sf source target",
            "source\n",
            "src",
        ),
        (
            "ln -s missing source",
            "ln -sf source target",
            "source\n",
            "",
        ),
        (
            "ln -s target source",
            "ln -sf target source",
            "target\n",
            "src",
        ),
        (
            "ln -s target source",
            "ln -sfb source target",
            "source\n",
            "",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf src >target; {setup}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let destination = if command == "ln -sf target source" {
            "source"
        } else {
            "target"
        };
        assert_eq!(
            shell
                .exec(&format!("readlink {destination}"))
                .unwrap()
                .stdout,
            link
        );
        if !contents.is_empty() {
            assert_eq!(
                shell.exec(&format!("cat {destination}")).unwrap().stdout,
                contents
            );
        }
        if command == "ln -sfb source target" {
            assert_eq!(shell.exec("cat target~").unwrap().stdout, "src");
        }
    }
}
