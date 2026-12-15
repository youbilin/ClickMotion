//! Keep at most two submitted frames alive. Only the writer can advance the
//! CPU resume point, and only after a complete frame has reached the pipe.
use std::{sync::mpsc::sync_channel, thread};

pub(super) enum Failure {
    Gpu(String),
    Fatal(String),
}

fn stopped(written: u64, failure: Failure) -> Result<u64, String> {
    match failure {
        Failure::Gpu(error) => {
            eprintln!("GPU export stopped, resuming on CPU at frame {written}: {error}");
            Ok(written)
        }
        Failure::Fatal(error) => Err(error),
    }
}

pub(super) fn run<Slot: Send, Frame: Send>(
    count: u64,
    mut first: Slot,
    second: Option<Slot>,
    mut submit: impl FnMut(u64, Slot) -> Result<Frame, Failure>,
    mut write: impl FnMut(Frame) -> Result<Slot, Failure> + Send,
) -> Result<u64, String> {
    let Some(second) = second else {
        for index in 0..count {
            first = match submit(index, first).and_then(&mut write) {
                Ok(slot) => slot,
                Err(error) => return stopped(index, error),
            };
        }
        return Ok(count);
    };

    thread::scope(|scope| {
        let (send, frames) = sync_channel(2);
        let (recycle, free) = sync_channel(2);
        recycle.send(first).unwrap();
        recycle.send(second).unwrap();
        let writer = thread::Builder::new()
            .name("capture-readback".into())
            .spawn_scoped(scope, move || {
                let mut written = 0;
                for frame in frames {
                    match write(frame) {
                        Ok(slot) => {
                            written += 1;
                            let _ = recycle.send(slot);
                        }
                        Err(error) => return stopped(written, error),
                    }
                }
                Ok(written)
            })
            .map_err(|e| e.to_string())?;

        let mut failure = None;
        for index in 0..count {
            let Ok(slot) = free.recv() else { break };
            match submit(index, slot) {
                Ok(frame) => {
                    if send.send(frame).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    failure = Some(error);
                    break;
                }
            }
        }
        // Drain earlier submissions before retrying a failed draw. A partial
        // write takes precedence over a later submission error.
        drop(send);
        let written = writer.join().map_err(|_| "Frame writer panicked")??;
        match failure {
            Some(error) => stopped(written, error),
            None => Ok(written),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::Duration,
    };

    #[test]
    fn two_slots_overlap_without_running_ahead_and_drain_in_order() {
        for count in [0, 1, 2, 257] {
            let (ready, wait) = sync_channel(1);
            let outstanding = AtomicUsize::new(0);
            let mut output = Vec::new();
            let sink = &mut output;
            let depth = &outstanding;
            let written = run(
                count,
                0,
                Some(1),
                |index, slot| {
                    assert_eq!(slot, index % 2);
                    assert!(depth.fetch_add(1, Ordering::SeqCst) < 2);
                    if index == 1 {
                        ready.send(()).unwrap();
                    }
                    Ok((index, slot))
                },
                move |(index, slot)| {
                    if index == 0 && count > 1 {
                        wait.recv_timeout(Duration::from_secs(5)).unwrap();
                        assert_eq!(depth.load(Ordering::SeqCst), 2);
                    }
                    sink.push(index);
                    depth.fetch_sub(1, Ordering::SeqCst);
                    Ok(slot)
                },
            )
            .unwrap();
            assert_eq!(written, count);
            assert_eq!(outstanding.into_inner(), 0);
            assert_eq!(output, (0..count).collect::<Vec<_>>());
        }
    }

    #[test]
    fn failed_draw_or_map_resumes_at_the_first_unwritten_frame() {
        for second in [None, Some(())] {
            for fail_at in [0, 1, 3, 6] {
                for fail_draw in [true, false] {
                    let mut output = vec![];
                    let resume = run(
                        7,
                        (),
                        second,
                        |index, ()| {
                            if fail_draw && index == fail_at {
                                return Err(Failure::Gpu("draw".into()));
                            }
                            Ok(index)
                        },
                        |index| {
                            if !fail_draw && index == fail_at {
                                return Err(Failure::Gpu("map".into()));
                            }
                            output.push(index);
                            Ok(())
                        },
                    )
                    .unwrap();
                    assert_eq!(resume, fail_at);
                    output.extend(resume..7);
                    assert_eq!(output, (0..7).collect::<Vec<_>>());
                }
            }
        }
    }

    #[test]
    fn writer_error_wins_even_when_the_next_submission_failed() {
        let (ready, wait) = sync_channel(1);
        let result = run(
            3,
            (),
            Some(()),
            |index, ()| {
                if index == 1 {
                    ready.send(()).unwrap();
                    return Err(Failure::Gpu("draw".into()));
                }
                Ok(index)
            },
            move |index| {
                assert_eq!(index, 0);
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                Err(Failure::Fatal("broken pipe".into()))
            },
        );
        assert_eq!(result, Err("broken pipe".into()));
    }
}
