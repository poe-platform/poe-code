use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn node_evaluates_javascript_without_the_typescript_bridge() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("node -e 'let s=0;for(let i=0;i<10000;i++)s+=i;console.log(s)'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "49995000\n");
    assert!(!result.used_typescript_bridge);
}

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn node_stdin_and_files_share_the_shell_filesystem() {
    let (mut shell, fs) = shell();
    let source = b"const fs = require('node:fs'); fs.writeFileSync('/answer', Buffer.from([0,255,42])); console.log(fs.readFileSync('/answer').toString('hex'));";
    use safe_bash_rust::vfs::fuse_runtime::*;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/script.js",
        source,
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "node /script.js",
        "node < /script.js",
        "cat /script.js | node -",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, "00ff2a\n");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/answer", &Default::default())).unwrap(),
        [0, 255, 42]
    );
}

#[test]
fn node_commonjs_arguments_async_work_and_exit_status() {
    let (mut shell, _) = shell();
    for (command, stdout, status) in [
        (
            "node -p 'process.argv.slice(1).join(\":\")' first second",
            "first:second\n",
            0,
        ),
        (
            "node -e 'Promise.resolve().then(() => console.log(42))'",
            "42\n",
            0,
        ),
        (
            "node -e 'Promise.resolve().then(()=>console.log(2));process.nextTick(()=>console.log(1))'",
            "1\n2\n",
            0,
        ),
        (
            "node -e 'setImmediate(() => console.log(3)); process.nextTick(() => console.log(1)); console.log(0)'",
            "0\n1\n3\n",
            0,
        ),
        (
            "node -e 'process.exit(7); console.log(\"unreachable\")'",
            "",
            7,
        ),
        ("node -e 'throw new TypeError(\"broken\")'", "", 1),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (status, stdout),
            "{command}: {}",
            result.stderr
        );
    }
}

#[test]
fn node_limits_are_terminal_and_next_execution_recovers() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, _) = shell();
    for (limits, command) in [
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "node -e 'while(true) {}'",
        ),
        (
            ShellLimits {
                max_memory_bytes: 32 * 1024 * 1024,
                ..Default::default()
            },
            "node -e 'try { const a=[]; while(true) a.push(new Uint8Array(1024*1024)) } catch {}'",
        ),
        (
            ShellLimits {
                max_output_bytes: 32,
                ..Default::default()
            },
            "node -e 'try { console.log(\"x\".repeat(1000)) } catch {}'",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "node -e 'try {require(\"fs\").writeFileSync(\"/x\",\"x\")}catch{}'",
        ),
    ] {
        shell.set_limits(limits);
        match shell.exec(command) {
            Ok(result) => assert_ne!(result.exit_code, 0, "{command}: {result:?}"),
            Err(error) => assert!(!error.is_empty()),
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("node -p '6*7'").unwrap().stdout, "42\n");
    }
}

#[test]
fn node_never_reads_host_files_and_cancellation_interrupts_execution() {
    let (mut shell, _) = shell();
    let result = shell
        .exec("node -e 'require(\"fs\").readFileSync(\"/etc/passwd\")'")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stdout.is_empty());
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("node -e 'while(true) {}'", Default::default(), token)
            .is_err()
    );
}

#[test]
fn node_shared_module_resolver_and_cli_keep_node_behavior() {
    use safe_bash_rust::vfs::fuse_runtime::*;
    let (mut shell, fs) = shell();
    for (path, source) in [
        ("/dep.js", "module.exports = 21;"),
        ("/main.js", "console.log(require('./dep') * 2);"),
        (
            "/module.mjs",
            "import fs from 'node:fs'; import {basename} from 'node:path'; await fs.promises.writeFile('/esm', basename('/a/b')); console.log(await fs.promises.readFile('/esm', 'utf8'));",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    for (command, stdout, code) in [
        ("node /main.js", "42\n", 0),
        ("node /module.mjs", "b\n", 0),
        (
            "node --input-type=module -e 'import {join} from \"node:path\"; console.log(join(\"a\",\"b\"))'",
            "a/b\n",
            0,
        ),
        ("node --check /main.js", "", 0),
        ("node --inspect -e 'console.log(42)'", "", 9),
        ("node -e 'Promise.reject(new Error(\"bad\"))'", "", 1),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (code, stdout),
            "{command}: {}",
            result.stderr
        );
    }
}

#[test]
fn node_stdin_source_is_consumed_and_cancellation_is_live() {
    let (mut shell, _) = shell();
    let result = shell
        .exec("printf '%s' 'console.log(require(\"fs\").readFileSync(0).length)' | node")
        .unwrap();
    assert_eq!(result.stdout, "0\n", "{}", result.stderr);
    let token = safe_bash_rust::CancellationToken::new();
    let cancel = token.clone();
    let worker = std::thread::spawn(move || {
        shell.exec_cancellable("node -e 'while(true) {}'", Default::default(), token)
    });
    std::thread::sleep(std::time::Duration::from_millis(30));
    cancel.cancel();
    match worker.join().unwrap() {
        Err(error) => assert!(error.to_ascii_lowercase().contains("cancel"), "{error}"),
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            assert!(
                result.stderr.to_ascii_lowercase().contains("cancel"),
                "{result:?}"
            );
        }
    }
}

