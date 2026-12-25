use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn probe(bytes: &[u8], entries: &str) -> String {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/clip.flv",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!(
            "ffprobe -v error -f flv -show_entries {entries} -of csv=p=0 /clip.flv"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

#[test]
fn sorenson_stream_and_encoded_packet_spans_match_ffprobe() {
    // Recorded FFprobe 6.1.1 and 8.0.1 projection, four 32x32 FLV1 frames.
    let clip = include_bytes!("fixtures/sorenson.flv");
    assert_eq!(
        probe(
            clip,
            "stream=index,codec_name,codec_type,width,height,time_base"
        ),
        "0,flv1,video,32,32,1/1000\n"
    );
    assert_eq!(
        probe(
            clip,
            "packet=codec_type,stream_index,pts,dts,size,pos,flags"
        ),
        "video,0,0,0,1056,212,K__\nvideo,0,40,40,10,1284,___\nvideo,0,80,80,8,1310,___\nvideo,0,120,120,8,1334,___\n"
    );
}

fn tag(clip: &mut Vec<u8>, kind: u8, timestamp: u32, body: &[u8]) {
    clip.push(kind);
    clip.extend_from_slice(&(body.len() as u32).to_be_bytes()[1..]);
    clip.extend_from_slice(&timestamp.to_be_bytes()[1..]);
    clip.push((timestamp >> 24) as u8);
    clip.extend_from_slice(&[0; 3]);
    clip.extend_from_slice(body);
    clip.extend_from_slice(&(body.len() as u32 + 11).to_be_bytes());
}

#[test]
fn avc_and_aac_keep_configuration_and_composition_timestamps() {
    let mut clip = b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec();
    // AVC configuration without an SPS retains the existing default dimensions.
    tag(
        &mut clip,
        9,
        0,
        &[0x17, 0, 0, 0, 0, 1, 66, 0, 30, 0xff, 0xe0, 0],
    );
    tag(&mut clip, 8, 0, &[0xaf, 0, 0x12, 0x10]);
    tag(&mut clip, 9, 10, &[0x17, 1, 0, 0, 5, 0, 0, 0, 1, 0x65]);
    tag(&mut clip, 8, 10, &[0xaf, 1, 0x21, 0x10]);
    tag(
        &mut clip,
        9,
        50,
        &[0x27, 1, 0xff, 0xff, 0xfb, 0, 0, 0, 1, 0x41],
    );
    tag(&mut clip, 9, 90, &[0x17, 2, 0, 0, 0]);
    assert_eq!(
        probe(&clip, "stream=codec_name,codec_type,time_base"),
        "h264,video,1/1000\naac,audio,1/1000\n"
    );
    assert_eq!(
        probe(&clip, "packet=codec_type,pts,dts,size,flags"),
        "video,15,10,5,K__\nvideo,45,50,5,___\naudio,10,10,2,K__\n"
    );
}

#[test]
fn sorenson_picture_size_codes_and_extended_header_offsets() {
    for (code, width, height) in [
        (0, 32, 24),
        (1, 640, 480),
        (2, 352, 288),
        (3, 176, 144),
        (4, 128, 96),
        (5, 320, 240),
        (6, 160, 120),
    ] {
        let mut picture = vec![0; 9];
        let mut at = 0;
        let mut write = |value: u32, count| {
            for bit in (0..count).rev() {
                picture[at / 8] |= ((value >> bit & 1) as u8) << (7 - at % 8);
                at += 1;
            }
        };
        write(1, 17); // Picture start code.
        write(1, 5); // Sorenson version.
        write(0, 8); // Temporal reference.
        write(code, 3);
        if code < 2 {
            let bits = if code == 0 { 8 } else { 16 };
            write(width, bits);
            write(height, bits);
        }
        // An extended FLV header and skipped script tag must not shift packet positions.
        let mut clip = b"FLV\x01\x01\0\0\0\x0d\0\0\0\0\0\0\0\0".to_vec();
        tag(&mut clip, 18, 0, &[0; 3]);
        let pos = clip.len();
        tag(
            &mut clip,
            9,
            0x01000028,
            &[&[0x12], picture.as_slice()].concat(),
        );
        assert_eq!(
            probe(&clip, "stream=width,height"),
            format!("{width},{height}\n")
        );
        assert_eq!(
            probe(&clip, "packet=pts,dts,size,pos"),
            format!("16777256,16777256,9,{pos}\n")
        );
    }
}

#[test]
fn truncated_sorenson_picture_header_does_not_invent_dimensions() {
    let mut clip = b"FLV\x01\x01\0\0\0\x09\0\0\0\0".to_vec();
    tag(&mut clip, 9, 0, &[0x12, 0, 0]);
    assert_eq!(probe(&clip, "stream=codec_name,width,height"), "flv1\n");
    assert_eq!(probe(&clip, "packet=size,pos"), "2,13\n");
}
