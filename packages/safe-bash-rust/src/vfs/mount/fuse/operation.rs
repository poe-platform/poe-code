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
        let retired = {
            let mut state = fs.state.lock().unwrap();
            for id in &self.pins {
                state.nodes.get_mut(id).unwrap().pending -= 1;
            }
            let mut retired = Vec::new();
            for id in &self.pins {
                fs.collect(&mut state, *id, &mut retired);
            }
            retired
        };
        // Keep the operation admitted until its deferred backing retirement is
        // complete. A callback may request destruction without locking us out.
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
