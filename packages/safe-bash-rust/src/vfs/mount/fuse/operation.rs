use super::*;

struct Completion<'a> {
    fs: &'a MountFuse,
    id: u64,
}
impl Drop for Completion<'_> {
    fn drop(&mut self) {
        let mut state = self
            .fs
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if std::thread::panicking() {
            state
                .cleanup_failure
                .get_or_insert_with(|| error("EIO", "mount operation interrupted"));
        }
        let done = state.operations.remove(&self.id).unwrap();
        drop(state);
        done.cancel();
    }
}

pub(super) struct Operation<'a> {
    completion: Completion<'a>,
    pins: Vec<u64>,
    handle: Option<(u64, Handle)>,
}
impl Operation<'_> {
    pub(super) async fn await_backing<T>(
        &self,
        mut future: FuseFuture<'_, T>,
        options: &FuseOptions<'_>,
        combined: &crate::CancellationToken,
    ) -> Result<T, String> {
        use std::future::{Future, poll_fn};
        use std::pin::pin;
        let fs = self.completion.fs;
        let mut abort = pin!(fs.abort.cancelled());
        let mut cancel = options.cancel.map(|token| Box::pin(token.cancelled()));
        poll_fn(|cx| {
            if abort.as_mut().poll(cx).is_ready()
                || cancel
                    .as_mut()
                    .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
            {
                combined.cancel();
            }
            future.as_mut().poll(cx)
        })
        .await
        .map_err(|reason| {
            if fs.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                error("EBADF", "mount view destroyed")
            } else {
                reason
            }
        })
    }
}
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        let fs = self.completion.fs;
        let (release, mut retired) = {
            let mut state = fs.state.lock().unwrap();
            for id in &self.pins {
                state.nodes.get_mut(id).unwrap().pending -= 1;
            }
            let release = self.handle.and_then(|key| {
                let borrowed = state.borrowed_handles.get_mut(&key).unwrap();
                borrowed.count -= 1;
                if borrowed.count != 0 {
                    return None;
                }
                let borrowed = state.borrowed_handles.remove(&key).unwrap();
                borrowed
                    .retired
                    .then(|| (state.nodes[&key.0].clone(), key.1))
            });
            let mut retired = Vec::new();
            for id in &self.pins {
                fs.collect(&mut state, *id, &mut retired);
            }
            (release, retired)
        };
        // Retire only the handle this operation borrowed. Inode pins may span
        // arbitrary source work without retaining unrelated handles on the node.
        if let Some((node, handle)) = release {
            let core = &fs.mounts[node.mount].core;
            let result = match handle {
                Handle::File(fh) => core.release(node.backing.unwrap(), fh),
                Handle::Directory(dh) => core.releasedir(node.backing.unwrap(), dh),
            };
            fs.record_cleanup(result);
            let mut state = fs.state.lock().unwrap();
            state.nodes.get_mut(&node.id).unwrap().closing -= 1;
            fs.collect(&mut state, node.id, &mut retired);
        }
        fs.record_cleanup(fs.forget_nodes(retired));
    }
}
impl MountFuse {
    pub(super) fn mutation_pins(pins: &mut Vec<FuseInode>, options: &FuseMutationOptions<'_>) {
        pins.extend(options.entries.iter().map(|binding| binding.parent));
        for binding in options.ancestors {
            pins.extend([binding.parent, binding.ino]);
        }
    }
    pub(super) fn operation<'a>(
        &'a self,
        state: &mut State,
        mut pins: Vec<FuseInode>,
        handle: Option<(u64, Handle)>,
    ) -> Result<Operation<'a>, String> {
        pins.sort_unstable_by_key(|ino| ino.id);
        pins.dedup();
        for ino in &pins {
            self.node(state, *ino)?;
        }
        let id = state.allocate()?;
        for ino in &pins {
            state.nodes.get_mut(&ino.id).unwrap().pending += 1;
        }
        if let Some(key) = handle {
            state
                .borrowed_handles
                .entry(key)
                .or_insert(BorrowedHandle {
                    count: 0,
                    retired: false,
                })
                .count += 1;
        }
        state.operations.insert(id, crate::CancellationToken::new());
        Ok(Operation {
            completion: Completion { fs: self, id },
            handle,
            pins: pins.into_iter().map(|ino| ino.id).collect(),
        })
    }
}
