use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/two.mka",
        include_bytes!("../fixtures/two-audio-metadata.mka"),
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    assert!(!result.used_typescript_bridge);
    result.stdout
}

fn tag(shell: &mut Shell, path: &str, selection: &str, entry: &str) -> String {
    run(
        shell,
        &format!("ffprobe -v error {selection} -show_entries {entry} -of default=nw=1:nk=1 {path}"),
    )
}

#[test]
fn stream_title_does_not_replace_the_recording_title() {
    let mut shell = shell();
    run(
        &mut shell,
        "ffmpeg -v error -i /two.mka -map 0:a -c copy -metadata:s:a:1 title=Interpreter /result.mka",
    );
    assert_eq!(
        tag(&mut shell, "/result.mka", "", "format_tags=title"),
        "Training\n"
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:0",
            "stream_tags=title"
        ),
        ""
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:1",
            "stream_tags=title"
        ),
        "Interpreter\n"
    );
}

#[test]
fn language_changes_only_the_selected_audio_stream() {
    let mut shell = shell();
    let original = tag(
        &mut shell,
        "/two.mka",
        "-select_streams a:1",
        "stream_tags=language",
    );
    run(
        &mut shell,
        "ffmpeg -v error -i /two.mka -map 0:a -c copy -metadata:s:a:0 language=fra /result.mka",
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:0",
            "stream_tags=language"
        ),
        "fra\n"
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:1",
            "stream_tags=language"
        ),
        original
    );
    assert_eq!(
        tag(&mut shell, "/result.mka", "", "format_tags=title"),
        "Training\n"
    );
}

#[test]
fn stream_metadata_uses_output_order_and_last_matching_override() {
    let mut shell = shell();
    run(
        &mut shell,
        "ffmpeg -v error -i /two.mka -map 0:a:1 -map 0:a:0 -c copy -metadata:s title=Audio -metadata:s:a:1 title=Second -metadata:s:0 title=First -metadata title=Session /result.mka",
    );
    assert_eq!(
        tag(&mut shell, "/result.mka", "", "format_tags=title"),
        "Session\n"
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:0",
            "stream_tags=title"
        ),
        "First\n"
    );
    assert_eq!(
        tag(
            &mut shell,
            "/result.mka",
            "-select_streams a:1",
            "stream_tags=title"
        ),
        "Second\n"
    );
    run(
        &mut shell,
        "ffmpeg -v error -i /result.mka -map 0:a:1 -map 0:a:0 -c copy -metadata:s:a:1 title= /cleared.mka",
    );
    assert_eq!(
        tag(
            &mut shell,
            "/cleared.mka",
            "-select_streams a:0",
            "stream_tags=title"
        ),
        "Second\n"
    );
    assert_eq!(
        tag(
            &mut shell,
            "/cleared.mka",
            "-select_streams a:1",
            "stream_tags=title"
        ),
        ""
    );
    assert_eq!(
        tag(&mut shell, "/cleared.mka", "", "format_tags=title"),
        "Session\n"
    );
}
