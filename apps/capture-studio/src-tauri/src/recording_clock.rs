//! One monotonic timeline for frames, input, cursor samples and the recorder HUD.
//! Pause transitions are timed by the controller, even during a long encode.
use crossbeam_channel::{Receiver, Sender};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct RecordingClock {
    pub(crate) paused: Arc<AtomicBool>,
    timeline: Mutex<Timeline>,
}

#[derive(Default)]
struct Timeline {
    started: bool,
    finished: bool,
    camera: Option<Sender<bool>>,
    running_since: Option<Instant>,
    accumulated: Duration,
}

impl Timeline {
    fn elapsed(&self, now: Instant) -> Duration {
        self.accumulated
            + self
                .running_since
                .map_or(Duration::ZERO, |start| now - start)
    }

    fn transition(&mut self, now: Instant, running: bool) {
        let running = self.started && !self.finished && running;
        if self.running_since.is_some() != running {
            if let Some(camera) = &self.camera {
                let _ = camera.send(running);
            }
        }
        self.accumulated = self.elapsed(now);
        self.running_since = running.then_some(now);
    }
}

impl RecordingClock {
    /// Register before start. Deliver every transition even while a screen
    /// keyframe is encoding. Disconnect means stop, including during setup.
    pub(crate) fn camera_transitions(&self) -> Receiver<bool> {
        let (tx, rx) = crossbeam_channel::unbounded();
        let mut timeline = self.timeline.lock().unwrap();
        if !timeline.finished {
            timeline.camera = Some(tx);
        }
        rx
    }

    pub(crate) fn finish(&self) {
        let mut timeline = self.timeline.lock().unwrap();
        timeline.finished = true;
        timeline.camera.take();
        timeline.transition(Instant::now(), false);
        self.paused.store(true, Ordering::SeqCst);
    }

    pub(crate) fn start(&self) {
        let mut timeline = self.timeline.lock().unwrap();
        timeline.started = true;
        timeline.transition(Instant::now(), !self.paused.load(Ordering::SeqCst));
    }

    pub(crate) fn set_paused(&self, paused: bool) {
        let mut timeline = self.timeline.lock().unwrap();
        timeline.transition(Instant::now(), !paused);
        self.paused.store(paused, Ordering::SeqCst);
    }

    pub(crate) fn active_time(&self) -> Option<Duration> {
        let timeline = self.timeline.lock().unwrap();
        timeline.running_since?;
        Some(timeline.elapsed(Instant::now()))
    }

    pub(crate) fn elapsed(&self) -> Duration {
        self.timeline.lock().unwrap().elapsed(Instant::now())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camera_observes_only_active_transitions_and_never_starts_after_stop() {
        let clock = RecordingClock::default();
        let events = clock.camera_transitions();
        clock.set_paused(true);
        clock.start();
        assert!(events.is_empty());
        clock.set_paused(false);
        clock.set_paused(false);
        clock.set_paused(true);
        clock.set_paused(true);
        clock.set_paused(false);
        clock.finish();
        assert_eq!(events.iter().collect::<Vec<_>>(), [true, false, true]);
        clock.start();
        assert!(clock.active_time().is_none());
        assert!(clock.camera_transitions().recv().is_err());
    }

    #[test]
    fn slow_encodes_preserve_time_and_pauses_are_excluded() {
        let mut t = Timeline::default();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        t.transition(start, true);
        assert_eq!(t.elapsed(at(200)), Duration::ZERO);
        t.started = true;
        t.transition(at(200), true);
        assert_eq!(t.elapsed(at(290)).as_millis(), 90);
        t.transition(at(300), false);
        t.transition(at(310), false);
        assert_eq!(t.elapsed(at(1800)).as_millis(), 100);
        t.transition(at(2000), true);
        t.transition(at(2010), true);
        assert_eq!(t.elapsed(at(2100)).as_millis(), 200);
    }
}
