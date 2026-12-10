use super::{
    Resources,
    wire::{Input, Output},
};
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::run_fuse_future;
use std::sync::Mutex;
pub(super) fn dispatch<'source>(
    fs: &dyn FuseFileSystem,
    resources: &Mutex<Resources>,
    op: &str,
    r: &mut Input<'_>,
    control: FuseOptions<'_>,
    out: &mut Output,
    mut source_for: impl FnMut(u32) -> Box<dyn FuseByteSource + 'source>,
) -> Result<(), String> {
    let parent = r.ino()?;
    let name = r.bytes()?;
    let source = (op == "publish").then(|| r.u32()).transpose()?;
    let target = if source.is_none() {
        Some(r.bytes()?)
    } else {
        None
    };
    let expected = r.optional(Input::revision)?;
    let max_bytes = r.optional(Input::u64)?;
    let mode = r.optional(Input::u32)?;
    let atime_ns = r.optional(Input::i128)?;
    let mtime_ns = r.optional(Input::i128)?;
    let own_cleanup = r.flag()?;
    let preserve_identity = r.flag()?;
    let backup = r.optional(|r| {
        Ok((
            r.ino()?,
            r.bytes()?.to_vec(),
            r.optional(Input::revision)?,
            r.guards()?,
            r.flag()?,
        ))
    })?;
    let remove = r.list(|r| {
        Ok(FuseEntryBinding {
            parent: r.ino()?,
            name: r.bytes()?.to_vec(),
            expected: r.optional(Input::revision)?,
        })
    })?;
    let guards = r.guards()?;
    r.end()?;
    let backup = backup
        .as_ref()
        .map(|(parent, name, expected, guards, rename)| FusePublicationBackup {
            rename: *rename,
            mutation: FuseMutationOptions {
                operation: control.clone(),
                ..guards.options()
            },
            parent: *parent,
            name: name.clone(),
            expected: expected.clone(),
        });
    let options = FusePublicationOptions {
        mutation: FuseMutationOptions {
            operation: control,
            ..guards.options()
        },
        expected,
        max_bytes,
        mode,
        atime_ns,
        mtime_ns,
        own_cleanup,
        backup,
        remove: &remove,
        preserve_identity,
        reserve_copy_up_capacity: false,
    };
    if preserve_identity && options.backup.as_ref().is_some_and(|b| b.rename) {
        return Err("EINVAL: backup cannot preserve target identity".into());
    }
    if let Some(id) = source {
        let e = run_fuse_future(fs.publish(parent, name, source_for(id), &options))?;
        super::entry(resources, out, &e.entry)?;
        out.optional(resources.lock().unwrap().cleanup(e.cleanup)?, Output::u64);
    } else {
        super::entry(
            resources,
            out,
            &run_fuse_future(fs.publish_symlink(parent, name, target.unwrap(), &options))?,
        )?;
    }
    Ok(())
}

pub(super) fn batch<'source>(
    fs: &dyn FuseFileSystem,
    resources: &Mutex<Resources>,
    r: &mut Input<'_>,
    control: FuseOptions<'_>,
    out: &mut Output,
    mut source_for: impl FnMut(u32) -> Box<dyn FuseByteSource + 'source>,
) -> Result<(), String> {
    let mut source_ids = std::collections::HashSet::new();
    let files = r.list(|r| {
        let parent = r.ino()?;
        let name = r.bytes()?.to_vec();
        let id = r.u32()?;
        if !source_ids.insert(id) {
            return Err("EINVAL: duplicate publication source ID".into());
        }
        Ok(FuseBatchFile {
            parent,
            name,
            source: source_for(id),
            expected: r.optional(Input::revision)?,
            max_bytes: r.optional(Input::u64)?,
            mode: r.optional(Input::u32)?,
            atime_ns: r.optional(Input::i128)?,
            mtime_ns: r.optional(Input::i128)?,
        })
    })?;
    let guards = r.guards()?;
    r.end()?;
    let count = files.len();
    let entries = run_fuse_future(fs.publish_batch(
        files,
        &FuseMutationOptions {
            operation: control,
            ..guards.options()
        },
    ))?;
    if entries.len() != count {
        for entry in entries {
            fs.forget(entry.ino, 1)?;
        }
        return Err("EIO: incorrect batch publication result count".into());
    }
    out.u32(count as u32);
    for entry in &entries {
        super::entry(resources, out, entry)?;
    }
    Ok(())
}
