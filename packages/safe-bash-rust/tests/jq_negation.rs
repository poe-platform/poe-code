use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unary_negation_matches_jq_1_8_2_without_fallback() {
    // Recorded jq 1.8.2 output, including jq.test:1481, 1997 and 2005.
    for (filter, expected) in [
        (r#""foo" | try -.? catch ."#, r#""string (\"foo\") cannot be negated""#),
        (r#""very-long-long-long-long-string" | try -. catch ."#, r#""string (\"very-long-long-long-long...\") cannot be negated""#),
        (r#""x" * range(0; 12; 2) + "☆" * 8 | try -. catch ."#, r#""string (\"☆☆☆☆☆☆☆☆\") cannot be negated"
"string (\"xx☆☆☆☆☆☆☆☆\") cannot be negated"
"string (\"xxxx☆☆☆☆☆☆...\") cannot be negated"
"string (\"xxxxxx☆☆☆☆☆☆...\") cannot be negated"
"string (\"xxxxxxxx☆☆☆☆☆...\") cannot be negated"
"string (\"xxxxxxxxxx☆☆☆☆...\") cannot be negated""#),
        (r#""a" * 27 | try -. catch ."#, r#""string (\"aaaaaaaaaaaaaaaaaaaaaaaaaaa\") cannot be negated""#),
        (r#""a" * 28 | try -. catch ."#, r#""string (\"aaaaaaaaaaaaaaaaaaaaaaaa...\") cannot be negated""#),
        (r#""😀" * 8 | try -. catch ."#, r#""string (\"😀😀😀😀😀😀...\") cannot be negated""#),
        (r#""\n" * 16 | try -. catch ."#, r#""string (\"\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n...\") cannot be negated""#),
        (r#"(null, true, false, [], {}) | try -. catch ."#, r#""null (null) cannot be negated"
"boolean (true) cannot be negated"
"boolean (false) cannot be negated"
"array ([]) cannot be negated"
"object ({}) cannot be negated""#),
        (r#"[range(20)] | try -. catch ."#, r#""array ([0,1,2,3,4,5,6,7,8,9,10,1...]) cannot be negated""#),
        (r#"{a: "x" * 40} | try -. catch ."#, r#""object ({\"a\":\"xxxxxxxxxxxxxxxxxxx...}) cannot be negated""#),
        ("(2, -3, 1.5) | try -. catch .", "-2\n3\n-1.5"),
        (r#"[0,-0,0.0,-0.0,(-0.0|-.),-(0.0+0),(0.0+0)]"#, r#"[0,0,0.0,0.0,0.0,-0,0]"#),
        (r#"[(-0.0*1),(0.0*1),(-(0.0+0)*1)]"#, r#"[0,0,-0]"#),
        (r#"[(-0.0+0),(-0.0*1),(-0.0|fabs),(-0.0|tostring)]"#, r#"[0,0,0,"0.0"]"#),
        (r#"[-0e5,-0e-999,-1e-999, -(1e-999), -(-1e-999), -1.200]"#, r#"[0E+5,0E-999,-1E-999,-1E-999,1E-999,-1.200]"#),
        (r#"["-0.0","0.0","-0E+5","1e-999"]|map(fromjson|[.,-.,(-.|tostring)])"#, r#"[[-0.0,0.0,"0.0"],[0.0,0.0,"0.0"],[-0E+5,0E+5,"0E+5"],[1E-999,-1E-999,"-1E-999"]]"#),
        (r#"["foo" | (-.)?]"#, "[]"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions { mode: BackendMode::NativeOnly, ..ShellOptions::default() },
        );
        let result = shell.exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default()).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
