use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const JPEG: &[u8] = include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-1-ul.jpg");

// Independent JPEG/TIFF reader: never consult the command's metadata reader.
fn artist(bytes: &[u8]) -> Option<String> {
    let mut p = 2;
    while bytes[p..p + 2] != [255, 218] && bytes[p..p + 2] != [255, 217] {
        let size = u16::from_be_bytes(bytes[p + 2..p + 4].try_into().unwrap()) as usize;
        if bytes[p + 1] == 225 && bytes[p + 4..].starts_with(b"Exif\0\0") {
            let t = &bytes[p + 10..p + 2 + size];
            let le = &t[..2] == b"II";
            let short = |i| {
                let v = t[i..i + 2].try_into().unwrap();
                if le {
                    u16::from_le_bytes(v)
                } else {
                    u16::from_be_bytes(v)
                }
            };
            let long = |i| {
                let v = t[i..i + 4].try_into().unwrap();
                (if le {
                    u32::from_le_bytes(v)
                } else {
                    u32::from_be_bytes(v)
                }) as usize
            };
            let root = long(4);
            for i in 0..short(root) as usize {
                let e = root + 2 + i * 12;
                if short(e) == 0x13b {
                    assert_eq!(short(e + 2), 2);
                    let count = long(e + 4);
                    let at = if count <= 4 { e + 8 } else { long(e + 8) };
                    assert_eq!(t[at + count - 1], 0);
                    return Some(String::from_utf8(t[at..at + count - 1].to_vec()).unwrap());
                }
            }
        }
        p += size + 2;
    }
    None
}

fn scan(bytes: &[u8]) -> &[u8] {
    let mut p = 2;
    while bytes[p + 1] != 218 {
        p += 2 + u16::from_be_bytes(bytes[p + 2..p + 4].try_into().unwrap()) as usize;
    }
    &bytes[p..]
}

#[test]
fn jpeg_writes_real_artist_and_preserves_image_and_publication_policies() {
    for policy in [
        "",
        "-overwrite_original",
        "-overwrite_original_in_place",
        "-o /output.jpg",
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
            JPEG,
            &Default::default(),
        ))
        .unwrap();
        let mut sh = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(sh.exec("chmod 640 /photo.jpg").unwrap().exit_code, 0);
        if policy.ends_with("in_place") {
            assert_eq!(sh.exec("ln /photo.jpg /link.jpg").unwrap().exit_code, 0);
        }
        let output = if policy.starts_with("-o ") {
            "/output.jpg"
        } else {
            "/photo.jpg"
        };
        let mut held = run_fuse_future(open_fuse_file(
            &*fs,
            b"/photo.jpg",
            &FuseOpenOptions {
                synchronization: None,
                write_operation: None,
                access: FuseAccess::Read,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        for value in ["Alice", "Ålice 東京", "B", "A longer replacement"] {
            let flag = if value == "Alice" || policy.ends_with("in_place") {
                policy
            } else {
                "-overwrite_original"
            };
            let input = if value == "Alice" {
                "/photo.jpg"
            } else {
                output
            };
            let r = sh
                .exec(&format!("exiftool '-Artist={value}' {flag} {input}"))
                .unwrap();
            assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
            let edited =
                run_fuse_future(read_fuse_file(&*fs, output.as_bytes(), &Default::default()))
                    .unwrap();
            assert_eq!(artist(&edited).as_deref(), Some(value), "{policy}");
            assert_eq!(scan(&edited), scan(JPEG));
            assert!(!edited.windows(9).any(|s| s == b"__EXIF__:"));
            let r = sh.exec(&format!("exiftool -b -Artist {output}")).unwrap();
            assert_eq!(
                (
                    r.exit_code,
                    safe_bash_rust::vfs::stream_string_to_bytes(&r.stdout).as_slice()
                ),
                (0, value.as_bytes())
            );
            if value == "Alice" {
                let held_bytes = fs
                    .read(
                        held.path.entry.ino,
                        held.fh,
                        0,
                        edited.len().max(JPEG.len()),
                        &Default::default(),
                    )
                    .unwrap();
                assert_eq!(
                    held_bytes.as_slice(),
                    if policy.ends_with("in_place") {
                        &edited
                    } else {
                        JPEG
                    }
                );
                held.release(&Default::default()).unwrap();
                if policy.ends_with("in_place") {
                    let link =
                        run_fuse_future(read_fuse_file(&*fs, b"/link.jpg", &Default::default()))
                            .unwrap();
                    assert_eq!(link, edited);
                }
                if policy.is_empty() {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &*fs,
                            b"/photo.jpg_original",
                            &Default::default()
                        ))
                        .unwrap(),
                        JPEG
                    );
                }
                if policy.starts_with("-o ") {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default()))
                            .unwrap(),
                        JPEG
                    );
                } else {
                    assert_eq!(
                        sh.exec("stat -c %a /photo.jpg").unwrap().stdout.trim(),
                        "640"
                    );
                }
            }
        }
        let mut path = resolve_fuse_path(&*fs, output.as_bytes(), &Default::default()).unwrap();
        let ino = path.entry.ino;
        path.forget().unwrap();
        assert!(
            fs.getattr(ino, None, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
    }
}

