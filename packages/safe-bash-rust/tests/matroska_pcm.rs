use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn elements(mut bytes: &[u8]) -> Vec<(u64, &[u8])> {
    let mut out = Vec::new();
    while !bytes.is_empty() {
        let id_len = bytes[0].leading_zeros() as usize + 1;
        let id = bytes[..id_len]
            .iter()
            .fold(0u64, |n, b| n << 8 | u64::from(*b));
        bytes = &bytes[id_len..];
        let size_len = bytes[0].leading_zeros() as usize + 1;
        let size = bytes[..size_len]
            .iter()
            .fold(0usize, |n, b| n << 8 | usize::from(*b))
            & !(1 << (7 * size_len));
        bytes = &bytes[size_len..];
        out.push((id, &bytes[..size]));
        bytes = &bytes[size..];
    }
    out
}

fn child(bytes: &[u8], id: u64) -> &[u8] {
    elements(bytes)
        .into_iter()
        .find(|(tag, _)| *tag == id)
        .unwrap()
        .1
}

fn uint(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0, |n, b| n << 8 | u64::from(*b))
}

#[test]
fn wav_stream_copy_to_matroska_preserves_pcm_description_and_samples() {
    for (tag, bits, rate, channels) in [
        (1u16, 16u16, 8000u32, 1u16),
        (1, 24, 48000, 2),
        (1, 32, 96000, 2),
        (3, 32, 8000, 1),
        (3, 64, 96000, 2),
    ] {
        let stride = channels * (bits / 8);
        let pcm: Vec<_> = (0..rate as usize * usize::from(channels))
            .flat_map(|i| {
                if tag == 3 {
                    let value = (i % 17) as f64 / 32.;
                    if bits == 32 {
                        (value as f32).to_le_bytes().to_vec()
                    } else {
                        value.to_le_bytes().to_vec()
                    }
                } else {
                    (i as i32).wrapping_mul(12345).to_le_bytes()[..usize::from(bits / 8)].to_vec()
                }
            })
            .collect();
        let wav = [
            b"RIFF".as_slice(),
            &(36 + pcm.len() as u32).to_le_bytes(),
            b"WAVEfmt ",
            &16u32.to_le_bytes(),
            &tag.to_le_bytes(),
            &channels.to_le_bytes(),
            &rate.to_le_bytes(),
            &(rate * u32::from(stride)).to_le_bytes(),
            &stride.to_le_bytes(),
            &bits.to_le_bytes(),
            b"data",
            &(pcm.len() as u32).to_le_bytes(),
            &pcm,
        ]
        .concat();
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.wav",
            &wav,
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
        for (source, destination) in [("a.wav", "result.mka"), ("result.mka", "copy.mka")] {
            let result = shell
                .exec(&format!(
                    "ffmpeg -v error -i {source} -map 0:a -c copy {destination}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                (&format!("/{destination}")).as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let segment = child(&output, 0x18538067);
            let track = child(child(segment, 0x1654ae6b), 0xae);
            assert_eq!(
                child(track, 0x86),
                if tag == 3 {
                    b"A_PCM/FLOAT/IEEE".as_slice()
                } else {
                    b"A_PCM/INT/LIT"
                },
                "{tag}/{bits}/{rate}/{channels}"
            );
            assert!(
                !elements(track).iter().any(|(id, _)| *id == 0x63a2),
                "PCM must not have AAC decoder configuration"
            );
            let audio = child(track, 0xe1);
            assert_eq!(
                f64::from_be_bytes(child(audio, 0xb5).try_into().unwrap()),
                f64::from(rate)
            );
            assert_eq!(uint(child(audio, 0x9f)), u64::from(channels));
            assert_eq!(uint(child(audio, 0x6264)), u64::from(bits));
            let payload: Vec<_> = elements(segment)
                .into_iter()
                .filter(|(id, _)| *id == 0x1f43b675)
                .flat_map(|(_, cluster)| elements(cluster))
                .filter_map(|(id, data)| match id {
                    0xa3 => Some(data),
                    0xa0 => Some(child(data, 0xa1)),
                    _ => None,
                })
                .flat_map(|block| {
                    assert_eq!(block[0], 0x81);
                    assert_eq!(block[3] & 6, 0);
                    block[4..].iter().copied()
                })
                .collect();
            assert_eq!(payload.len(), pcm.len());
            assert_eq!(payload, pcm);
        }
    }
}
