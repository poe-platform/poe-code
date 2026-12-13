use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions, commands::codecs::parse_zip_archive,
};
use std::sync::Arc;

const FORMATS: [(&str, &str); 6] = [
    ("DefaultStyle", "1"),
    ("Decimal", "1"),
    ("LowerAlpha", "a"),
    ("UpperAlpha", "A"),
    ("LowerRoman", "i"),
    ("UpperRoman", "I"),
];
const DELIMITERS: [(&str, &str, &str); 4] = [
    ("DefaultDelim", "", "."),
    ("Period", "", "."),
    ("OneParen", "", ")"),
    ("TwoParens", "(", ")"),
];

fn document(style: &str, delimiter: &str) -> Vec<u8> {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let source = format!(
        r#"{{"pandoc-api-version":[1,23,1],"meta":{{}},"blocks":[{{"t":"OrderedList","c":[[3,{{"t":"{style}"}},{{"t":"{delimiter}"}}],[[{{"t":"Plain","c":[{{"t":"Str","c":"First"}}]}},{{"t":"OrderedList","c":[[7,{{"t":"UpperRoman"}},{{"t":"TwoParens"}}],[[{{"t":"Plain","c":[{{"t":"Str","c":"Nested"}}]}}]]]}},{{"t":"BulletList","c":[[{{"t":"Plain","c":[{{"t":"Str","c":"Bullet"}}]}}]]}}],[{{"t":"Plain","c":[{{"t":"Str","c":"Second"}}]}}]]]}}]}}"#
    );
    let result = shell
        .exec_with_options(
            "pandoc -f json -t odt -o result.odt",
            ExecOptions {
                stdin: Some(source),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/result.odt",
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn odt_numbering_formats_delimiters_and_starts() {
    for (style, format) in FORMATS {
        for (delimiter, prefix, suffix) in DELIMITERS {
            let entries = parse_zip_archive(&document(style, delimiter)).unwrap();
            let part = |name| {
                std::str::from_utf8(&entries.iter().find(|e| e.name == name).unwrap().content)
                    .unwrap()
            };
            let styles = part("styles.xml");
            office_package_rust::xml::parse(styles, None, None).unwrap();
            let content = part("content.xml");
            office_package_rust::xml::parse(content, None, None).unwrap();
            let name = content
                .split("<text:list text:style-name=\"")
                .nth(1)
                .unwrap()
                .split('"')
                .next()
                .unwrap();
            let definition = styles
                .split(&format!("<text:list-style style:name=\"{name}\">"))
                .nth(1)
                .unwrap()
                .split("</text:list-style>")
                .next()
                .unwrap();
            for level in 1..=10 {
                assert!(definition.contains(&format!("<text:list-level-style-number text:level=\"{level}\" style:num-format=\"{format}\" style:num-prefix=\"{prefix}\" style:num-suffix=\"{suffix}\"/>")), "{style}/{delimiter}: {definition}");
            }
            assert!(content.contains("text:start-value=\"3\""));
            assert!(content.contains("text:start-value=\"7\""));
            assert!(content.contains("text:style-name=\"Bullet\""));
            assert!(styles.contains("text:bullet-char=\"•\""));
        }
    }
}

#[test]
#[ignore = "independent interoperability check; requires PANDOC executable"]
fn upstream_pandoc_reads_odt_numbering() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (style, _) in FORMATS {
        for (delimiter, _, _) in DELIMITERS {
            let mut child =
                Command::new(std::env::var("PANDOC").unwrap_or_else(|_| "pandoc".into()))
                    .args(["-f", "odt", "-t", "native"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(&document(style, delimiter))
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let text = String::from_utf8(output.stdout).unwrap();
            let expected_style = if style == "DefaultStyle" {
                "Decimal"
            } else {
                style
            };
            let expected_delimiter = if delimiter == "DefaultDelim" {
                "Period"
            } else {
                delimiter
            };
            assert!(
                text.contains(&format!("( 1 , {expected_style} , {expected_delimiter} )")),
                "{style}/{delimiter}: {text}"
            );
            assert!(text.contains("( 1 , UpperRoman , TwoParens )"), "{text}");
            assert!(text.contains("BulletList"), "{text}");
            for word in ["First", "Nested", "Bullet", "Second"] {
                assert!(text.contains(word), "{text}");
            }
        }
    }
}
