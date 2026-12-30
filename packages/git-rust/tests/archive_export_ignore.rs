use git_rust::{CliResult, MemoryFs, execute_git_cli};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};

const ATTRIBUTES: &str = r#"# release exclusions
omit.txt export-ignore
drafts/ export-ignore
drafts/keep.txt -export-ignore
*.tmp export-ignore
notes/*.txt export-ignore
notes/keep.txt -export-ignore
notes/valued.txt export-ignore=false
notes/reset.txt !export-ignore
/root.txt export-ignore
pattern[0-9].txt export-ignore
"#;
const NESTED_ATTRIBUTES: &str = r#"*.txt export-ignore
keep.txt -export-ignore
other.txt !export-ignore
"#;
const FILES: &[&str] = &[
    "keep.txt",
    "omit.txt",
    "scratch.tmp",
    "drafts/file.txt",
    "drafts/keep.txt",
    "notes/keep.txt",
    "notes/omit.txt",
    "notes/deep/keep.txt",
    "notes/deep/omit.txt",
    "notes/deep/scratch.tmp",
    "notes/deep/other.txt",
    "notes/valued.txt",
    "notes/reset.txt",
    "notes/deep/root.txt",
    "root.txt",
    "pattern1.txt",
    "patternx.txt",
];

fn ok(fs: &MemoryFs, cwd: &str, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, cwd, args);
    assert_eq!(result.exit_code, 0, "{cwd} {args:?}: {}", result.stderr);
    result
}

fn contents(path: &str) -> Vec<u8> {
    match path {
        ".gitattributes" => ATTRIBUTES.as_bytes().to_vec(),
        "notes/deep/.gitattributes" => NESTED_ATTRIBUTES.as_bytes().to_vec(),
        _ => [path.as_bytes(), b"\n\0\xff"].concat(),
    }
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, "/repo", &["init", "-b", "main"]);
    for path in FILES {
        fs.write(&format!("/repo/{path}"), &contents(path));
    }
    ok(&fs, "/repo", &["add", "."]);
    ok(&fs, "/repo", &["commit", "-m", "base"]);
    fs.write_str("/repo/.gitattributes", ATTRIBUTES);
    fs.write_str("/repo/notes/deep/.gitattributes", NESTED_ATTRIBUTES);
    ok(&fs, "/repo", &["add", "."]);
    ok(&fs, "/repo", &["commit", "-m", "attributes"]);
    // Neither the working tree nor the index supplies archive attributes.
    fs.write_str("/repo/.gitattributes", "* export-ignore\n");
    fs.write_str("/repo/notes/deep/.gitattributes", "* -export-ignore\n");
    ok(&fs, "/repo", &["add", "."]);
    fs.write_str("/repo/keep.txt", "dirty\n");
    fs
}

fn entries(bytes: &[u8], format: &str) -> BTreeMap<String, Vec<u8>> {
    let mut entries = BTreeMap::new();
    if format == "zip" {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            if entry.is_dir() {
                continue;
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).unwrap();
            assert!(entries.insert(entry.name().to_string(), content).is_none());
        }
    } else {
        for entry in tar::Archive::new(bytes).entries().unwrap() {
            let mut entry = entry.unwrap();
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let name = entry.path().unwrap().to_string_lossy().into_owned();
            let mut content = Vec::new();
            entry.read_to_end(&mut content).unwrap();
            assert!(entries.insert(name, content).is_none());
        }
    }
    entries
}

#[test]
fn archives_match_recorded_export_attributes_and_path_selection() {
    let fs = repository();
    for line in include_str!("fixtures/archive-export-ignore.tsv")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split('\t').collect();
        let [revision, directory, paths, names] = fields.as_slice() else {
            panic!("invalid fixture: {line}")
        };
        for format in ["tar", "zip"] {
            for prefix in ["", "release/"] {
                let format_arg = format!("--format={format}");
                let prefix_arg = format!("--prefix={prefix}");
                let mut args = vec!["archive", &format_arg, &prefix_arg, revision];
                args.extend(paths.split(',').filter(|path| !path.is_empty()));
                let cwd = if directory.is_empty() {
                    "/repo".to_string()
                } else {
                    format!("/repo/{directory}")
                };
                let result = ok(&fs, &cwd, &args);
                let bytes = result
                    .stdout_bytes
                    .unwrap_or_else(|| result.stdout.into_bytes());
                let expected: BTreeMap<_, _> = names
                    .split(',')
                    .filter(|name| !name.is_empty())
                    .map(|name| {
                        let source = if directory.is_empty() {
                            name.to_string()
                        } else {
                            format!("{directory}/{name}")
                        };
                        (format!("{prefix}{name}"), contents(&source))
                    })
                    .collect();
                assert_eq!(entries(&bytes, format), expected, "{cwd} {args:?}");
                args.extend(["-o", "/repo/release.archive"]);
                ok(&fs, &cwd, &args);
                assert_eq!(fs.read("/repo/release.archive").unwrap(), bytes);
            }
        }
    }
}
