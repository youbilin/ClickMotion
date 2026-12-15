//! Opt-in video-only camera track. Keep the camera off the screen encoder's
//! critical path, including during pauses and slow keyframe writes.
use crate::recording_clock::RecordingClock;
use crossbeam_channel::{bounded, Receiver, Sender};
use cvcap::{CameraPip, CvcapWriter};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tempfile::TempPath;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const TRACK: &str = "camera.mp4";

#[derive(Clone)]
pub struct CameraRequest {
    app: AppHandle,
    status: Arc<Mutex<&'static str>>,
}

impl CameraRequest {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            status: Arc::new(Mutex::new("starting")),
        }
    }

    pub fn status(&self) -> &'static str {
        self.status.lock().map(|s| *s).unwrap_or("failed")
    }

    fn report(&self, value: &'static str) {
        if let Ok(mut status) = self.status.lock() {
            *status = value;
        }
        let _ = self.app.emit("clickcapture://camera-status", value);
    }

    pub fn prepare(
        self,
        dir: &Path,
        clock: &RecordingClock,
    ) -> Option<JoinHandle<Option<TempPath>>> {
        let events = clock.camera_transitions();
        let (ready, wait) = bounded(1);
        let dir = dir.to_owned();
        let request = self.clone();
        let worker = thread::Builder::new()
            .name("clickcapture-camera".into())
            .spawn(move || {
                let result = record(&request, &dir, events, ready);
                if result.is_err() {
                    request.report("failed");
                }
                result.ok()
            });
        match worker {
            Ok(handle) => {
                // Wait for the device before starting the screen and WASAPI clocks.
                // A failed setup drops the sender and releases the screen immediately.
                let _ = wait.recv();
                Some(handle)
            }
            Err(_) => {
                self.report("failed");
                None
            }
        }
    }
}

// File handles can outlive a completed media operation briefly on Windows.
// Retain TempPath ownership through retries and never replace another take.
fn publish(mut path: TempPath, target: &Path) -> std::io::Result<()> {
    let mut delays = [20, 40, 80, 160, 320, 640].into_iter();
    loop {
        match path.persist_noclobber(target) {
            Ok(()) => return Ok(()),
            Err(e) if cfg!(windows) && matches!(e.error.raw_os_error(), Some(32 | 33)) => {
                let Some(delay) = delays.next() else {
                    return Err(e.error);
                };
                path = e.path;
                thread::sleep(Duration::from_millis(delay));
            }
            Err(e) => return Err(e.error),
        }
    }
}

/// Never infer a camera from stray files. The recorder must finish and the
/// same decoder used for export must be able to read a complete first frame.
pub fn attach(path: TempPath, dir: &Path, writer: &mut CvcapWriter) -> Result<()> {
    crate::gpu::pip::Camera::validate(&path)?;
    publish(path, &dir.join(TRACK))?;
    writer.set_camera_rel(Some(TRACK.into()));
    writer.edit_recipe_mut().camera_pip = Some(CameraPip {
        enabled: Some(true),
        ..Default::default()
    });
    Ok(())
}

#[cfg(not(windows))]
fn record(_: &CameraRequest, _: &Path, _: Receiver<bool>, _: Sender<()>) -> Result<TempPath> {
    Err("Camera capture is unavailable".into())
}

