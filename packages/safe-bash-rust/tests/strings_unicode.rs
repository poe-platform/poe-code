use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn four_byte_escapes_match_gnu_historical_calculation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU binutils 2.44 output; escapes are not canonical scalars.
    // Cover every four-byte lead, U+1F600, U+10FFFF, and neighboring BMP bytes.
    const INPUT: &[u8] = &[
        65, 0xf0, 0x9f, 0x98, 0x80, 0xf1, 0x80, 0x80, 0x80, 0xf2, 0x80, 0x80, 0x80, 0xf3, 0x80,
        0x80, 0x80, 0xf4, 0x80, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf, 66, 0xf5, 0x80, 0x80, 0x80,
        0xf6, 0x80, 0x80, 0x80, 0xf7, 0x80, 0x80, 0x80, 90, 0, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0,
    ];
    for mode in ["escape", "e", "highlight", "h", "hex", "invalid"] {
        let expected = match mode {
            "hex" => "      0 A<0xf09f9880><0xf1808080><0xf2808080><0xf3808080><0xf4808080><0xf48fbfbf>B<0xf5808080><0xf6808080><0xf7808080>Z\n     28 <0xc3a9><0xe282ac>\n",
            "invalid" => "      0 A\n     19 B\n     26 Z\n",
            _ => "      0 A\\u07c600\\u400000\\u800000\\uc00000\\u1000000\\u103cfffB\\u1400000\\u1800000\\u1c00000Z\n     28 \\u00e9\\u20ac\n",
        };
        for chunk_size in [1, 3, INPUT.len()] {
            let result = shell
                .exec_with_stream(
                    &format!("LC_ALL=C TZ=UTC strings -n 1 -U {mode} -t x"),
                    INPUT.chunks(chunk_size).map(|chunk| Ok(chunk.to_vec())),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
            assert_eq!(result.stdout, expected, "{mode}, chunk size {chunk_size}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }

    const MINIMIZED: &[u8] = b"A\xf4\x8f\xbf\xbfB\xf5\x80\x80\x80Z\0";
    for (max_input_bytes, max_output_bytes, limit) in [
        (12, 30, None),
        (11, 30, Some("maxInputBytes")),
        (12, 29, Some("maxOutputBytes")),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "strings -n 1 -U escape -t x",
            MINIMIZED.chunks(3).map(|chunk| Ok(chunk.to_vec())),
        );
        if let Some(limit) = limit {
            let error = result.unwrap_err();
            assert!(error.contains(limit), "{error}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, "      0 A\\u103cfffB\\u1400000Z\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
