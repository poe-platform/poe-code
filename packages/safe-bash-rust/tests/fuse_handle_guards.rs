#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use std::sync::Arc;

fn providers(test: impl Fn(&dyn FuseFileSystem)) {
    let core = Arc::new(MemoryVfs::new().fuse());
    test(core.as_ref());
    block_on(core.destroy()).unwrap();
    let core = Arc::new(MemoryVfs::new().fuse());
    let mount = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: core.clone(),
        read_only: false,
    }])
    .unwrap();
    test(&mount);
    block_on(mount.destroy()).unwrap();
    block_on(core.destroy()).unwrap();
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let overlay = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    test(&overlay);
    block_on(overlay.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}

#[test]
fn every_handle_mutation_rechecks_ancestor_bindings() {
    providers(|fs| {
        let parent = block_on(fs.mkdir(fs.root(), b"allowed", Some(0o700), &Default::default())).unwrap();
        let created = block_on(fs.create(
            parent.entry.ino,
            b"file",
            &FuseCreateOptions {
                access: FuseAccess::ReadWrite,
                ..Default::default()
            },
        ))
        .unwrap();
        let ancestors = [FuseAncestorBinding {
            parent: fs.root(),
            name: b"allowed".to_vec(),
            ino: parent.entry.ino,
        }];
        let guards = FuseMutationOptions {
            ancestors: &ancestors,
            ..Default::default()
        };
        fs.write(created.entry.ino, created.fh, 0, b"original", &guards)
            .unwrap();
        fs.append(created.entry.ino, created.fh, b"!", &guards)
            .unwrap();
        let open = FuseOpenOptions {
            access: FuseAccess::Write,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let fh = block_on(fs.open(created.entry.ino, &open, &guards)).unwrap();
        block_on(fs.rename(
            fs.root(),
            b"allowed",
            fs.root(),
            b"outside",
            &Default::default(),
        ))
        .unwrap();
        for result in [
            fs.write(created.entry.ino, fh, 0, b"bad", &guards)
                .map(|_| ()),
            fs.append(created.entry.ino, fh, b"bad", &guards)
                .map(|_| ()),
            block_on(fs.open(created.entry.ino, &open, &guards)).map(|_| ()),
        ] {
            assert!(result.unwrap_err().starts_with("EAGAIN:"));
        }
        assert_eq!(
            fs.read(created.entry.ino, created.fh, 0, 64, &Default::default())
                .unwrap(),
            b"original!"
        );
        fs.release(created.entry.ino, fh, &Default::default())
            .unwrap();
        fs.release(created.entry.ino, created.fh, &Default::default())
            .unwrap();
        fs.forget(created.entry.ino, 1).unwrap();
        fs.forget(parent.entry.ino, 1).unwrap();
    });
}

#[test]
fn stale_observations_refuse_open_and_even_empty_payloads() {
    providers(|fs| {
        let file = block_on(fs.create(
            fs.root(),
            b"observed",
            &FuseCreateOptions {
                access: FuseAccess::ReadWrite,
                ..Default::default()
            },
        ))
        .unwrap();
        let external = MemoryVfs::new().fuse();
        let observed =
            block_on(external.create(external.root(), b"observed", &Default::default())).unwrap();
        let observation = external
            .observe(FuseAtomicCondition::Revision {
                ino: observed.entry.ino,
                expected: observed.entry.stat.revision.as_ref().unwrap(),
            })
            .unwrap();
        external
            .write(
                observed.entry.ino,
                observed.fh,
                0,
                b"changed",
                &Default::default(),
            )
            .unwrap();
        fs.write(file.entry.ino, file.fh, 0, b"changed", &Default::default())
            .unwrap();
        let guards = FuseMutationOptions {
            observations: &[observation],
            ..Default::default()
        };
        for result in [
            fs.write(file.entry.ino, file.fh, 0, b"", &guards)
                .map(|_| ()),
            fs.append(file.entry.ino, file.fh, b"", &guards).map(|_| ()),
            block_on(fs.open(
                file.entry.ino,
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &guards,
            ))
            .map(|_| ()),
        ] {
            assert!(result.unwrap_err().starts_with("EAGAIN:"));
        }
        assert_eq!(
            fs.read(file.entry.ino, file.fh, 0, 64, &Default::default())
                .unwrap(),
            b"changed"
        );
        fs.release(file.entry.ino, file.fh, &Default::default())
            .unwrap();
        fs.forget(file.entry.ino, 1).unwrap();
        block_on(external.destroy()).unwrap();
    });
}
