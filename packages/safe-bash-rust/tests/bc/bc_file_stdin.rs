use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn bc_evaluates_files_then_stdin_with_shared_state_and_preserves_files() {
    for profile in ["memory", "mount", "overlay"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: upper.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap()),
            _ => upper.clone(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        // Every file and descriptor lives in the in-memory FUSE adapters.
        for (args, program, second, input, expected) in [
            ("program", "2+2\n", "", "3+3\n", "4\n6\n"),
            (
                "program",
                "scale=4;x=1234.56*3.75\nx\n",
                "",
                "x/100\n",
                "4629.6000\n46.2960\n",
            ),
            ("-l program", "2+2\n", "", "4+4\n", "4\n8\n"),
            (
                "-l program",
                "define f(x) { return(x*x) }\n",
                "",
                "f(3)\n",
                "9\n",
            ),
            ("program second", "a=7\n", "a*=3\na\n", "a+2\n", "21\n23\n"),
            (
                "-l program",
                "a=1/8\n",
                "",
                "a\n1/8\ns(0)\n",
                ".12500000000000000000\n.12500000000000000000\n0\n",
            ),
            ("-l program", "scale=3\n", "", "22/7\n", "3.142\n"),
            ("program", "1+1\nquit\n", "", "1/0\n", "2\n"),
            ("program second", "1+1\nquit\n", "1/0\n", "1/0\n", "2\n"),
            ("program", "2+2\n", "", "", "4\n"),
            ("", "", "", "3+3\n", "6\n"),
            ("program -", "2+2\n", "", "3+3\n", "4\n6\n"),
            ("-e '2+2'", "", "", "3+3\n", "4\n"),
            ("-e 'a=2' program", "a+=3\n", "", "a\n", "5\n"),
        ] {
            let name = format!("{profile}/{args}/{input:?}");
            for (path, contents) in [
                (b"/program".as_slice(), program),
                (b"/second", second),
                (b"/input", input),
            ] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    path,
                    contents.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
            }
            let setup = shell.exec("chmod 644 second input; chmod 640 program; ln program program.alias; printf OLD >report; chmod 660 report; ln report oldalias").unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""), "{name}");
            let before = stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
            let result = shell.exec(&format!("exec 3<report; exec 4<program; cat input | bc {args} >next; status=$?; chmod 660 next; mv next report; cat <&3 >retained; cat <&4 >program.retained; exec 3<&-; exec 4<&-; exit \"$status\"")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{name}"
            );
            assert!(!result.used_typescript_bridge, "{name}");
            for (path, contents, mode, links) in [
                ("/program", program, 0o640, 2),
                ("/program.alias", program, 0o640, 2),
                ("/program.retained", program, 0o644, 1),
                ("/second", second, 0o644, 1),
                ("/input", input, 0o644, 1),
                ("/report", expected, 0o660, 1),
                ("/oldalias", "OLD", 0o660, 1),
                ("/retained", "OLD", 0o644, 1),
            ] {
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(bytes, contents.as_bytes(), "{name}/{path}");
                let stat =
                    stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                assert_eq!(
                    (stat.metadata.mode & 0o777, stat.metadata.nlink),
                    (mode, Some(links)),
                    "{name}/{path}"
                );
                if path == "/oldalias" {
                    assert_eq!(stat.metadata.identity, before.metadata.identity, "{name}");
                }
            }
            let namespace = shell.exec("find . -type f | sort").unwrap();
            assert_eq!(
                namespace.stdout,
                "./input\n./oldalias\n./program\n./program.alias\n./program.retained\n./report\n./retained\n./second\n",
                "{name}"
            );
            let cleanup = shell.exec("rm program program.alias program.retained second input report oldalias retained; find . -type f").unwrap();
            assert_eq!(
                (
                    cleanup.exit_code,
                    cleanup.stdout.as_str(),
                    cleanup.stderr.as_str()
                ),
                (0, "", ""),
                "{name}"
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}
