use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// FFmpeg 6.1.1: -f lavfi -i testsrc2=size=720x576:rate=25:duration=0.08
// -threads 1 -c:v mpeg2video -pix_fmt yuv422p -g 1 -f mxf.
// Projection independently recorded with FFprobe 6.1.1 and 8.0.1.
const CLIP: &[u8] = include_bytes!("fixtures/mxf-mpeg2.mxf");

fn probe(bytes: &[u8], args: &str) -> String {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/clip.bin",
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
        .exec(&format!("ffprobe -v error {args} -of csv=p=0 /clip.bin"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

#[test]
fn mxf_mpeg2_stream_and_packet_projection() {
    for format in ["-f mxf", ""] {
        assert_eq!(
            probe(
                CLIP,
                &format!(
                    "{format} -show_entries stream=index,codec_name,codec_type,width,height,time_base"
                )
            ),
            "0,mpeg2video,video,720,576,1/25\n"
        );
        assert_eq!(
            probe(
                CLIP,
                &format!(
                    "{format} -show_entries packet=codec_type,stream_index,pts,dts,duration,duration_time,size,pos"
                )
            ),
            "video,0,0,-1,1,0.040000,31417,6144\nvideo,0,1,0,1,0.040000,41967,38400\n"
        );
    }
}

#[test]
fn mxf_run_in_keeps_absolute_packet_positions() {
    let mut clip = vec![0; 31];
    clip.extend_from_slice(CLIP);
    assert_eq!(probe(&clip, "-show_entries packet=pos"), "6175\n38431\n");
}

#[test]
fn mxf_fractional_edit_rate_uses_one_tick_per_packet() {
    let mut clip = CLIP.to_vec();
    let field = [0x4b, 1, 0, 8, 0, 0, 0, 25, 0, 0, 0, 1];
    let offsets: Vec<_> = clip
        .windows(field.len())
        .enumerate()
        .filter_map(|(i, b)| (b == field).then_some(i))
        .collect();
    for offset in offsets {
        clip[offset + 4..offset + 8].copy_from_slice(&30000u32.to_be_bytes());
        clip[offset + 8..offset + 12].copy_from_slice(&1001u32.to_be_bytes());
    }
    assert_eq!(
        probe(&clip, "-f mxf -show_entries stream=time_base"),
        "1001/30000\n"
    );
    assert_eq!(
        probe(
            &clip,
            "-f mxf -show_entries packet=pts,pts_time,dts,dts_time,duration,duration_time"
        ),
        "0,0.000000,-1,-0.033367,1,0.033367\n1,0.033367,0,0.000000,1,0.033367\n"
    );
}

#[test]
fn mxf_malformed_lengths_fail_without_a_bridge() {
    for (name, bytes) in [
        ("truncated-key", CLIP[..16].to_vec()),
        ("truncated-essence", CLIP[..6200].to_vec()),
        (
            "indefinite-length",
            [CLIP[..16].to_vec(), vec![0x80]].concat(),
        ),
        (
            "overflow-length",
            [CLIP[..16].to_vec(), vec![0x88], vec![0xff; 8]].concat(),
        ),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/bad.mxf",
            &bytes,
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
            .exec("ffprobe -v error -f mxf -show_packets -of json /bad.mxf")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{name}: {result:?}");
        assert!(result.stderr.contains("Invalid MXF"), "{name}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn mxf_low_delay_and_omitted_sequence_headers_preserve_decode_timing() {
    let mut clip = CLIP.to_vec();
    let extension = [0, 0, 1, 0xb5];
    let offsets: Vec<_> = clip
        .windows(4)
        .enumerate()
        .filter_map(|(i, b)| {
            (b == extension && clip.get(i + 4).is_some_and(|b| b >> 4 == 1)).then_some(i)
        })
        .collect();
    assert_eq!(offsets.len(), 2);
    clip[offsets[1] + 3] = 0xb2; // Second edit unit omits its sequence extension.
    assert_eq!(probe(&clip, "-show_entries packet=pts,dts"), "0,-1\n1,0\n");
    clip[offsets[0] + 9] |= 0x80;
    assert_eq!(probe(&clip, "-show_entries packet=pts,dts"), "0,0\n1,1\n");
}

#[test]
fn mxf_metadata_index_obeys_the_memory_limit() {
    let mut clip = CLIP.to_vec();
    for id in 0..600u128 {
        clip.extend_from_slice(&[6, 14, 43, 52, 2, 83, 1, 1, 13, 1, 1, 1, 1, 1, 0x2f, 0]);
        clip.extend_from_slice(&[20, 0x3c, 0x0a, 0, 16]);
        clip.extend_from_slice(&id.to_be_bytes());
    }
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/clip.mxf",
        &clip,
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
    let mut limits = shell.limits().clone();
    limits.max_memory_bytes = 128 * 1024;
    shell.set_limits(limits);
    let result = shell
        .exec("ffprobe -v error -show_packets -of json /clip.mxf")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("memory budget"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}
