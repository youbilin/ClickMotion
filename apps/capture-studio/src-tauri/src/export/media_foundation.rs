//! Native Windows H.264/AAC sink. Only encoded samples leave the video pipeline.
use super::{render_cvcap_to_d3d11, D3d11Frame, Mp4ExportOptions, TimelineSpan};
use std::{
    fs::File,
    io::Read,
    mem::ManuallyDrop,
    path::Path,
    time::{Duration, Instant},
};
use windows::{
    core::{Interface, Result as WinResult, GUID, HSTRING},
    Win32::{
        Graphics::{Direct3D11::*, Dxgi::Common::*},
        Media::MediaFoundation::*,
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
    },
};

struct Runtime;
impl Runtime {
    fn start() -> WinResult<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
                CoUninitialize();
                return Err(e);
            }
        }
        Ok(Self)
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

fn timestamp(index: u64, rate: u32) -> i64 {
    (index * 10_000_000 / u64::from(rate)) as i64
}

fn required<T>(item: Option<T>) -> WinResult<T> {
    item.ok_or_else(windows::core::Error::empty)
}

fn attributes() -> WinResult<IMFAttributes> {
    let mut a = None;
    unsafe { MFCreateAttributes(&mut a, 5)? };
    required(a)
}

fn video_type((w, h): (u32, u32), fps: u32, subtype: GUID) -> WinResult<IMFMediaType> {
    let pair = |x: u32, y: u32| (u64::from(x) << 32) | u64::from(y);
    unsafe {
        let t = MFCreateMediaType()?;
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        t.SetGUID(&MF_MT_SUBTYPE, &subtype)?;
        t.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?;
        t.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
        t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
        t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
        if subtype == MFVideoFormat_H264 {
            t.SetUINT32(
                &MF_MT_AVG_BITRATE,
                if w * h > 2_100_000 {
                    48_000_000
                } else {
                    14_000_000
                },
            )?;
            t.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
        }
        Ok(t)
    }
}

fn audio_type(aac: bool) -> WinResult<IMFMediaType> {
    unsafe {
        let t = MFCreateMediaType()?;
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        t.SetGUID(
            &MF_MT_SUBTYPE,
            if aac {
                &MFAudioFormat_AAC
            } else {
                &MFAudioFormat_PCM
            },
        )?;
        t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
        t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, 48_000)?;
        t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        t.SetUINT32(
            &MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
            if aac { 24_000 } else { 192_000 },
        )?;
        if !aac {
            t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)?;
        }
        Ok(t)
    }
}

struct Converter {
    device: ID3D11VideoDevice,
    context: ID3D11VideoContext1,
    processor: ID3D11VideoProcessor,
    formats: ID3D11VideoProcessorEnumerator1,
    input: ID3D11VideoProcessorInputView,
    pool: IMFVideoSampleAllocatorEx,
}