#[test]
fn jpeg_new_exif_deletion_copy_and_repeated_edits() {
    // Strip the fixture's APP1, leaving all other JPEG bytes intact.
    let mut original = JPEG[..2].to_vec();
    let mut p = 2;
    while JPEG[p + 1] != 218 {
        let end = p + 2 + u16::from_be_bytes(JPEG[p + 2..p + 4].try_into().unwrap()) as usize;
        if JPEG[p + 1] != 225 {
            original.extend_from_slice(&JPEG[p..end]);
        }
        p = end;
    }
    original.extend_from_slice(&JPEG[p..]);
    let fs = Arc::new(MemoryVfs::new().fuse());
    for name in [b"/source.jpg", b"/target.jpg"] {
        run_fuse_future(write_fuse_file(&*fs, name, &original, &Default::default())).unwrap();
    }
    let mut sh = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut length = 0;
    for i in 0..25 {
        let r = sh.exec("exiftool -overwrite_original -Artist=Alice -Software=Camera '-UserComment=東京' -Orientation#=6 -XResolution=72.5 /source.jpg").unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
        let bytes =
            run_fuse_future(read_fuse_file(&*fs, b"/source.jpg", &Default::default())).unwrap();
        assert_eq!(artist(&bytes).as_deref(), Some("Alice"));
        assert_eq!(scan(&bytes), scan(&original));
        if i == 0 {
            length = bytes.len();
        } else {
            assert_eq!(
                bytes.len(),
                length,
                "repeated edits must not accumulate directories"
            );
        }
    }
    assert_eq!(
        sh.exec("exiftool -s3 -UserComment -Orientation -XResolution /source.jpg")
            .unwrap()
            .stdout,
        "東京\nRotate 90 CW\n72.5\n"
    );
    let r = sh
        .exec("exiftool -overwrite_original -TagsFromFile /source.jpg /target.jpg")
        .unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    assert_eq!(
        artist(
            &run_fuse_future(read_fuse_file(&*fs, b"/target.jpg", &Default::default())).unwrap()
        )
        .as_deref(),
        Some("Alice")
    );
    assert_eq!(
        sh.exec("exiftool -overwrite_original -Artist= /target.jpg")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        artist(
            &run_fuse_future(read_fuse_file(&*fs, b"/target.jpg", &Default::default())).unwrap()
        ),
        None
    );
    assert_eq!(
        sh.exec("exiftool -overwrite_original -all= /source.jpg")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/source.jpg", &Default::default())).unwrap(),
        original
    );
}

#[test]
fn jpeg_failed_edits_leave_source_and_namespace_unchanged() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        JPEG,
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let namespace = sh.exec("ls -A /").unwrap().stdout;
    for command in [
        "exiftool -Unsupported=value /photo.jpg",
        "exiftool -Orientation=9 /photo.jpg",
        "exiftool -Artist=Alice -o /photo.jpg /photo.jpg",
    ] {
        let r = sh.exec(command).unwrap();
        assert_ne!(r.exit_code, 0, "{command}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
            JPEG
        );
        assert_eq!(sh.exec("ls -A /").unwrap().stdout, namespace);
    }
    let malformed = &JPEG[..JPEG.len() / 2];
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        malformed,
        &Default::default(),
    ))
    .unwrap();
    assert_ne!(
        sh.exec("exiftool -Artist=Alice /photo.jpg")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
        malformed
    );
}

