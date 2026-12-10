use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn opus_copy_matches_ffmpeg_packet_selection_and_timing() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/matroska-copy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |v: &Value| {
        let Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    for (index, case) in cases.iter().enumerate() {
        let Some(Value::Array(checks)) = case.get("checks") else {
            continue;
        };
        let input =
            safe_bash_rust::commands::archive::base64_decode(&text(case.get("input").unwrap()))
                .unwrap();
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.webm",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for (step, check) in checks.iter().enumerate() {
            let command = text(check.get("command").unwrap());
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert_eq!(
                result.stdout,
                text(check.get("stdout").unwrap()),
                "case {index}, step {step}: {command}"
            );
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.webm",
                &Default::default()
            ))
            .unwrap(),
            input
        );
    }
}

fn element(id: u32, body: &[u8]) -> Vec<u8> {
    let tag = id.to_be_bytes();
    let mut bytes = tag[tag.iter().position(|&b| b != 0).unwrap()..].to_vec();
    let width = (1..=8)
        .find(|&n| body.len() < (1usize << (7 * n)) - 1)
        .unwrap();
    let size = ((body.len() as u64) | (1u64 << (7 * width))).to_be_bytes();
    bytes.extend_from_slice(&size[8 - width..]);
    bytes.extend_from_slice(body);
    bytes
}

fn integer(id: u32, n: u64) -> Vec<u8> {
    let bytes = n.to_be_bytes();
    element(
        id,
        &bytes[bytes.iter().position(|&b| b != 0).unwrap_or(7)..],
    )
}

fn fixture(opus: bool) -> Vec<u8> {
    fixture_with(
        if opus {
            &[0, 20, 40, 60, 80, 100]
        } else {
            &[0, 83, 167, 250, 333, 417, 500, 583]
        },
        opus.then_some(b"OpusHead\x01\x01\x38\x01\x80\xbb\x00\x00\x00\x00\x00"),
    )
}

fn fixture_with(stamps: &[u16], head: Option<&[u8]>) -> Vec<u8> {
    let opus = head.is_some();
    let mut track = integer(0xd7, 1);
    track.extend(integer(0x83, if opus { 2 } else { 1 }));
    track.extend(element(0x86, if opus { b"A_OPUS" } else { b"V_VP8" }));
    track.extend(integer(
        0x23e383,
        if opus { 20_000_000 } else { 83_333_333 },
    ));
    if let Some(head) = head {
        track.extend(element(0x63a2, head));
        track.extend(integer(
            0x56aa,
            u64::from(u16::from_le_bytes([head[10], head[11]])) * 1_000_000_000 / 48000,
        ));
        track.extend(integer(0x56bb, 80_000_000));
        let mut audio = element(0xb5, &48000f64.to_be_bytes());
        audio.extend(integer(0x9f, u64::from(head[9])));
        track.extend(element(0xe1, &audio));
    } else {
        let mut video = integer(0xb0, 16);
        video.extend(integer(0xba, 16));
        track.extend(element(0xe0, &video));
    }
    let mut cluster = integer(0xe7, 0);
    for stamp in stamps {
        let mut block = vec![0x81, (stamp >> 8) as u8, *stamp as u8, 0x80];
        block.extend_from_slice(if opus { &[0xf8, 0xff, 0xfe] } else { &[0x10] });
        cluster.extend(element(0xa3, &block));
    }
    let mut segment = element(0x1549a966, &integer(0x2ad7b1, 1_000_000));
    segment.extend(element(0x1654ae6b, &element(0xae, &track)));
    segment.extend(element(0x1f43b675, &cluster));
    let mut bytes = element(0x1a45dfa3, &element(0x4282, b"webm"));
    bytes.extend(element(0x18538067, &segment));
    bytes
}

