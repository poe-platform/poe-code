use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn xargs_replacement_preserves_blanks_at_newline_and_eof() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (input, expected) in [
        ("  a/b  ", "[a/b  ]"),
        ("\t a  b\t", "[a  b\t]"),
        ("'c  '  ", "[c    ]"),
        ("\"\tquoted\t\"\t", "[\tquoted\t\t]"),
        ("d\\ \t", "[d \t]"),
        ("'  '", "[  ]"),
        ("\"\t\"", "[\t]"),
        (
            " \t\nplain\n  leading\ninternal \t blanks",
            "[plain][leading][internal \t blanks]",
        ),
        (" \t", ""),
    ] {
        for ending in ["\n", ""] {
            let input = format!("{input}{ending}");
            for command in [
                "xargs -I{} printf '[%s]' '{}'",
                "cat | xargs -I{} printf '[%s]' '{}'",
                "cat > /input; xargs -a /input -I{} printf '[%s]' '{}'",
            ] {
                let result = shell
                    .exec_with_options(
                        command,
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, expected, ""),
                    "{command}: {input:?}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn xargs_replacement_preserves_literal_file_identity_and_cleanup() {
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "memory" => memory,
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory,
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
            _ => unreachable!(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("mkdir /work; cd /work; printf PAYLOAD >'file \t'; printf CONTROL >file; chmod 640 'file \t'; ln 'file \t' alias").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let result = shell.exec("exec 3<alias; printf '  file \\t\\n' | xargs -I{} cat '{}'; stat -c '%a %h' 'file \t' alias; printf '  file \\t' | xargs -I{} rm '{}'; cat <&3; exec 3<&-; cat alias file; stat -c '%a %h' alias").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "PAYLOAD640 2\n640 2\nPAYLOADPAYLOADCONTROL640 1\n", ""),
            "{profile}"
        );
        assert!(!result.used_typescript_bridge);
        let cleanup = shell.exec("rm alias file; find . -type f").unwrap();
        assert_eq!(
            (
                cleanup.exit_code,
                cleanup.stdout.as_str(),
                cleanup.stderr.as_str()
            ),
            (0, "", "")
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
