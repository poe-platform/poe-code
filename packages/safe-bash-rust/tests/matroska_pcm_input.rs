use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn element(id: &[u8], data: &[u8]) -> Vec<u8> {
    [
        id,
        &(0x1000_0000u32 | data.len() as u32).to_be_bytes(),
        data,
    ]
    .concat()
}

fn matroska(codec: &str, bits: u8, channels: u8, pcm: &[u8]) -> Vec<u8> {
    let audio = [
        element(&[0xb5], &8000f64.to_be_bytes()),
        element(&[0x9f], &[channels]),
        element(&[0x62, 0x64], &[bits]),
    ]
    .concat();
    let track = [
        element(&[0xd7], &[1]),
        element(&[0x83], &[2]),
        element(&[0x86], codec.as_bytes()),
        element(&[0xe1], &audio),
    ]
    .concat();
    let cluster = [
        element(&[0xe7], &[0]),
        element(&[0xa3], &[&[0x81, 0, 0, 0x80], pcm].concat()),
    ]
    .concat();
    [
        element(
            &[0x1a, 0x45, 0xdf, 0xa3],
            &element(&[0x42, 0x82], b"matroska"),
        ),
        element(
            &[0x18, 0x53, 0x80, 0x67],
            &[
                element(&[0x16, 0x54, 0xae, 0x6b], &element(&[0xae], &track)),
                element(&[0x1f, 0x43, 0xb6, 0x75], &cluster),
            ]
            .concat(),
        ),
    ]
    .concat()
}

fn check_wav(input: &[u8], channels: u8, expected: &[i16]) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.mka",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let result = shell
        .exec("ffmpeg -v error -i input.mka -c:a pcm_s16le export.wav")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let wav = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/export.wav",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    let mut offset = 12;
    while &wav[offset..offset + 4] != b"data" {
        let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        if &wav[offset..offset + 4] == b"fmt " {
            assert_eq!(&wav[offset + 8..offset + 12], &[1, 0, channels, 0]);
            assert_eq!(&wav[offset + 12..offset + 16], &8000u32.to_le_bytes());
            assert_eq!(&wav[offset + 22..offset + 24], &16u16.to_le_bytes());
        }
        offset += 8 + size + size % 2;
    }
    let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
    let samples: Vec<_> = wav[offset + 8..offset + 8 + size]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&s| i16::from_le_bytes(s))
        .collect();
    assert_eq!(samples.len(), expected.len());
    for (index, (&actual, &expected)) in samples.iter().zip(expected).enumerate() {
        assert_eq!(actual, expected, "sample {index}");
    }
}

#[test]
fn integer_matroska_preserves_samples_for_each_byte_order_and_depth() {
    let expected: Vec<i16> = (0..8000)
        .map(|i| if i < 4000 { 1000 } else { -2000 })
        .collect();
    for bits in [16, 24, 32] {
        for big in [true, false] {
            let pcm: Vec<_> = expected
                .iter()
                .flat_map(|&sample| {
                    let value = i32::from(sample) << (bits - 16);
                    if big {
                        value.to_be_bytes()[4 - bits / 8..].to_vec()
                    } else {
                        value.to_le_bytes()[..bits / 8].to_vec()
                    }
                })
                .collect();
            check_wav(
                &matroska(
                    if big {
                        "A_PCM/INT/BIG"
                    } else {
                        "A_PCM/INT/LIT"
                    },
                    bits as u8,
                    1,
                    &pcm,
                ),
                1,
                &expected,
            );
        }
    }
}

#[test]
fn floating_matroska_preserves_samples_and_frame_count() {
    let expected: Vec<i16> = (0..16000)
        .map(|i| if i % 2 == 0 { 8192 } else { -16384 })
        .collect();
    for bits in [32, 64] {
        let pcm: Vec<_> = expected
            .iter()
            .flat_map(|&sample| {
                let value = f64::from(sample) / 32768.;
                if bits == 32 {
                    (value as f32).to_le_bytes().to_vec()
                } else {
                    value.to_le_bytes().to_vec()
                }
            })
            .collect();
        check_wav(&matroska("A_PCM/FLOAT/IEEE", bits, 2, &pcm), 2, &expected);
    }
}

#[test]
fn system_ffmpeg_big_endian_matroska_preserves_all_8000_samples() {
    let expected: Vec<i16> = (0..8000)
        .map(|i| if i < 4000 { 1000 } else { -2000 })
        .collect();
    check_wav(
        include_bytes!("fixtures/matroska-pcm-s16be.mka"),
        1,
        &expected,
    );
}

#[test]
fn matroska_pcm_probe_reports_sample_representation() {
    for (codec, bits, name, sample_fmt) in [
        ("A_PCM/INT/BIG", 16, "pcm_s16be", "s16"),
        ("A_PCM/INT/BIG", 24, "pcm_s24be", "s32"),
        ("A_PCM/INT/BIG", 32, "pcm_s32be", "s32"),
        ("A_PCM/INT/LIT", 16, "pcm_s16le", "s16"),
        ("A_PCM/INT/LIT", 24, "pcm_s24le", "s32"),
        ("A_PCM/INT/LIT", 32, "pcm_s32le", "s32"),
        ("A_PCM/FLOAT/IEEE", 32, "pcm_f32le", "flt"),
        ("A_PCM/FLOAT/IEEE", 64, "pcm_f64le", "dbl"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.mka",
            &matroska(codec, bits, 1, &vec![0; usize::from(bits / 8) * 8]),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("ffprobe -v error -show_entries stream=codec_name,sample_fmt,sample_rate,bits_per_sample input.mka").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        for field in [
            format!("codec_name={name}\n"),
            format!("sample_fmt={sample_fmt}\n"),
            "sample_rate=8000\n".into(),
            format!("bits_per_sample={bits}\n"),
        ] {
            assert!(
                result.stdout.contains(&field),
                "{codec}/{bits}: missing {field} in {}",
                result.stdout
            );
        }
    }
}