#[cfg(windows)]
fn record(
    request: &CameraRequest,
    dir: &Path,
    events: Receiver<bool>,
    ready: Sender<()>,
) -> Result<TempPath> {
    use std::time::Instant;
    use windows::{
        core::{AgileReference, Interface, HSTRING},
        Media::{
            Capture::{
                MediaCapture, MediaCaptureFailedEventHandler, MediaCaptureInitializationSettings,
                RecordLimitationExceededEventHandler, StreamingCaptureMode,
            },
            Devices::MediaCapturePauseBehavior,
            MediaProperties::{MediaEncodingProfile, VideoEncodingQuality},
        },
        Storage::StorageFile,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    use windows_future::{AsyncStatus, IAsyncAction, IAsyncInfo};

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }
    struct Device(MediaCapture);
    impl Drop for Device {
        fn drop(&mut self) {
            let _ = self.0.Close();
        }
    }

    // A disconnected device can leave a pending operation. Do not wait for
    // it indefinitely while finalizing the user's screen recording.
    fn wait<T: Interface>(action: T, setup: Option<&Receiver<bool>>) -> Result<T> {
        let info = action.cast::<IAsyncInfo>()?;
        let start = Instant::now();
        while info.Status()? == AsyncStatus::Started {
            if start.elapsed() > Duration::from_secs(8)
                || setup.is_some_and(|rx| rx.try_recv().is_err_and(|e| e.is_disconnected()))
            {
                let _ = info.Cancel();
                return Err("Camera operation cancelled".into());
            }
            thread::sleep(Duration::from_millis(3));
        }
        Ok(action)
    }

    // Windows may need the foreground STA to display its first-use consent
    // dialog. Only the agile reference and async action cross apartments.
    fn initialize() -> windows::core::Result<(AgileReference<MediaCapture>, IAsyncAction)> {
        let settings = MediaCaptureInitializationSettings::new()?;
        settings.SetStreamingCaptureMode(StreamingCaptureMode::Video)?;
        let capture = MediaCapture::new()?;
        Ok((
            AgileReference::new(&capture)?,
            capture.InitializeWithSettingsAsync(&settings)?,
        ))
    }

    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let _apartment = Apartment;
    let path = tempfile::Builder::new()
        .prefix(".camera-")
        .suffix(".mp4")
        .tempfile_in(dir)?
        .into_temp_path();
    if events.try_recv().is_err_and(|e| e.is_disconnected()) {
        return Err("Recording cancelled during camera setup".into());
    }
    let (tx, rx) = bounded(1);
    request.app.run_on_main_thread(move || {
        let _ = tx.send(initialize());
    })?;
    let (reference, init) = rx.recv_timeout(Duration::from_secs(5))??;
    let device = Device(reference.resolve()?);
    wait(init, Some(&events))?.join()?;
    let (fail, failed) = bounded(1);
    let limit = fail.clone();
    device
        .0
        .Failed(&MediaCaptureFailedEventHandler::new(move |_, _| {
            let _ = fail.try_send(());
            Ok(())
        }))?;
    device
        .0
        .RecordLimitationExceeded(&RecordLimitationExceededEventHandler::new(move |_| {
            let _ = limit.try_send(());
            Ok(())
        }))?;
    let file_path = HSTRING::from(std::path::absolute(&path)?.as_os_str());
    let file = wait(
        StorageFile::GetFileFromPathAsync(&file_path)?,
        Some(&events),
    )?
    .join()?;
    let profile = MediaEncodingProfile::CreateMp4(VideoEncodingQuality::HD720p)?;
    profile.SetAudio(None)?;
    let recorder = wait(
        device
            .0
            .PrepareLowLagRecordToStorageFileAsync(&profile, &file)?,
        Some(&events),
    )?
    .join()?;
    ready.send(())?;
    let mut started = false;
    loop {
        let running = crossbeam_channel::select! {
            recv(failed) -> _ => return Err("Camera disconnected".into()),
            recv(events) -> state => match state { Ok(value) => value, Err(_) => break },
        };
        let action = if !started {
            recorder.StartAsync()?
        } else if running {
            recorder.ResumeAsync()?
        } else {
            recorder.PauseAsync(MediaCapturePauseBehavior::RetainHardwareResources)?
        };
        wait(action, None)?.join()?;
        if !started {
            request.report("on");
        }
        started = true;
    }
    if !started {
        return Err("Camera was never started".into());
    }
    wait(recorder.StopAsync()?, None)?.join()?;
    wait(recorder.FinishAsync()?, None)?.join()?;
    if !failed.is_empty() {
        return Err("Camera recording failed".into());
    }
    Ok(path)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{fs, os::windows::fs::OpenOptionsExt};

    #[test]
    fn camera_publication_survives_a_brief_sharing_violation_without_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join(TRACK);
        let temp = || {
            tempfile::NamedTempFile::new_in(root.path())
                .unwrap()
                .into_temp_path()
        };
        let path = temp();
        fs::write(&path, b"first").unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let unlock = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            drop(lock);
        });
        publish(path, &target).unwrap();
        unlock.join().unwrap();
        assert!(publish(temp(), &target).is_err());
        assert_eq!(fs::read(target).unwrap(), b"first");
    }
}
