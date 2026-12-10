use super::*;

enum Status<T> {
    Demand(usize),
    Close(usize),
    Done(T),
    Failed(String),
}

struct Source<'a> {
    input: Box<dyn FuseByteSource + 'a>,
    started: bool,
    eof: bool,
    closed: bool,
    close_acknowledged: bool,
}

impl Source<'_> {
    async fn close(&mut self, operation: &FuseOptions<'_>) -> Result<(), String> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        let mut cancel = operation.cancel.map(|token| Box::pin(token.cancelled()));
        std::future::poll_fn(|cx| {
            let closing = self.input.poll_close(cx);
            if cancel.as_mut().is_some_and(|token| token.as_mut().poll(cx).is_ready()) {
                return std::task::Poll::Ready(Err("ECANCELED: filesystem operation cancelled".into()));
            }
            closing
        }).await
    }
}

impl HostFs {
    pub(super) async fn drive_publication<T>(
        &self,
        inputs: Vec<Box<dyn FuseByteSource + '_>>,
        operation: &FuseOptions<'_>,
        batch: bool,
        build: impl FnOnce(&mut Output) -> Result<(), String>,
        result: impl Fn(&mut Input<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut sources: Vec<_> = inputs
            .into_iter()
            .map(|input| Source {
                input,
                started: false,
                eof: false,
                closed: false,
                close_acknowledged: false,
            })
            .collect();
        let status = |r: &mut Input<'_>| {
            let tag = r.byte()?;
            Ok(match tag {
                0 | 1 => {
                    let index = if batch { r.u32()? as usize } else { 0 };
                    if tag == 0 {
                        Status::Demand(index)
                    } else {
                        Status::Close(index)
                    }
                }
                2 => Status::Done(result(r)?),
                3 => Status::Failed(r.text()?.to_owned()),
                _ => return Err("EIO: invalid publication status".into()),
            })
        };
        let mut cancel = operation.cancel.map(|token| Box::pin(token.cancelled()));
        let mut failure: Option<String> = None;
        let mut outcome = async {
            operation.check()?;
            let (stream, mut next) = self.request(
                if batch {
                    "publishBatchBegin"
                } else {
                    "publishBegin"
                },
                build,
                |r| Ok((r.u32()?, status(r)?)),
            )?;
            loop {
                let index = match &next {
                    Status::Done(_) | Status::Failed(_) => break,
                    Status::Demand(i) | Status::Close(i) => *i,
                };
                let source = sources
                    .get_mut(index)
                    .ok_or("EIO: unknown host publication source")?;
                let response = match next {
                    Status::Demand(_) if !source.closed => {
                        source.started = true;
                        if let Some(reason) = &failure {
                            Err(reason.clone())
                        } else {
                            let chunk = std::future::poll_fn(|cx| {
                                if cancel
                                    .as_mut()
                                    .is_some_and(|c| c.as_mut().poll(cx).is_ready())
                                {
                                    return std::task::Poll::Ready(Some(Err(String::from(
                                        "ECANCELED: filesystem operation cancelled",
                                    ))));
                                }
                                source.input.poll_next(cx)
                            })
                            .await;
                            match chunk {
                                Some(Ok(bytes)) => Ok((0, bytes)),
                                Some(Err(reason)) => Err(reason),
                                None => {
                                    // The host may commit immediately after the last EOF.
                                    let closed = source.close(operation).await;
                                    source.eof = closed.is_ok();
                                    closed.map(|()| (1, Vec::new()))
                                }
                            }
                        }
                    }
                    Status::Close(_) if !source.close_acknowledged => {
                        source.close_acknowledged = true;
                        let closed = source.close(operation).await;
                        // A failed demand already told the host to abort. Acknowledge
                        // retirement once without sending that cancellation again.
                        if failure.is_some() { Ok((2, Vec::new())) } else { closed.map(|()| (2, Vec::new())) }
                    }
                    _ => return Err("EIO: repeated host publication demand".into()),
                };
                let (action, bytes) = response.unwrap_or_else(|reason| {
                    failure.get_or_insert_with(|| reason.clone());
                    (3, reason.into_bytes())
                });
                next = self.request(
                    if batch {
                        "publishBatchStep"
                    } else {
                        "publishStep"
                    },
                    |w| {
                        w.u32(stream);
                        if batch {
                            w.u32(index as u32);
                        }
                        w.byte(action);
                        if matches!(action, 0 | 3) {
                            w.bytes(&bytes)?;
                        }
                        Ok(())
                    },
                    status,
                )?;
            }
            if let Some(reason) = failure {
                return Err(reason);
            }
            match next {
                Status::Failed(reason) => Err(reason),
                Status::Done(value) if sources.iter().all(|s| s.eof) => Ok(value),
                _ => Err("EIO: host completed publication before source finished".into()),
            }
        }
        .await;
        for source in &mut sources {
            if source.started || !batch {
                outcome = crate::vfs::fuse_runtime::combine_cleanup(outcome, source.close(operation).await);
            }
        }
        outcome
    }
}
