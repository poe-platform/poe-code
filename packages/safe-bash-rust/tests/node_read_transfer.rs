use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(files: &[(&str, &[u8])]) -> Shell {
    let fs = MemoryVfs::new();
    for (path, bytes) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn native_file_reads_and_decoding_do_not_transfer_numeric_json() {
    let data = b"alpha beta gamma\n".repeat(6250);
    let mut shell = shell(&[("/data.txt", &data)]);
    let result = shell
        .exec(
            r#"node -e '
        const fs = require("fs");
        const parse = JSON.parse, stringify = JSON.stringify;
        let parsed = 0, stringified = 0;
        JSON.parse = function (...args) {
            const value = parse.apply(this, args);
            if (Array.isArray(value?.value)) parsed += value.value.length;
            return value;
        };
        JSON.stringify = function (value, ...args) {
            if (Array.isArray(value)) for (const item of value)
                if (Array.isArray(item)) stringified += item.length;
            return stringify.call(this, value, ...args);
        };
        const text = fs.readFileSync("/data.txt", "utf8");
        const binary = fs.readFileSync("/data.txt");
        JSON.parse = parse; JSON.stringify = stringify;
        console.log(text.length, text.split("\n").length, binary.length, parsed, stringified);
    '"#,
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "106250 6251 106250 0 0\n");
    assert!(result.stderr.is_empty());
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_reads_preserve_bytes_encodings_and_view_boundaries() {
    let binary: Vec<_> = (0..=255).collect();
    let mut shell = shell(&[
        ("/binary", &binary),
        ("/empty", b""),
        ("/text", "a€😀\0z".as_bytes()),
        ("/invalid", &[0xe2, 0x82, 0x41, 0xff]),
    ]);
    let result = shell
        .exec(
            r#"node -e '
        const fs = require("fs"), assert = require("assert/strict");
        const a = fs.readFileSync("/binary"), b = fs.readFileSync("/binary");
        for (let i=0; i<256; i++) assert.equal(a[i], i);
        a[0] = 42; assert.equal(b[0], 0);
        assert.equal(fs.readFileSync("/empty").length, 0);
        assert.equal(fs.readFileSync("/empty", "utf8"), "");
        assert.equal(fs.readFileSync("/text", {encoding:"UTF-8"}), "a€😀\0z");
        assert.equal(fs.readFileSync("/invalid", "utf8"), "�A�");
        assert.equal(fs.readFileSync("/text").subarray(1,4).toString(), "€");
        assert.equal(new TextDecoder().decode(fs.readFileSync("/text").subarray(1,4)), "€");
        assert.equal(b.subarray(0,4).toString("hex"), "00010203");
        assert.equal(b.toString("base64",0,4), "AAECAw==");
        assert.equal(Buffer.from([1,226,130,172,2]).toString("utf8",1,4), "€");
        assert.throws(() => fs.readFileSync("/text", "invalid"), {code:"ERR_INVALID_ARG_VALUE"});
        console.log("ok");
    '"#,
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "ok\n");
}

#[test]
fn native_retained_reads_remain_bounded() {
    use safe_bash_rust::ShellLimits;
    let data = vec![b'x'; 256 * 1024];
    let mut shell = shell(&[("/data", &data)]);
    for encoding in ["", ",\"utf8\""] {
        shell.set_limits(ShellLimits {
            max_memory_bytes: 40 * 1024 * 1024,
            ..Default::default()
        });
        let read = format!("require(\"fs\").readFileSync(\"/data\"{encoding})");
        let result = shell.exec(&format!("node -p '{read}.length'")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "262144\n");
        let result = shell.exec(&format!(
            "node -e 'try {{ const a=[]; for(let i=0;i<256;i++) a.push({read}); }} catch {{}}'"
        ));
        match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(
                    result.stderr.to_lowercase().contains("limit"),
                    "{}",
                    result.stderr
                );
            }
            Err(error) => assert!(error.to_lowercase().contains("limit"), "{error}"),
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("node -p '6*7'").unwrap().stdout, "42\n");
    }
}

#[test]
fn native_file_reads_keep_input_limits_and_cancellation() {
    let mut shell = shell(&[("/data", &vec![b'x'; 65536])]);
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 32768,
        ..Default::default()
    });
    let source = "node -e 'require(\"fs\").readFileSync(\"/data\", \"utf8\");'";
    match shell.exec(source) {
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("maxInputBytes"), "{}", result.stderr);
        }
        Err(error) => assert!(error.contains("maxInputBytes"), "{error}"),
    }
    shell.set_limits(safe_bash_rust::ShellLimits::default());
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(source, Default::default(), cancel)
            .is_err()
    );
    let result = shell.exec("printf '€' | node -e 'const fs=require(\"fs\"); console.log(fs.readFileSync(0,\"utf8\"),fs.readFileSync(0).length)'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "€ 0\n");
}
