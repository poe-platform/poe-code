use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "../../lua-rust/tests/base.rs"]
mod lua_base;
#[path = "../../lua-rust/tests/bytes.rs"]
mod lua_bytes;
#[path = "../../lua-rust/tests/coroutines.rs"]
mod lua_coroutines;
#[path = "../../lua-rust/tests/dump.rs"]
mod lua_dump;
#[path = "../../lua-rust/tests/environments.rs"]
mod lua_environments;
#[path = "../../lua-rust/tests/errors.rs"]
mod lua_errors;
#[path = "../../lua-rust/tests/evaluation.rs"]
mod lua_evaluation;
#[path = "../../lua-rust/tests/format.rs"]
mod lua_format;
#[path = "../../lua-rust/tests/integer64.rs"]
mod lua_integer64;
#[path = "../../lua-rust/tests/interning.rs"]
mod lua_interning;
#[path = "../../lua-rust/tests/iteration.rs"]
mod lua_iteration;
#[path = "../../lua-rust/tests/jumps.rs"]
mod lua_jumps;
#[path = "../../lua-rust/tests/lengths.rs"]
mod lua_lengths;
#[path = "../../lua-rust/tests/lexer.rs"]
mod lua_lexer;
#[path = "../../lua-rust/tests/math.rs"]
mod lua_math;
#[path = "../../lua-rust/tests/math_validation.rs"]
mod lua_math_validation;
#[path = "../../lua-rust/tests/metatables.rs"]
mod lua_metatables;
#[path = "../../lua-rust/tests/numbers.rs"]
mod lua_numbers;
#[path = "../../lua-rust/tests/packing.rs"]
mod lua_packing;
#[path = "../../lua-rust/tests/patterns.rs"]
mod lua_patterns;
#[path = "../../lua-rust/tests/source_names.rs"]
mod lua_source_names;
#[path = "../../lua-rust/tests/string_validation.rs"]
mod lua_string_validation;
#[path = "../../lua-rust/tests/table_frames.rs"]
mod lua_table_frames;
#[path = "../../lua-rust/tests/table_remove.rs"]
mod lua_table_remove;
#[path = "../../lua-rust/tests/tables.rs"]
mod lua_tables;
#[path = "../../lua-rust/tests/utf8_validation.rs"]
mod lua_utf8_validation;
#[path = "../../lua-rust/tests/varargs.rs"]
mod lua_varargs;

use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn invalid_utf8_document_values_match_javascript_output_errors() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.md",
        b"a",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for source in [
        "function Str(el) return pandoc.Str(string.char(255)) end",
        "function Meta(m) m[string.char(255)]=pandoc.MetaString('value'); return m end",
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/filter.lua",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for (output, status, error) in [
            ("", 4, "E_AST: Invalid UTF-8 Lua string\n"),
            ("-o -", 4, "E_AST: Invalid UTF-8 Lua string\n"),
            ("-o /saved", 9, "E_IO: Capability failed\n"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/saved",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!(
                    "pandoc -f markdown -t plain /a.md -L /filter.lua {output}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, status, "{source}: {result:?}");
            assert_eq!(result.stderr, error);
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn lua_command_wiring_matches_recorded_outputs() {
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/pandoc-lua-filters.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!()
        };
        String::from_utf16(value).unwrap()
    };
    // Command wiring mirrors the focused TypeScript command coverage. Evaluator
    // behavior is tested in lua-rust above, including the current 64-bit profile;
    // the remaining legacy corpus records the retired 32-bit evaluator.
    for case in cases {
        if !matches!(
            text(case.get("id").unwrap()).as_str(),
            "long"
                | "short"
                | "equals"
                | "attached"
                | "relative"
                | "missing"
                | "malformed"
                | "runtime-error"
                | "closure"
                | "generic-loop"
                | "metatable"
                | "returned-filter-list"
                | "inline-fallback"
                | "list-callback"
                | "block-callback"
                | "pandoc-callback"
                | "walk"
                | "format"
                | "list-splice"
                | "nil-keeps-original"
                | "empty-removes"
                | "ordered-paths"
                | "pattern-utf8-offset"
                | "operand-long-missing"
                | "operand-short-missing"
                | "operand-long-equals-empty"
                | "operand-short-equals-empty"
                | "operand-long-empty"
                | "operand-short-empty"
                | "operand-long-option-operand"
                | "operand-short-option-operand"
                | "operand-long-equals-option"
                | "operand-short-equals-option"
                | "operand-short-attached-option"
                | "operand-short-equals-path"
                | "bytes-raw-source"
                | "numeric-tags"
                | "math-reset"
                | "goto-closed-upvalues"
                | "key-float-tag"
                | "next-delete-pandoc-attributes"
                | "next-delete-pandoc-metadata"
                | "error-no-value"
                | "error-float"
                | "error-binary"
                | "table-frames-sort-level4"
                | "source-name-plain-short"
                | "source-name-plain-unicode"
                | "source-name-file-short"
                | "source-name-file-long"
                | "source-name-literal-short"
                | "source-name-relative"
                | "source-name-working-directory"
                | "source-name-relative-success"
                | "source-name-relative-missing"
                | "filter-path-missing-directory"
                | "filter-path-non-directory"
                | "filter-path-trailing-slash"
                | "filter-path-trailing-dot"
                | "filter-path-existing-directory"
                | "filter-path-parent-directory"
                | "filter-path-absolute-missing-directory"
                | "filter-path-absolute-trailing-slash"
                | "lua-dump-presence"
                | "lua-lexer-unicode-ascii"
                | "lua-lexer-unicode-no-close"
        ) {
            continue;
        }
        let fs = Arc::new(MemoryVfs::new());
        let path = case
            .get("path")
            .map(text)
            .unwrap_or_else(|| "/upper.lua".into());
        let cwd = case.get("cwd").map(text).unwrap_or_else(|| "/".into());
        let (parent, _) = path.rsplit_once('/').unwrap();
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            (if parent.is_empty() { "/" } else { parent }).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            cwd.as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.md",
            b"a",
            &Default::default(),
        ))
        .unwrap();
        let script = match case.get("script").unwrap() {
            Value::Array(bytes) => bytes
                .iter()
                .map(|value| match value {
                    Value::Number(n) => *n as u8,
                    _ => panic!("script byte expected"),
                })
                .collect(),
            value => text(value).into_bytes(),
        };
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = &path;
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &script,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/saved",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some(cwd),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let control = shell.exec("pandoc -f markdown -t plain /a.md").unwrap();
        assert_eq!(control.exit_code, 0);
        assert_eq!(control.stdout, "a\n");
        let Value::Array(flags) = case.get("flags").unwrap() else {
            panic!()
        };
        let flags = flags
            .iter()
            .map(|value| format!("'{}'", text(value).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        for output in ["", "-o /saved"] {
            let result = shell
                .exec(&format!(
                    "pandoc -f markdown -t plain /a.md {output} {flags}"
                ))
                .unwrap();
            let expected = case.get("stdout").map(text).unwrap_or_else(|| "A\n".into());
            let status = match case.get("status").unwrap() {
                Value::Number(n) => *n as i32,
                _ => panic!(),
            };
            assert_eq!(
                result.exit_code,
                status,
                "{}: {result:?}",
                text(case.get("id").unwrap())
            );
            assert_eq!(
                result.stdout,
                if status == 0 && output.is_empty() {
                    &expected
                } else {
                    ""
                }
            );
            assert_eq!(
                result.stderr,
                case.get("stderr").map(text).unwrap_or_default()
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default()))
                    .unwrap(),
                if status == 0 && !output.is_empty() {
                    expected.as_bytes()
                } else {
                    b"KEEP".as_slice()
                }
            );
        }
    }
}

