use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    fuse_runtime::run_fuse_future,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const PROFILES: [&str; 3] = ["memory", "mount", "overlay"];

fn fixture(profile: &str, setup: &str) -> (Shell, Arc<dyn FuseFileSystem>) {
    let storage = Arc::new(MemoryVfs::new().fuse());
    let mut seed = Shell::new(
        storage.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = seed.exec(setup).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    drop(seed);
    let fs: Arc<dyn FuseFileSystem> = match profile {
        "memory" => storage,
        "mount" => Arc::new(
            MountFuse::new(vec![
                FuseMount {
                    path: "/".into(),
                    core: Arc::new(MemoryVfs::new().fuse()),
                    read_only: false,
                },
                FuseMount {
                    path: "/mounted".into(),
                    core: storage,
                    read_only: false,
                },
            ])
            .unwrap(),
        ),
        "overlay" => {
            Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), storage).unwrap())
        }
        _ => unreachable!(),
    };
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some(if profile == "mount" { "/mounted" } else { "/" }.into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn ssconvert_replaces_outputs_preserving_readers_links_input_and_modes() {
    for profile in PROFILES {
        for name in ["alpha", "東京"] {
            let input = format!("name,value\n{name},1\n");
            let expected = format!("name,value\n{name},2\n");
            for mask in ["022", "077"] {
                for (setup, old, alias) in [
                    ("printf OLD >out.csv", "OLD", false),
                    ("printf OLD >out.csv; ln out.csv alias", "OLD", true),
                    (
                        "ln input.csv out.csv; ln out.csv alias",
                        input.as_str(),
                        true,
                    ),
                ] {
                    let (mut shell, fs) = fixture(
                        profile,
                        &format!("printf '%s' '{input}' >input.csv; {setup}; chmod 640 out.csv"),
                    );
                    let result = shell.exec(&format!(
                        "umask {mask}; exec 3<out.csv; ssconvert --set B2=2 input.csv out.csv; status=$?; cat <&3 >reader; exec 3<&-; exit $status"
                    )).unwrap();
                    let context = format!("{profile} {name} {mask} {setup}");
                    assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                    assert_eq!(
                        (result.stdout.as_str(), result.stderr.as_str()),
                        ("", ""),
                        "{context}"
                    );
                    assert!(!result.used_typescript_bridge);
                    assert_eq!(
                        shell.exec("cat out.csv").unwrap().stdout,
                        expected,
                        "{context}"
                    );
                    assert_eq!(shell.exec("cat reader").unwrap().stdout, old, "{context}");
                    assert_eq!(
                        shell.exec("cat input.csv").unwrap().stdout,
                        input,
                        "{context}"
                    );
                    assert_eq!(
                        shell.exec("stat -c '%a %h' out.csv").unwrap().stdout,
                        "640 1\n",
                        "{context}"
                    );
                    if alias {
                        assert_eq!(shell.exec("cat alias").unwrap().stdout, old, "{context}");
                        let links = if setup.starts_with("ln input") {
                            "2\n"
                        } else {
                            "1\n"
                        };
                        assert_eq!(
                            shell.exec("stat -c %h alias").unwrap().stdout,
                            links,
                            "{context}"
                        );
                    }
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn ssconvert_all_exporters_replace_existing_outputs_and_follow_symlink_targets() {
    for profile in PROFILES {
        for extension in ["csv", "xlsx", "ods", "gnumeric"] {
            let (mut shell, fs) = fixture(
                profile,
                "printf 'name,value\nalpha,1\n' >input.csv; printf OLD >target; chmod 640 target; ln target alias",
            );
            let result = shell.exec(&format!(
                "ln -s target out.{extension}; exec 3<target; ssconvert --set B2=2 input.csv out.{extension}; status=$?; cat <&3 >reader; exec 3<&-; exit $status"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {extension}: {result:?}");
            assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell.exec("cat reader alias").unwrap().stdout,
                "OLDOLD",
                "{profile} {extension}"
            );
            assert_eq!(
                shell
                    .exec(&format!("readlink out.{extension}; stat -c '%a %h' target"))
                    .unwrap()
                    .stdout,
                "target\n640 1\n"
            );
            let result = shell
                .exec(&format!(
                    "ssconvert -T Gnumeric_stf:stf_csv out.{extension} fd://1"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {extension}: {result:?}");
            assert_eq!(result.stdout, "name,value\nalpha,2\n");
            assert_eq!(result.stderr, "");
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn ssconvert_fresh_outputs_descriptors_and_shell_overwrite_keep_their_behavior() {
    for profile in PROFILES {
        for (mask, mode) in [("022", "644"), ("077", "600")] {
            let (mut shell, fs) = fixture(profile, "printf 'name,value\nalpha,1\n' >input.csv");
            let expected = "name,value\nalpha,2\n";
            let result = shell
                .exec(&format!(
                    "umask {mask}; ssconvert --set B2=2 input.csv out.csv"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("cat out.csv").unwrap().stdout, expected);
            assert_eq!(
                shell.exec("stat -c %a out.csv").unwrap().stdout,
                format!("{mode}\n")
            );
            for descriptor in [1, 2] {
                let result = shell
                    .exec(&format!(
                        "ssconvert -T Gnumeric_stf:stf_csv --set B2=2 input.csv fd://{descriptor}"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, if descriptor == 1 { expected } else { "" });
                assert_eq!(result.stderr, if descriptor == 2 { expected } else { "" });
            }
            let result = shell.exec("ln out.csv alias; exec 3<out.csv; printf NEW >out.csv; cat <&3; exec 3<&-; cat alias").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "NEWNEW");
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn ssconvert_output_errors_leave_input_and_existing_names_unchanged() {
    for profile in PROFILES {
        let (mut shell, fs) = fixture(
            profile,
            "printf 'name,value\nalpha,1\n' >input.csv; mkdir dir; printf KEEP >plain; printf LOCKED >locked.csv; chmod 440 locked.csv",
        );
        for destination in [
            "missing/out.csv",
            "dir",
            "plain/out.csv",
            "locked.csv",
            "fd://3",
        ] {
            let result = shell.exec(&format!("ssconvert --export-type=Gnumeric_stf:stf_csv --set B2=2 input.csv {destination}")).unwrap();
            assert_ne!(result.exit_code, 0, "{profile} {destination}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(!result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            shell.exec("cat input.csv plain locked.csv").unwrap().stdout,
            "name,value\nalpha,1\nKEEPLOCKED"
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