#[test]
fn node_preserves_crypto_and_streaming_text_decoding() {
    let (mut shell, _) = shell();
    for (source, expected) in [
        (
            "console.log(require('crypto').createHash('sha256').update('abc').digest('hex'))",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n",
        ),
        (
            "const d=new TextDecoder(); console.log(d.decode(Uint8Array.of(0xe2),{stream:true})+d.decode(Uint8Array.of(0x82,0xac)))",
            "€\n",
        ),
        (
            "const c=require('crypto'); console.log(c.randomBytes(8).length, c.randomUUID().length)",
            "8 36\n",
        ),
    ] {
        let result = shell
            .exec(&format!("node -e {}", safe_quote(source)))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected);
    }
}

fn safe_quote(source: &str) -> String {
    format!("'{}'", source.replace('\'', "'\\''"))
}

#[test]
fn node_truncation_preserves_retained_files_and_cursor() {
    let (mut shell, _) = shell();
    let source = r#"
        const fs=require('fs'),a=require('assert/strict');
        fs.writeFileSync('/f','abcdef');fs.truncateSync('/f',3);
        a.equal(fs.readFileSync('/f','utf8'),'abc');
        const fd=fs.openSync('/f','r+');fs.readSync(fd,Buffer.alloc(2));
        fs.renameSync('/f','/retained');fs.writeFileSync('/f','replacement');
        fs.ftruncateSync(fd,1);fs.ftruncateSync(fd,6);fs.writeSync(fd,'X');fs.closeSync(fd);
        a.equal(fs.readFileSync('/retained').toString('hex'),'610058000000');
        a.equal(fs.readFileSync('/f','utf8'),'replacement');
        const read=fs.openSync('/retained','r');a.throws(()=>fs.ftruncateSync(read),{code:'EINVAL'});fs.closeSync(read);
        a.throws(()=>fs.ftruncateSync(read),{code:'EBADF'});
        console.log('passed');
    "#;
    let result = shell
        .exec(&format!("node -e {}", safe_quote(source)))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "passed\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn node_file_metadata_and_mount_permissions() {
    use safe_bash_rust::vfs::fuse_runtime::*;
    let (mut shell, fs) = shell();
    let source = "const fs=require('fs'); fs.writeFileSync('/f','x'); fs.utimesSync('/f',1.25,2.5); const s=fs.statSync('/f',{bigint:true}); console.log(s.size,s.atimeNs,s.mtimeNs)";
    let result = shell
        .exec(&format!("node -e {}", safe_quote(source)))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1n 1250000000n 2500000000n\n");
    let mounted = safe_bash_rust::MountFuse::new(vec![safe_bash_rust::FuseMount {
        path: "/".into(),
        core: Arc::new(fs.fuse()),
        read_only: true,
    }])
    .unwrap();
    let mut readonly = Shell::new(
        Arc::new(mounted),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = readonly
        .exec("node -e 'require(\"fs\").writeFileSync(\"/f\",\"changed\")'")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/f", &Default::default())).unwrap(),
        b"x"
    );
}