#[test]
fn filters_reach_text_and_binary_writers() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.md",
        b"hello",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/filter.lua",
        b"function Str(el) return pandoc.Str(el.text:upper()) end",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for format in ["plain", "html", "markdown", "json", "docx", "pdf"] {
        let result = shell
            .exec(&format!(
                "pandoc /a.md -t {format} -L /filter.lua -o /result.{format}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{format}: {result:?}");
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            format!("/result.{format}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        if matches!(format, "docx" | "pdf") {
            let command = if format == "pdf" {
                "pdftotext /result.pdf -"
            } else {
                "pandoc /result.docx -t plain"
            };
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{format}: {result:?}");
            assert!(result.stdout.contains("HELLO"), "{format}: {result:?}");
        } else {
            assert!(
                String::from_utf8(bytes).unwrap().contains("HELLO"),
                "{format}"
            );
        }
    }
}

#[test]
fn filters_receive_and_update_json_metadata() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/a.json", br#"{"pandoc-api-version":[1,23,1,2],"meta":{"title":{"t":"MetaString","c":"Before"}},"blocks":[{"t":"Para","c":[{"t":"Str","c":"a"}]}]}"#, &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/filter.lua", b"function Meta(meta) assert(meta.title=='Before'); meta.title='After'; meta.empty=pandoc.MetaMap({}); return meta end", &Default::default())).unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("pandoc /a.json -t json -L /filter.lua").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let pdf = shell
        .exec("pandoc /a.json -t pdf -M title=Before -L /filter.lua -o /filtered.pdf")
        .unwrap();
    assert_eq!(pdf.exit_code, 0, "{pdf:?}");
    let info = shell.exec("pdfinfo /filtered.pdf").unwrap();
    assert!(
        info.stdout
            .lines()
            .any(|line| line.starts_with("Title:") && line.ends_with("After")),
        "{info:?}"
    );
    let document = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    assert_eq!(
        document.get("meta").unwrap().get("title").unwrap().get("c"),
        Some(&Value::String("After".encode_utf16().collect()))
    );
    assert_eq!(
        document.get("meta").unwrap().get("empty").unwrap().get("c"),
        Some(&Value::Object(Vec::new()))
    );
}

#[test]
fn recorded_pandoc_coroutine_filter() {
    let fs = Arc::new(MemoryVfs::new());
    for (path, content) in [
        (b"/input.md".as_slice(), "input\n"),
        (
            b"/filter.lua".as_slice(),
            "local function audit() local c=coroutine.create(function()coroutine.yield('one');return 'two'end); local a,b=coroutine.resume(c);local x,y=coroutine.resume(c);return tostring(a)..':'..b..':'..tostring(x)..':'..y end\nfunction Str(el) return pandoc.Str(tostring(audit())) end",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("pandoc -f markdown -t plain --lua-filter /filter.lua /input.md")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "true:one:true:two\n");
    assert_eq!(result.stderr, "");
}
