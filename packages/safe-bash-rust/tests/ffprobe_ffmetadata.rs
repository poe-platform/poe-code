use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn probe(input: &str, args: &str) -> Value {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/metadata.txt",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("ffprobe -v error -of json {args}"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    serde_json::from_str(&result.stdout).unwrap()
}

// FFprobe 6.1.1 and 8.0.1 agree: metadata does not imply a media stream.
#[test]
fn ffmetadata_without_stream_sections_has_no_streams_or_packets() {
    let input =
        ";FFMETADATA1\ntitle=Album\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=400\ntitle=Intro\n";
    for source in [
        "-f ffmetadata /metadata.txt",
        "/metadata.txt",
        "-f ffmetadata - < /metadata.txt",
    ] {
        let actual = probe(input, &format!("-show_streams -show_packets {source}"));
        assert_eq!(actual, json!({"streams": [], "packets": []}), "{source}");
    }
}

#[test]
fn ffmetadata_preserves_data_streams_chapter_clocks_and_scoped_tags() {
    let input = concat!(
        ";FFMETADATA1\ntitle=Album\n",
        "[STREAM]\ntitle=First\n",
        "[CHAPTER]\nTIMEBASE=2/50\nSTART=3\nEND=6\ntitle=Intro\n",
        "[STREAM]\ntitle=Second\n"
    );
    let entries = "-show_packets -show_entries stream=index,codec_type:stream_tags:chapter:format=nb_streams,format_name,duration:format_tags";
    let actual = probe(input, &format!("{entries} /metadata.txt"));
    assert_eq!(
        actual,
        json!({
            "packets": [],
            "programs": [],
            "stream_groups": [],
            "streams": [
                {"index": 0, "codec_type": "data", "tags": {"title": "First"}},
                {"index": 1, "codec_type": "data", "tags": {"title": "Second"}}
            ],
            "chapters": [{"id": 0, "time_base": "2/50", "start": 3,
                "start_time": "0.120000", "end": 6, "end_time": "0.240000", "tags": {"title": "Intro"}}],
            "format": {"nb_streams": 2, "format_name": "ffmetadata", "duration": "0.240000", "tags": {"title": "Album"}}
        })
    );
    for (selection, streams) in [
        (
            "d:1",
            json!([{"index": 1, "codec_type": "data", "tags": {"title": "Second"}}]),
        ),
        ("v", json!([])),
    ] {
        let selected = probe(
            input,
            &format!("{entries} -select_streams {selection} /metadata.txt"),
        );
        assert_eq!(selected["streams"], streams);
        assert_eq!(selected["format"], actual["format"]);
        assert_eq!(selected["chapters"], actual["chapters"]);
    }
}

#[test]
fn ffmetadata_preserves_escaped_tags_and_case_insensitive_replacements() {
    let input = concat!(
        ";FFMETADATA1\r\ntitle=Global\r\n",
        "[STREAM]\ntitle=Old\nlanguage=fra\nTiTle=Track\n",
        "x\\=key=one\\=two\\;three\\#four\\\\five\n",
        "comment=first\\\nsecond\n",
        "[CHAPTER]\nTIMEBASE=1/48000\nSTART=14401\nEND=14449\ntitle=Beat\n",
        "[STREAM]\n"
    );
    let actual = probe(
        input,
        "-show_entries stream=index,codec_type:stream_tags:chapter:format_tags /metadata.txt",
    );
    assert_eq!(
        actual["streams"],
        json!([
            {"index": 0, "codec_type": "data", "tags": {
                "language": "fra", "TiTle": "Track", "x=key": "one=two;three#four\\five", "comment": "first\nsecond"
            }},
            {"index": 1, "codec_type": "data"}
        ])
    );
    assert_eq!(actual["format"]["tags"], json!({"title": "Global"}));
    assert_eq!(
        actual["chapters"][0],
        json!({
            "id": 0, "time_base": "1/48000", "start": 14401, "start_time": "0.300021",
            "end": 14449, "end_time": "0.301021", "tags": {"title": "Beat"}
        })
    );
}

#[test]
fn ffmetadata_empty_inventory_has_no_duration_or_combined_records() {
    for input in [";FFMETADATA1\n", ";FFMETADATA1\ntitle=Album\n"] {
        let actual = probe(
            input,
            "-show_streams -show_packets -show_frames -show_chapters -show_entries format=nb_streams,format_name,duration -count_packets -count_frames /metadata.txt",
        );
        assert_eq!(
            actual,
            json!({
                "streams": [], "packets_and_frames": [], "chapters": [],
                "format": {"nb_streams": 0, "format_name": "ffmetadata"}
            })
        );
    }
}

#[test]
fn ffmetadata_rejects_metadata_that_exceeds_the_memory_budget() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let input = format!(";FFMETADATA1\n{}", "[STREAM]\n".repeat(100));
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/metadata.txt",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec("ffprobe -v error -show_streams -of json /metadata.txt")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
    assert!(
        result.stderr.contains("FFmetadata exceeds memory budget"),
        "{}",
        result.stderr
    );
}