impl Converter {
    fn new(
        frame: &D3d11Frame<'_>,
        manager: &IMFDXGIDeviceManager,
        size: (u32, u32),
        fps: u32,
        ty: &IMFMediaType,
    ) -> WinResult<Self> {
        let (w, h) = size;
        unsafe {
            let device: ID3D11VideoDevice = frame.texture.GetDevice()?.cast()?;
            let context: ID3D11VideoContext1 = frame.context.cast()?;
            let rate = DXGI_RATIONAL {
                Numerator: fps,
                Denominator: 1,
            };
            let formats: ID3D11VideoProcessorEnumerator1 = device
                .CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: rate,
                    OutputFrameRate: rate,
                    InputWidth: w,
                    InputHeight: h,
                    OutputWidth: w,
                    OutputHeight: h,
                    Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                })?
                .cast()?;
            let rgb = DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709;
            let yuv = DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709;
            if !formats
                .CheckVideoProcessorFormatConversion(
                    DXGI_FORMAT_R8G8B8A8_UNORM,
                    rgb,
                    DXGI_FORMAT_NV12,
                    yuv,
                )?
                .as_bool()
            {
                return Err(MF_E_UNSUPPORTED_D3D_TYPE.into());
            }
            let processor = device.CreateVideoProcessor(&formats, 0)?;
            context.VideoProcessorSetStreamColorSpace1(&processor, 0, rgb);
            context.VideoProcessorSetOutputColorSpace1(&processor, yuv);
            context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            let mut input = None;
            device.CreateVideoProcessorInputView(
                frame.texture,
                &formats,
                &D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut input),
            )?;
            // Only MF returns a texture to this pool, after its last sample reference is gone.
            let mut raw = std::ptr::null_mut();
            MFCreateVideoSampleAllocatorEx(&IMFVideoSampleAllocatorEx::IID, &mut raw)?;
            let pool = IMFVideoSampleAllocatorEx::from_raw(raw);
            pool.SetDirectXManager(manager)?;
            let attrs = attributes()?;
            attrs.SetUINT32(&MF_SA_D3D11_BINDFLAGS, D3D11_BIND_RENDER_TARGET.0 as u32)?;
            pool.InitializeSampleAllocatorEx(3, 16, &attrs, ty)?;
            Ok(Self {
                device,
                context,
                processor,
                formats,
                input: required(input)?,
                pool,
            })
        }
    }

    fn convert(&self) -> WinResult<IMFSample> {
        unsafe {
            let start = Instant::now();
            let sample = loop {
                match self.pool.AllocateSample() {
                    Err(e)
                        if e.code() == MF_E_SAMPLEALLOCATOR_EMPTY
                            && start.elapsed() < Duration::from_secs(10) =>
                    {
                        std::thread::sleep(Duration::from_millis(1))
                    }
                    other => break other?,
                }
            };
            let buffer: IMFDXGIBuffer = sample.GetBufferByIndex(0)?.cast()?;
            let mut raw = std::ptr::null_mut();
            buffer.GetResource(&ID3D11Texture2D::IID, &mut raw)?;
            let surface = ID3D11Texture2D::from_raw(raw);
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            surface.GetDesc(&mut desc);
            let sub = buffer.GetSubresourceIndex()?;
            if desc.Format != DXGI_FORMAT_NV12 || desc.MipLevels != 1 || sub >= desc.ArraySize {
                return Err(MF_E_UNSUPPORTED_D3D_TYPE.into());
            }
            let view = if desc.ArraySize > 1 {
                D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2DARRAY,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 {
                        Texture2DArray: D3D11_TEX2D_ARRAY_VPOV {
                            MipSlice: 0,
                            FirstArraySlice: sub,
                            ArraySize: 1,
                        },
                    },
                }
            } else {
                D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                }
            };
            let mut output = None;
            self.device.CreateVideoProcessorOutputView(
                &surface,
                &self.formats,
                &view,
                Some(&mut output),
            )?;
            let output = required(output)?;
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: ManuallyDrop::new(Some(self.input.clone())),
                ..Default::default()
            };
            let blit = self.context.VideoProcessorBlt(
                &self.processor,
                &output,
                0,
                std::slice::from_ref(&stream),
            );
            ManuallyDrop::drop(&mut stream.pInputSurface);
            blit?;
            // A DXGI buffer starts with zero valid bytes, even after a successful blit.
            sample
                .GetBufferByIndex(0)?
                .SetCurrentLength(desc.Width * desc.Height * 3 / 2)?;
            Ok(sample)
        }
    }
}

struct Sink {
    writer: IMFSinkWriter,
    video: u32,
    audio: Option<u32>,
    converter: Converter,
}

