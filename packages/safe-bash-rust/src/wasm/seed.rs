use crate::vfs::{MemoryFuse, VfsEntryKind};
use crate::vfs::fuse::FuseAttributes;
use crate::vfs::fuse_runtime::{
    FuseMkdirPathOptions, OpenFuseOutputOptions, mkdir_fuse_path, setattr_fuse_path,
    combine_cleanup, resolve_fuse_publication_target, symlink_fuse_path, write_fuse_file,
};
use crate::vfs::fuse_wire::wire::Input;

pub(super) async fn initialize(fs: &MemoryFuse, frame: &[u8]) -> Result<Vec<u8>, String> {
    let mut input = Input(frame);
    let dirs = input.list(|r| r.bytes())?;
    let files = input.list(|r| Ok((r.bytes()?, r.bytes()?, r.u32()?, r.optional(Input::i128)?)))?;
    let links = input.list(|r| Ok((r.bytes()?, r.bytes()?)))?;
    let cwd = input.bytes()?;
    input.end()?;
    let mkdir = FuseMkdirPathOptions {
        recursive: true,
        ..Default::default()
    };
    for dir in dirs {
        mkdir_fuse_path(fs, dir, &mkdir).await?;
    }
    for (path, data, mode, mtime_ns) in files {
        mkdir_fuse_path(fs, parent(path)?, &mkdir).await?;
        let mut target = resolve_fuse_publication_target(fs, path, &Default::default())?;
        let regular = target.entry.as_ref().is_none_or(|entry| entry.stat.metadata.kind == VfsEntryKind::File);
        if regular {
            let result = fs.seed_regular_file(&target, data, mode);
            combine_cleanup(result, target.forget())?;
        } else {
            target.forget()?;
            write_fuse_file(fs, path, data, &OpenFuseOutputOptions { mode: Some(mode), ..Default::default() }).await?;
        }
        setattr_fuse_path(
            fs,
            path,
            &FuseAttributes {
                mode: Some(mode),
                mtime_ns,
                ..Default::default()
            },
            &Default::default(),
        )
        .await?;
    }
    for (path, target) in links {
        mkdir_fuse_path(fs, parent(path)?, &mkdir).await?;
        symlink_fuse_path(fs, target, path, &Default::default()).await?;
    }
    mkdir_fuse_path(fs, cwd, &mkdir).await?;
    Ok(Vec::new())
}

fn parent(path: &[u8]) -> Result<&[u8], String> {
    if !path.starts_with(b"/") {
        return Err("EINVAL: expected an absolute seed path".into());
    }
    let slash = path.iter().rposition(|&b| b == b'/').unwrap();
    Ok(&path[..slash.max(1)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::MemoryVfs;
    use crate::vfs::fuse::FuseFileSystem;
    use crate::vfs::fuse_runtime::{resolve_fuse_path, run_fuse_future};
    use crate::vfs::fuse_wire::wire::Output;
    #[test]
    fn regular_seed_needs_no_spare_handle_capacity() {
        let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
            max_metadata_units: 3,
            max_retained_bytes: 4,
            ..Default::default()
        }).unwrap();
        let fs = storage.fuse();
        let mut frame = Output::default();
        frame.u32(0);
        frame.u32(1);
        frame.bytes(b"/a").unwrap();
        frame.bytes(b"x").unwrap();
        frame.u32(0o666);
        frame.optional(None, Output::i128);
        frame.u32(0);
        frame.bytes(b"/").unwrap();
        run_fuse_future(initialize(&fs, &frame.0)).unwrap();
        let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
        assert_eq!(entry.stat.metadata.size, 1);
        let open = crate::vfs::fuse::FuseOpenOptions {
            access: crate::vfs::fuse::FuseAccess::Read,
            synchronization: None, write_operation: None, special: None,
        };
        assert!(run_fuse_future(fs.open(entry.ino, &open, &Default::default())).unwrap_err().starts_with("ENOSPC:"));
        fs.forget(entry.ino, 1).unwrap();
    }

    #[test]
    fn initializer_writes_nested_files_mode_timestamp_symlink_and_cwd() {
        let memory = MemoryVfs::new();
        let fs = memory.fuse();
        let mut f = Output::default();
        f.u32(1);
        f.bytes(b"/empty").unwrap();
        f.u32(1);
        f.bytes(b"/nested/file").unwrap();
        f.bytes(&[0, 255, 1]).unwrap();
        f.u32(0o640);
        f.optional(Some(548_000_000i128), Output::i128);
        f.u32(1);
        f.bytes(b"/links/to-file").unwrap();
        f.bytes(b"../nested/file").unwrap();
        f.bytes(b"/working/directory").unwrap();
        run_fuse_future(initialize(&fs, &f.0)).unwrap();
        let entry = resolve_fuse_path(&fs, b"/links/to-file", &Default::default()).unwrap();
        assert_eq!(entry.entry.stat.metadata.mode & 0o777, 0o640);
        assert_eq!(entry.entry.stat.mtime_ns, Some(548_000_000));
        let ino = entry.entry.ino;
        let file = run_fuse_future(fs.open(
            ino,
            &crate::vfs::fuse::FuseOpenOptions {
                access: crate::vfs::fuse::FuseAccess::Read,
                special: None,
                synchronization: None,
                write_operation: None,
            },
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            fs.read(ino, file, 0, 3, &Default::default()).unwrap(),
            [0, 255, 1]
        );
        fs.release(ino, file, &Default::default()).unwrap();
        assert!(resolve_fuse_path(&fs, b"/working/directory", &Default::default()).is_ok());
    }
}