#[test]
fn node_uses_package_type_environment_files_and_timer_deadlines() {
    let (mut shell, _) = shell();
    for (command, expected) in [
        (
            "printf '%s' '{\"type\":\"module\"}' > package.json; printf '%s' 'export const x=21;' > dep.js; printf '%s' 'import {x} from \"./dep.js\"; console.log(x*2)' > main.js; node main.js",
            "42\n",
        ),
        (
            "printf '%s' 'VALUE=42' > .env; node --env-file=.env -p 'process.env.VALUE'",
            "42\n",
        ),
        (
            "node -e 'setTimeout(()=>console.log(2),20);setTimeout(()=>console.log(1),1)'",
            "1\n2\n",
        ),
        (
            "node -e 'process.once(\"beforeExit\",()=>setImmediate(()=>console.log(42)))'",
            "42\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{command}");
    }
}

#[test]
fn node_keeps_portable_crypto_compression_and_intl() {
    let (mut shell, _) = shell();
    for (source, expected) in [
        (
            "const c=require('crypto'); console.log(c.pbkdf2Sync('password','salt',1,20,'sha1').toString('hex')); console.log(Buffer.from(await c.subtle.digest('SHA-256',Buffer.from('abc'))).toString('hex'))",
            "0c60c80f961f0e71f3a9b524af6012062fe037a6\nba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n",
        ),
        (
            "const z=require('zlib'); console.log(z.gunzipSync(z.gzipSync('hello')).toString()); for(let i=0;i<3;i++)console.log(z.brotliDecompressSync(z.brotliCompressSync('hello')).toString())",
            "hello\nhello\nhello\nhello\n",
        ),
        (
            "const f=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}); console.log(f.format(new Date('2024-03-10T10:00:00Z')))",
            "03/10/2024, 03\n",
        ),
    ] {
        let result = shell
            .exec(&format!(
                "node -e {}",
                safe_quote(&format!("(async()=>{{{source}}})()"))
            ))
            .unwrap_or_else(|error| panic!("{source}: {error}"));
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{source}");
    }
}

#[test]
fn node_children_use_virtual_dispatch_and_live_pipes() {
    let (mut shell, _) = shell();
    let source = r#"const c=require('child_process'); console.log(c.execFileSync('printf',['sync'],{encoding:'utf8'})); const p=c.spawn('sh',['-c','read a; echo first:$a; read b; echo second:$b']); p.stdout.on('data',data=>{process.stdout.write(data);if(data.toString().includes('first:'))p.stdin.end('two\n');}); p.stdin.write('one\n'); p.on('close',code=>console.log('exit',code));"#;
    let result = shell
        .exec(&format!("node -e {}", safe_quote(source)))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "sync\nfirst:one\nsecond:two\nexit 0\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn node_sync_children_forward_encoded_stderr_once() {
    let (mut shell, _) = shell();
    for method in ["execSync", "execFileSync"] {
        for (encoding, expected) in [
            ("buffer", "café\n"),
            ("utf8", "café\n"),
            ("hex", "636166c3a90a"),
            ("base64", "Y2Fmw6kK"),
            ("latin1", "cafÃ©\n"),
        ] {
            for status in [0, 7] {
                let source = format!(
                    r#"const cp = require('child_process');
                    const command = "printf 'café\\n' >&2; exit {status}";
                    try {{
                        const output = cp.{method}(...('{method}' === 'execSync'
                            ? [command, {{encoding:'{encoding}'}}]
                            : ['sh', ['-c', command], {{encoding:'{encoding}'}}]));
                        console.log(output.length);
                    }} catch (error) {{ console.log(error.status, error.stdout.length); }}"#
                );
                let result = shell
                    .exec(&format!("node -e {}", safe_quote(&source)))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
                assert_eq!(result.stderr, expected, "{method} {encoding} {status}");
                assert_eq!(result.stdout, if status == 0 { "0\n" } else { "7 0\n" });
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn node_hash_copy_keeps_native_branches_independent() {
    let (mut shell, _) = shell();
    let result = shell.exec(r#"node -e '
        const assert = require("assert/strict"), crypto = require("crypto");
        const h = crypto.createHash("SHA-256", {outputLength:32}).update("a");
        const copy = h.copy({outputLength:32});
        assert.throws(() => copy.copy({outputLength:16}), {code:"ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH"});
        console.log(copy.update("b").digest("hex"));
        console.log(h.update("c").digest("hex"));
        assert.throws(() => h.copy(), {code:"ERR_CRYPTO_HASH_FINALIZED"});
    '"#).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603\nf45de51cdef30991551e41e882dd7b5404799648a0a00753f44fc966e6153fc1\n"
    );
    assert!(!result.used_typescript_bridge);
}