impl Sink {
    fn open(
        path: &Path,
        frame: &D3d11Frame<'_>,
        size: (u32, u32),
        fps: u32,
        sound: bool,
    ) -> WinResult<Self> {
        unsafe {
            let dev = frame.texture.GetDevice()?;
            let _ = dev
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            let (mut token, mut manager) = (0, None);
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
            let manager = required(manager)?;
            manager.ResetDevice(&dev, token)?;
            let attrs = attributes()?;
            attrs.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &manager)?;
            attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
            attrs.SetUINT32(&MF_LOW_LATENCY, 1)?;
            let input = video_type(size, fps, MFVideoFormat_NV12)?;
            let converter = Converter::new(frame, &manager, size, fps, &input)?;
            let writer = MFCreateSinkWriterFromURL(&HSTRING::from(path.as_os_str()), None, &attrs)?;
            let video = writer.AddStream(&video_type(size, fps, MFVideoFormat_H264)?)?;
            let audio = if sound {
                Some(writer.AddStream(&audio_type(true)?)?)
            } else {
                None
            };
            writer.SetInputMediaType(video, &input, None)?;
            if let Some(id) = audio {
                writer.SetInputMediaType(id, &audio_type(false)?, None)?;
            }
            writer.BeginWriting()?;
            // Enabling acceleration alone permits a software sink. Inspect the actual transform.
            let mut transform = None;
            let mut category = GUID::zeroed();
            writer.cast::<IMFSinkWriterEx>()?.GetTransformForStream(
                video,
                0,
                Some(&mut category),
                &mut transform,
            )?;
            let a = required(transform)?.GetAttributes()?;
            let hw = a
                .GetStringLength(&MFT_ENUM_HARDWARE_URL_Attribute)
                .unwrap_or_default();
            let aware = a.GetUINT32(&MF_SA_D3D11_AWARE).unwrap_or_default();
            let asynchronous = a.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or_default();
            if category != MFT_CATEGORY_VIDEO_ENCODER || hw == 0 || aware == 0 || asynchronous == 0
            {
                return Err(MF_E_UNSUPPORTED_D3D_TYPE.into());
            }
            eprintln!("Media Foundation: D3D11 hardware H.264 ({size:?}, {fps} fps)");
            Ok(Self {
                writer,
                video,
                audio,
                converter,
            })
        }
    }

    fn write(
        &self,
        id: u32,
        sample: &IMFSample,
        index: u64,
        count: u64,
        rate: u32,
    ) -> WinResult<()> {
        let t = timestamp(index, rate);
        unsafe {
            sample.SetSampleTime(t)?;
            sample.SetSampleDuration(timestamp(index + count, rate) - t)?;
            self.writer.WriteSample(id, sample)
        }
    }

    fn push(&self, index: u64, fps: u32, mix: Option<&mut File>, samples: u64) -> WinResult<()> {
        let picture = self.converter.convert()?;
        self.write(self.video, &picture, index, 1, fps)?;
        if let (Some(id), Some(file)) = (self.audio, mix) {
            let start = index * 48000 / u64::from(fps);
            let end = ((index + 1) * 48000 / u64::from(fps)).min(samples);
            if end <= start {
                return Ok(());
            }
            let mut floats = vec![0f32; ((end - start) * 2) as usize];
            file.read_exact(bytemuck::cast_slice_mut(&mut floats))?;
            let bytes = (end - start) as u32 * 4;
            unsafe {
                let buf = MFCreateMemoryBuffer(bytes)?;
                let mut p = std::ptr::null_mut();
                buf.Lock(&mut p, None, None)?;
                for (i, x) in floats.into_iter().enumerate() {
                    p.cast::<i16>()
                        .add(i)
                        .write_unaligned((x * 32768.0).round() as i16);
                }
                buf.Unlock()?;
                buf.SetCurrentLength(bytes)?;
                let sound = MFCreateSample()?;
                sound.AddBuffer(&buf)?;
                self.write(id, &sound, start, end - start, 48000)?;
            }
        }
        Ok(())
    }
}

pub(super) fn export(
    package: &Path,
    output: &Path,
    opts: &Mp4ExportOptions,
    size: (u32, u32),
    fps: u32,
    spans: &[TimelineSpan],
    inputs: &[(&Path, f64)],
) -> Result<(), String> {
    let _runtime = Runtime::start().map_err(|e| format!("MF startup: {e}"))?;
    let temp = tempfile::Builder::new()
        .suffix(".mp4")
        .tempfile_in(output.parent().unwrap_or(Path::new(".")))
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let mix = if inputs.is_empty() {
        None
    } else {
        Some(crate::audio_stretch::prepare(spans, inputs).map_err(|e| e.to_string())?)
    };
    let mut file = mix
        .as_ref()
        .map(|m| m.reopen())
        .transpose()
        .map_err(|e| e.to_string())?;
    let samples = spans.last().ok_or("Missing timeline")?.out_end_ms * 48;
    let mut sink = None;
    render_cvcap_to_d3d11(package, opts, |frame| {
        let s = match &sink {
            Some(s) => s,
            None => sink.insert(
                Sink::open(&temp, &frame, size, fps, file.is_some())
                    .map_err(|e| format!("MF initialization: {e}"))?,
            ),
        };
        s.push(frame.index, fps, file.as_mut(), samples)
            .map_err(|e| format!("MF frame {}: {e}", frame.index))
    })?;
    let sink = sink.ok_or("Empty video")?;
    unsafe { sink.writer.Finalize() }.map_err(|e| format!("MF finalize: {e}"))?;
    drop(sink);
    temp.persist(output).map_err(|e| e.to_string())
}

#[test]
fn sample_clock_has_no_accumulated_rounding_error() {
    for fps in [30, 60] {
        let mut t = 0;
        for i in 0..fps as u64 * 3600 {
            t += timestamp(i + 1, fps) - timestamp(i, fps);
        }
        assert_eq!(t, 36_000_000_000);
    }
}