#[test]
fn jpeg_preserves_big_endian_opaque_values_and_rejects_oversized_metadata() {
    // Big-endian TIFF with an unknown ASCII field at offset 26.
    let tiff = b"MM\0\x2a\0\0\0\x08\0\x01\xc1\x23\0\x02\0\0\0\x08\0\0\0\x1a\0\0\0\0private\0";
    let mut original = vec![255, 216, 255, 225];
    original.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
    original.extend_from_slice(b"Exif\0\0");
    original.extend_from_slice(tiff);
    let mut p = 2;
    while JPEG[p + 1] != 218 {
        let end = p + 2 + u16::from_be_bytes(JPEG[p + 2..p + 4].try_into().unwrap()) as usize;
        if JPEG[p + 1] != 225 {
            original.extend_from_slice(&JPEG[p..end]);
        }
        p = end;
    }
    original.extend_from_slice(&JPEG[p..]);
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        &original,
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for value in ["Alice", "東京"] {
        let r = sh
            .exec(&format!(
                "exiftool -overwrite_original '-Artist={value}' /photo.jpg"
            ))
            .unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
        let bytes =
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
        assert_eq!(artist(&bytes).as_deref(), Some(value));
        assert_eq!(scan(&bytes), scan(JPEG));
        let t = &bytes[12..];
        assert_eq!(&t[..2], b"MM");
        assert_eq!(&t[26..34], b"private\0");
        let root = u32::from_be_bytes(t[4..8].try_into().unwrap()) as usize;
        let count = u16::from_be_bytes(t[root..root + 2].try_into().unwrap()) as usize;
        assert!((0..count).any(|i| t[root + 2 + i * 12..root + 14 + i * 12] == tiff[10..22]));
    }
    let before = run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
    assert_ne!(
        sh.exec(&format!(
            "exiftool -Artist={} /photo.jpg",
            "a".repeat(66000)
        ))
        .unwrap()
        .exit_code,
        0
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
        before
    );
}

// Recorded native ExifTool results, including partial numeric label matches.
#[test]
fn jpeg_enum_write_print_conversion() {
    let orientations = [
        "Horizontal (normal)",
        "Mirror horizontal",
        "Rotate 180",
        "Mirror vertical",
        "Mirror horizontal and rotate 270 CW",
        "Rotate 90 CW",
        "Mirror horizontal and rotate 90 CW",
        "Rotate 270 CW",
    ];
    for (tag, id, labels) in [
        ("Orientation", 0x112, orientations.as_slice()),
        ("ResolutionUnit", 0x128, ["None", "inches", "cm"].as_slice()),
    ] {
        for (index, label) in labels.iter().enumerate() {
            let raw = index as u16 + 1;
            for mode in ["description", "numeric", "hash", "bare"] {
                let fs = Arc::new(MemoryVfs::new().fuse());
                run_fuse_future(write_fuse_file(
                    &*fs,
                    b"/photo.jpg",
                    JPEG,
                    &Default::default(),
                ))
                .unwrap();
                let mut sh = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let assignment = match mode {
                    "description" => format!("'-{tag}={label}'"),
                    "numeric" => format!("-{tag}={raw} -n"),
                    "hash" => format!("-{tag}#={raw}"),
                    _ => format!("-{tag}={raw}"),
                };
                let expected = if mode != "bare" {
                    Some(raw)
                } else if tag == "Orientation" && [1, 8].contains(&raw) {
                    Some(3)
                } else {
                    None
                };
                let r = sh
                    .exec(&format!(
                        "exiftool -overwrite_original {assignment} /photo.jpg"
                    ))
                    .unwrap();
                let context = format!("{tag} {raw} {mode}");
                let bytes =
                    run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default()))
                        .unwrap();
                if let Some(expected) = expected {
                    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""), "{context}");
                    assert_eq!(enum_tag(&bytes, id), Some(expected), "{context}");
                    assert_eq!(scan(&bytes), scan(JPEG));
                } else {
                    let reason = if tag == "Orientation" && [2, 7].contains(&raw) {
                        "matches more than one PrintConv"
                    } else {
                        "not in PrintConv"
                    };
                    assert_eq!(r.exit_code, 1, "{context}");
                    assert_eq!(
                        r.stderr,
                        format!("Warning: Can't convert IFD0:{tag} ({reason})\nNothing to do.\n"),
                        "{context}"
                    );
                    assert_eq!(bytes, JPEG, "{context}");
                    assert_eq!(sh.exec("test -e /photo.jpg_original").unwrap().exit_code, 1);
                }
            }
        }
    }
}

