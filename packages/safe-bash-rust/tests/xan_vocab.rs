use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn vocab_matches_recorded_corpus_and_upstream_statistics() {
    // Corpus case recorded from xan 0.62.0-rc.2 release commit
    // 402b12355c991033e2bc275ac08564e4f57b8963. Other cases follow that
    // revision's vocab.rs semantics; no reference executable is run in CI.
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (args, input, expected) in [
        (
            "corpus --sep '|'",
            "tokens\ncat|dog|cat\ncat|rabbit\n",
            "doc_count,token_count,distinct_token_count,average_doc_len\n2,5,3,2.5\n",
        ),
        (
            "doc --sep '|'",
            "tokens\ncat|dog|cat\ncat|rabbit\n",
            "doc,token_count,distinct_token_count\n0,3,2\n1,2,2\n",
        ),
        (
            "token",
            "tokens\ncat cat\ncat\n",
            "token,gf,df,df_ratio,idf,gfidf,pigeon\ncat,3,2,1,0,3,0.875\n",
        ),
        (
            "corpus",
            "tokens\n\"  \"\n\" cat  dog \"\n",
            "doc_count,token_count,distinct_token_count,average_doc_len\n1,2,2,2\n",
        ),
        (
            "corpus",
            "tokens\n",
            "doc_count,token_count,distinct_token_count,average_doc_len\n0,0,0,NaN\n",
        ),
        (
            "doc -D id --sep '|'",
            "id,tokens\nb,猫|dog\na,dog\nb,猫|東京\n",
            "id,token_count,distinct_token_count\nb,4,3\na,1,1\n",
        ),
        (
            "doc -D id --implode",
            "id,token\na,\"cat dog\"\na,cat\nb,cat\n",
            "id,token_count,distinct_token_count\na,2,2\nb,1,1\n",
        ),
        (
            "doc -n -T 1 -D 0 -d ';'",
            "a;cat dog\na;cat\nb;dog\n",
            "a,token_count,distinct_token_count\na,3,2\nb,1,1\n",
        ),
        (
            "doc -D 'a,b' -T words --sep '::'",
            "a,b,words\n\"x,y\",z,cat::dog\n",
            "a,b,token_count,distinct_token_count\n\"x,y\",z,2,2\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan vocab {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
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
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert!(
        shell
            .exec("xan vocab --help")
            .unwrap()
            .stdout
            .contains("corpus")
    );
    assert!(shell.exec("xan --help").unwrap().stdout.contains("vocab"));
}

#[test]
fn vocab_rejects_invalid_input_before_writing_output() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    shell.exec("printf KEEP >out").unwrap();
    for (args, input) in [
        ("", "tokens\ncat\n"),
        ("unknown", "tokens\ncat\n"),
        ("corpus --bogus", "tokens\ncat\n"),
        ("corpus --sep", "tokens\ncat\n"),
        ("corpus --sep ''", "tokens\ncat\n"),
        ("corpus --implode", "tokens\ncat\n"),
        ("corpus -T absent", "tokens\ncat\n"),
        ("corpus -D absent", "tokens\ncat\n"),
        ("corpus -T 'a,b'", "a,b\ncat,dog\n"),
        ("corpus -d xx", "tokens\ncat\n"),
        ("corpus missing.csv", "tokens\ncat\n"),
        ("corpus - -", "tokens\ncat\n"),
        ("corpus", "tokens,x\ncat\n"),
        ("corpus", "other\ncat\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan vocab -o out {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
    }
}

#[test]
fn vocab_respects_virtual_files_and_output_errors() {
    let filesystems: [Arc<dyn FuseFileSystem>; 3] = [
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        ),
        Arc::new(
            OverlayFuse::new(
                Arc::new(MemoryVfs::new().fuse()),
                Arc::new(MemoryVfs::new().fuse()),
            )
            .unwrap(),
        ),
    ];
    for fs in filesystems {
        let mut shell = shell(fs);
        assert_eq!(shell.exec("printf 'id;tokens\na;cat dog\n' >input.ssv && ln input.ssv alias.ssv && printf KEEP >out && chmod 640 out && mkdir folder").unwrap().exit_code, 0);
        let result = shell.exec("xan vocab doc -D id alias.ssv -oout").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat out && stat -c %a out").unwrap().stdout,
            "id,token_count,distinct_token_count\na,2,2\n640\n"
        );
        let result = shell
            .exec("xan vocab doc -D id --output=- -- input.ssv")
            .unwrap();
        assert_eq!(
            result.stdout,
            "id,token_count,distinct_token_count\na,2,2\n"
        );
        assert_eq!(result.exit_code, 0);
        assert_eq!(shell.exec("test ! -e ./-").unwrap().exit_code, 0);
        for target in ["folder", "missing/out", "input.ssv/child"] {
            let result = shell
                .exec(&format!("xan vocab corpus input.ssv -o {target}"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains(target), "{result:?}");
        }
        assert_eq!(
            shell
                .exec("xan vocab doc -D id input.ssv -o output.tsv")
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            shell.exec("cat output.tsv").unwrap().stdout,
            "id\ttoken_count\tdistinct_token_count\na\t2\t2\n"
        );
        assert_eq!(
            shell.exec("cat input.ssv alias.ssv").unwrap().stdout,
            "id;tokens\na;cat dog\nid;tokens\na;cat dog\n"
        );
    }
}

#[test]
fn vocab_obeys_limits_cancellation_and_releases_memory() {
    use safe_bash_rust::{ExecutionBudget, commands::structured::try_run_structured_command};
    let fs = MemoryVfs::new().fuse();
    for limits in [
        ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 4,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 2,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 64,
            ..Default::default()
        },
    ] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let mut shell = shell(memory);
        shell.exec("printf KEEP >out").unwrap();
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "xan vocab corpus -o out",
            ExecOptions {
                stdin: Some("tokens\ncat dog cat rabbit\n".into()),
                ..Default::default()
            },
        );
        assert!(
            result.is_err() || result.as_ref().is_ok_and(|r| r.exit_code != 0),
            "{result:?}"
        );
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
    }
    for (input, cancelled, code) in [
        ("tokens\ncat dog\n", false, 0),
        ("tokens,other\ncat\n", false, 1),
        ("tokens\ncat dog\n", true, 1),
    ] {
        let budget = ExecutionBudget::default();
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "xan",
            &["vocab".into(), "corpus".into()],
            input,
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        if cancelled {
            assert!(result.stderr.contains("cancelled"), "{result:?}");
        }
    }
}

#[test]
fn vocab_cannot_write_through_read_only_mount() {
    let memory = Arc::new(MemoryVfs::new().fuse());
    shell(memory.clone()).exec("printf KEEP >out").unwrap();
    let mut shell = shell(Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: memory,
            read_only: true,
        }])
        .unwrap(),
    ));
    let result = shell
        .exec_with_options(
            "xan vocab corpus -o out",
            ExecOptions {
                stdin: Some("tokens\ncat\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
}
