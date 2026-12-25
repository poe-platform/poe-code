use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn probe(bytes: &[u8], entries: &str) -> String {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/clip.avi",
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
            "ffprobe -v error -f avi -show_entries {entries} -of csv=p=0 /clip.avi"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

#[test]
fn avi_video_uses_header_ticks_instead_of_a_90khz_clock() {
    // Recorded FFprobe 6.1.1 and 8.0.1 output: four MPEG-4 frames at 25 fps.
    let clip = include_bytes!("fixtures/avi-clock.avi");
    assert_eq!(
        probe(clip, "stream=time_base,duration_ts,duration"),
        "1/25,4,0.160000\n"
    );
    assert_eq!(
        probe(clip, "packet=pts,dts,duration,duration_time"),
        "0,0,1,0.040000\n1,1,1,0.040000\n2,2,1,0.040000\n3,3,1,0.040000\n"
    );
}

#[test]
fn avi_fractional_and_slow_video_preserve_the_exact_header_rational() {
    for (scale, rate, clock, frame_time, duration) in [
        (1001u32, 30000u32, "1001/30000", "0.033367", "0.133467"),
        (1001, 24000, "1001/24000", "0.041708", "0.166833"),
        (2, 50, "1/25", "0.040000", "0.160000"),
        (2, 1, "2/1", "2.000000", "8.000000"),
    ] {
        let mut clip = include_bytes!("fixtures/avi-clock.avi").to_vec();
        clip[128..132].copy_from_slice(&scale.to_le_bytes());
        clip[132..136].copy_from_slice(&rate.to_le_bytes());
        assert_eq!(
            probe(&clip, "stream=time_base,duration_ts,duration"),
            format!("{clock},4,{duration}\n")
        );
        assert_eq!(
            probe(&clip, "packet=pts,dts,duration,duration_time"),
            format!(
                "0,0,1,{frame_time}\n1,1,1,{frame_time}\n2,2,1,{frame_time}\n3,3,1,{frame_time}\n"
            )
        );
        assert_eq!(probe(&clip, "format=duration"), format!("{duration}\n"));
    }
}

#[test]
fn avi_fractional_frame_timestamps_keep_seconds_and_ticks_consistent() {
    let mut clip = include_bytes!("fixtures/avi-clock.avi").to_vec();
    clip[128..132].copy_from_slice(&1001u32.to_le_bytes());
    clip[132..136].copy_from_slice(&30000u32.to_le_bytes());
    assert_eq!(
        probe(
            &clip,
            "frame=pts,pts_time,pkt_dts,pkt_duration,pkt_duration_time"
        ),
        "0,0.000000,0,1,0.033367\n1,0.033367,1,1,0.033367\n2,0.066733,2,1,0.033367\n3,0.100100,3,1,0.033367\n"
    );
}

#[test]
fn avi_aac_preserves_the_audio_header_clock() {
    // FFmpeg 6.1.1: -f lavfi -i sine=frequency=440:sample_rate=44100:duration=0.05 -c:a aac -f avi.
    let clip = include_bytes!("fixtures/avi-clock-aac.avi");
    assert_eq!(
        probe(clip, "stream=codec_type,time_base,duration_ts,duration"),
        "audio,256/11025,4,0.092880\n"
    );
    let packets = probe(clip, "packet=pts,dts,duration,duration_time");
    // The native AAC parser does not report a duration for its first packet.
    // The following packets retain one stream tick per AAC frame.
    assert_eq!(
        packets.lines().skip(1).collect::<Vec<_>>(),
        ["1,1,1,0.023220", "2,2,1,0.023220", "3,3,1,0.023220",]
    );
}

#[test]
fn avi_pcm_packet_duration_counts_samples_not_chunks() {
    fn chunk(tag: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
        let mut out = [tag.as_slice(), &(bytes.len() as u32).to_le_bytes(), bytes].concat();
        if !bytes.len().is_multiple_of(2) {
            out.push(0);
        }
        out
    }
    let mut header = [0u8; 56];
    header[..4].copy_from_slice(b"auds");
    for (at, value) in [(20, 1u32), (24, 48000), (32, 9), (44, 4)] {
        header[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    let mut format = [0u8; 16];
    format[..2].copy_from_slice(&1u16.to_le_bytes());
    format[2..4].copy_from_slice(&2u16.to_le_bytes());
    format[4..8].copy_from_slice(&48000u32.to_le_bytes());
    format[8..12].copy_from_slice(&192000u32.to_le_bytes());
    format[12..14].copy_from_slice(&4u16.to_le_bytes());
    format[14..16].copy_from_slice(&16u16.to_le_bytes());
    let stream = [
        b"strl".to_vec(),
        chunk(b"strh", &header),
        chunk(b"strf", &format),
    ]
    .concat();
    let headers = [b"hdrl".to_vec(), chunk(b"LIST", &stream)].concat();
    let movie = [
        b"movi".to_vec(),
        chunk(b"00wb", &[0; 12]),
        chunk(b"00wb", &[0; 24]),
    ]
    .concat();
    let clip = chunk(
        b"RIFF",
        &[
            b"AVI ".to_vec(),
            chunk(b"LIST", &headers),
            chunk(b"LIST", &movie),
        ]
        .concat(),
    );
    assert_eq!(probe(&clip, "stream=time_base"), "1/48000\n");
    assert_eq!(
        probe(&clip, "packet=pts,dts,duration,duration_time"),
        "0,0,3,0.000063\n3,3,6,0.000125\n"
    );
}