fn enum_tag(bytes: &[u8], tag: u16) -> Option<u16> {
    let mut p = 2;
    while ![218, 217].contains(&bytes[p + 1]) {
        let size = u16::from_be_bytes(bytes[p + 2..p + 4].try_into().unwrap()) as usize;
        if bytes[p + 1] == 225 && bytes[p + 4..].starts_with(b"Exif\0\0") {
            let t = &bytes[p + 10..p + 2 + size];
            let le = &t[..2] == b"II";
            let short = |i| {
                let b = t[i..i + 2].try_into().unwrap();
                if le {
                    u16::from_le_bytes(b)
                } else {
                    u16::from_be_bytes(b)
                }
            };
            let b = t[4..8].try_into().unwrap();
            let root = if le {
                u32::from_le_bytes(b)
            } else {
                u32::from_be_bytes(b)
            } as usize;
            for i in 0..short(root) as usize {
                let e = root + 2 + 12 * i;
                if short(e) == tag {
                    assert_eq!(short(e + 2), 3);
                    return Some(short(e + 8));
                }
            }
        }
        p += size + 2;
    }
    None
}

#[test]
fn jpeg_enum_conversion_skips_only_invalid_assignments() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        JPEG,
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let r = sh
        .exec("exiftool -FileSize# -Orientation=6 /photo.jpg")
        .unwrap();
    assert_eq!(r.exit_code, 1);
    assert_eq!(
        r.stderr,
        "Warning: Can't convert IFD0:Orientation (not in PrintConv)\nNothing to do.\n"
    );
    let r = sh
        .exec("exiftool -overwrite_original -Orientation=6 -Artist=Alice /photo.jpg")
        .unwrap();
    assert_eq!(r.exit_code, 0);
    assert_eq!(
        r.stderr,
        "Warning: Can't convert IFD0:Orientation (not in PrintConv)\n"
    );
    let bytes = run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
    assert_eq!(enum_tag(&bytes, 0x112), enum_tag(JPEG, 0x112));
    assert_eq!(artist(&bytes).as_deref(), Some("Alice"));
    for (assignment, expected) in [
        ("-Orientation=180", Some(3)),
        ("'-Orientation=mirror HORIZONTAL'", Some(2)),
        ("-Orientation=", None),
    ] {
        let r = sh
            .exec(&format!(
                "exiftool -overwrite_original {assignment} /photo.jpg"
            ))
            .unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
        let bytes =
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
        assert_eq!(enum_tag(&bytes, 0x112), expected);
    }
}

#[test]
fn jpeg_enum_in_place_updates_aliases_and_retained_readers() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    for profile in ["memory", "mount", "overlay"] {
        let storage = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: storage,
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => {
                Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), storage).unwrap())
            }
            _ => storage,
        };
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
            JPEG,
            &Default::default(),
        ))
        .unwrap();
        let mut sh = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(sh.exec("ln /photo.jpg /alias.jpg").unwrap().exit_code, 0);
        let mut held = run_fuse_future(open_fuse_file(
            &*fs,
            b"/photo.jpg",
            &FuseOpenOptions {
                synchronization: None,
                write_operation: None,
                access: FuseAccess::Read,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let r = sh.exec("exiftool -overwrite_original_in_place '-Orientation=Rotate 90 CW' -ResolutionUnit=inches /photo.jpg").unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""), "{profile}");
        let edited =
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
        let alias =
            run_fuse_future(read_fuse_file(&*fs, b"/alias.jpg", &Default::default())).unwrap();
        let reader = fs
            .read(
                held.path.entry.ino,
                held.fh,
                0,
                edited.len(),
                &Default::default(),
            )
            .unwrap();
        for bytes in [&edited, &alias, &reader] {
            assert_eq!(enum_tag(bytes, 0x112), Some(6), "{profile}");
            assert_eq!(enum_tag(bytes, 0x128), Some(2), "{profile}");
            assert_eq!(scan(bytes), scan(JPEG));
        }
        held.release(&Default::default()).unwrap();
    }
}