#[test]
fn opus_packet_timestamps_include_codec_delay() {
    for (preskip, delay) in [(0u16, 0), (312, 7), (640, 13)] {
        let mut head = b"OpusHead\x01\x01\x38\x01\x80\xbb\x00\x00\x00\x00\x00".to_vec();
        head[10..12].copy_from_slice(&preskip.to_le_bytes());
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.webm",
            &fixture_with(&[0, 21, 41], Some(&head)),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ffprobe -v error -select_streams a:0 -show_packets -show_entries packet=pts,dts -of csv=p=0 /input.webm").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let expected: String = [0, 21, 41]
            .iter()
            .map(|stamp| format!("{0},{0}\n", stamp - delay))
            .collect();
        assert_eq!(result.stdout, expected, "pre-skip {preskip}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn webm_copy_preserves_fractional_frame_cadence() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.webm",
        &fixture(false),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("ffmpeg -ss 0 -i /input.webm -t 0.5 -map 0:v -c copy /clip.webm")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell.exec("ffprobe -v error -select_streams v:0 -show_packets -show_entries packet=pts -of csv=p=0 /clip.webm").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let actual: Vec<i64> = result
        .stdout
        .lines()
        .map(|line| line.trim().parse().unwrap())
        .collect();
    assert_eq!(actual, [0, 83, 167, 250, 333, 417]);
}

#[test]
fn webm_copy_keeps_opus_decoder_configuration() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.webm",
        &fixture(true),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("ffmpeg -ss 0 -i /input.webm -t 0.1 -map 0:a -c copy /clip.webm")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let clip = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/clip.webm",
        &Default::default(),
    ))
    .unwrap();
    for expected in [
        element(
            0x63a2,
            b"OpusHead\x01\x01\x38\x01\x80\xbb\x00\x00\x00\x00\x00",
        ),
        integer(0x56aa, 6_500_000),
        integer(0x56bb, 80_000_000),
    ] {
        assert!(
            clip.windows(expected.len()).any(|bytes| bytes == expected),
            "Missing Opus configuration element: {expected:x?}"
        );
    }
}

#[test]
fn webm_copy_preserves_gaps_and_reordered_presentation_times() {
    for stamps in [
        &[7, 90, 174, 340, 424, 600][..],
        &[7, 174, 90, 257, 424, 340][..],
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.webm",
            &fixture_with(stamps, None),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("ffmpeg -ss 0 -i /input.webm -t 1 -map 0:v -c copy /clip.webm")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell.exec("ffprobe -v error -select_streams v:0 -show_packets -show_entries packet=pts -of csv=p=0 /clip.webm").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let actual: Vec<i64> = result
            .stdout
            .lines()
            .map(|line| line.trim().parse().unwrap())
            .collect();
        let mut expected: Vec<i64> = stamps.iter().map(|&s| i64::from(s)).collect();
        expected.sort();
        assert_eq!(actual.len(), expected.len());
        // Containers may shift every stream together. Relative packet times
        // must retain gaps and presentation order through materialization.
        let shift = actual[0] - expected[0];
        assert_eq!(
            actual,
            expected.iter().map(|pts| pts + shift).collect::<Vec<_>>()
        );
    }
}

#[test]
fn opus_mapping_gain_and_preskip_survive_mp4_and_webm() {
    for head in [
        b"OpusHead\x01\x02\x00\x00\x44\xac\x00\x00\x00\xff\x00".as_slice(),
        b"OpusHead\x01\x06\x80\x02\x80\xbb\x00\x00\x34\x12\x01\x04\x02\x00\x04\x01\x02\x03\x05"
            .as_slice(),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.webm",
            &fixture_with(&[0, 20, 40, 60, 80, 100], Some(head)),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("ffmpeg -ss 0 -i /input.webm -t 0.1 -c copy /clip.mp4")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let mut dops = b"dOps".to_vec();
        dops.extend_from_slice(&[
            0, head[9], head[11], head[10], head[15], head[14], head[13], head[12], head[17],
            head[16],
        ]);
        dops.extend_from_slice(&head[18..]);
        assert!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/clip.mp4",
                &Default::default()
            ))
            .unwrap()
            .windows(dops.len())
            .any(|b| b == dops)
        );
        let result = shell
            .exec("ffmpeg -i /clip.mp4 -c copy /clip.webm")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let clip = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/clip.webm",
            &Default::default(),
        ))
        .unwrap();
        let delay = u64::from(u16::from_le_bytes([head[10], head[11]])) * 1_000_000_000 / 48000;
        for expected in [
            element(0x63a2, head),
            integer(0x56aa, delay),
            integer(0x56bb, 80_000_000),
        ] {
            assert!(
                clip.windows(expected.len()).any(|b| b == expected),
                "Missing {expected:x?}"
            );
        }
    }
}

#[test]
fn invalid_opus_configuration_preserves_input_and_destination() {
    for head in [
        b"OpusHead\x01\x00\x38\x01\x80\xbb\x00\x00\x00\x00\x00".as_slice(),
        b"OpusHead\x01\x06\x38\x01\x80\xbb\x00\x00\x00\x00\x00".as_slice(),
        b"OpusHead\x01\x06\x38\x01\x80\xbb\x00\x00\x00\x00\x01".as_slice(),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = fixture_with(&[0, 20, 40], Some(head));
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.webm",
            &input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.mp4",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("ffmpeg -y -i /input.webm -c copy /output.mp4")
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result.stderr.contains("Invalid Opus channel configuration"),
            "{}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.webm",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.mp4",
                &Default::default()
            ))
            .unwrap(),
            b"keep"
        );
    }
}
