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
}
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        let fs = self.completion.fs;
        let (releases, mut retired) = {
            let mut state = fs.state.lock().unwrap();
            for id in &self.pins {
                state.nodes.get_mut(id).unwrap().pending -= 1;
            }
            let mut retired = Vec::new();
            let mut releases = Vec::new();
            for id in &self.pins {
                if state.nodes.get(id).is_some_and(|node| node.pending == 0) {
                    if state.retired_handles.contains_key(id) {
                        releases.push(state.nodes[id].clone());
                    }
                }
                fs.collect(&mut state, *id, &mut retired);
            }
            (releases, retired)
        };
        // Keep the operation admitted until its deferred backing retirement is
        // complete. A callback may request destruction without locking us out.
        for node in releases {
            loop {
                // Transfer one handle at a time. Unattempted retirements stay
                // owned by the view if a backing callback unwinds.
                let handle = {
                    let mut state = fs.state.lock().unwrap();
                    if state
                        .nodes
                        .get(&node.id)
                        .is_some_and(|node| node.pending == 0)
                    {
                        let handle = state
                            .retired_handles
                            .get_mut(&node.id)
                            .and_then(VecDeque::pop_front);
                        if state
                            .retired_handles
                            .get(&node.id)
                            .is_some_and(VecDeque::is_empty)
                        {
                            state.retired_handles.remove(&node.id);
                        }
                        handle
                    } else {
                        None
                    }
                };
                let Some(handle) = handle else {
                    break;
                };
                let core = &fs.mounts[node.mount].core;
                let result = match handle {
                    RetiredHandle::File(fh) => core.release(node.backing.unwrap(), fh),
                    RetiredHandle::Directory(dh) => core.releasedir(node.backing.unwrap(), dh),
                };
                fs.record_cleanup(result);
                let mut state = fs.state.lock().unwrap();
                state.nodes.get_mut(&node.id).unwrap().closing -= 1;
                fs.collect(&mut state, node.id, &mut retired);
            }
        }
        fs.record_cleanup(fs.forget_nodes(retired));
    }
}
impl MountFuse {
    pub(super) fn operation<'a>(
        &'a self,
        state: &mut State,
        mut pins: Vec<FuseInode>,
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
        state.operations.insert(id, crate::CancellationToken::new());
        Ok(Operation {
            completion: Completion { fs: self, id },
            pins: pins.into_iter().map(|ino| ino.id).collect(),
        })
    }
}
