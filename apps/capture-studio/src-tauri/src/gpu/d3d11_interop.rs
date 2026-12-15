//! Render directly into a DX12 committed resource opened on the same adapter
//! by D3D11. Only NT handles and the adapter LUID cross the windows-rs versions.
use super::pipeline::{Compositor, Scene};
use wgpu::{hal::dx12, Backends, Device, Texture};
use windows::{
    core::Interface,
    Win32::{
        Foundation::{HANDLE, LUID},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_UNKNOWN,
            Direct3D11::*,
            Dxgi::{
                Common::DXGI_FORMAT_R8G8B8A8_UNORM, CreateDXGIFactory1, IDXGIAdapter, IDXGIFactory4,
            },
        },
    },
};
use windows_dx12::{
    core::Owned,
    Win32::{
        Foundation::{GENERIC_ALL, WAIT_OBJECT_0},
        Graphics::{
            Direct3D12::*,
            Dxgi::Common::{DXGI_FORMAT_R8G8B8A8_UNORM as RGBA8, DXGI_SAMPLE_DESC},
        },
        System::Threading::{CreateEventW, WaitForSingleObject},
    },
};

/// The consumer may enqueue reads on this immediate context for the duration
/// of the callback. The texture is overwritten on the next frame. An async
/// encoder must first convert into its own pool of input surfaces.
pub struct D3d11Frame<'a> {
    pub index: u64,
    pub source_ms: u64,
    pub context: &'a ID3D11DeviceContext4,
    pub texture: &'a ID3D11Texture2D,
}

pub(crate) struct Renderer {
    gpu: Compositor,
    shared: Shared,
}

struct Shared {
    queue: ID3D12CommandQueue,
    // These are two interfaces to a single, strictly increasing fence.
    // DX12 signals odd values after composition, D3D11 signals even values
    // after all reads. Neither queue may advance past the other's signal.
    produced: ID3D12Fence,
    consumed: ID3D11Fence,
    context: ID3D11DeviceContext4,
    texture: ID3D11Texture2D,
    released: u64,
}

fn fence_reached(completed: u64, value: u64) -> Result<bool, String> {
    // Device removal signals UINT64_MAX, including on a pending event.
    if completed == u64::MAX {
        return Err("D3D11 shared fence lost".into());
    }
    Ok(completed >= value)
}

fn device11(luid: LUID) -> windows::core::Result<(ID3D11Device5, ID3D11DeviceContext4)> {
    unsafe {
        let factory: IDXGIFactory4 = CreateDXGIFactory1()?;
        let adapter: IDXGIAdapter = factory.EnumAdapterByLuid(luid)?;
        let (mut device, mut context) = (None, None);
        D3D11CreateDevice(
            &adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )?;
        Ok((
            device.ok_or_else(windows::core::Error::empty)?.cast()?,
            context.ok_or_else(windows::core::Error::empty)?.cast()?,
        ))
    }
}

fn native(e: impl std::fmt::Display) -> String {
    format!("DX12/D3D11 interop: {e}")
}

impl Shared {
    fn open(
        device: &Device,
        (width, height): (u32, u32),
    ) -> Result<(Option<Texture>, Self), String> {
        // Clone COM references under wgpu's read lock. Importing the texture
        // inside this callback would try to re-enter the locked device.
        let (dx, queue) = unsafe {
            device.as_hal::<dx12::Api, _, _>(|hal| {
                hal.map(|d| (d.raw_device().clone(), d.raw_queue().clone()))
            })
        }
        .ok_or("D3D11 export requires a DX12 compositor")?;
        let id = unsafe { dx.GetAdapterLuid() };
        let (d11, context) = device11(LUID {
            LowPart: id.LowPart,
            HighPart: id.HighPart,
        })
        .map_err(native)?;

        let heap = D3D12_HEAP_PROPERTIES {
            Type: D3D12_HEAP_TYPE_DEFAULT,
            CreationNodeMask: 1,
            VisibleNodeMask: 1,
            ..Default::default()
        };
        let desc = D3D12_RESOURCE_DESC {
            Dimension: D3D12_RESOURCE_DIMENSION_TEXTURE2D,
            Width: width.into(),
            Height: height,
            DepthOrArraySize: 1,
            MipLevels: 1,
            Format: RGBA8,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Flags: D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET
                | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS,
            ..Default::default()
        };
        let mut resource: Option<ID3D12Resource> = None;
        unsafe {
            dx.CreateCommittedResource(
                &heap,
                D3D12_HEAP_FLAG_SHARED,
                &desc,
                D3D12_RESOURCE_STATE_COMMON,
                None,
                &mut resource,
            )
        }
        .map_err(native)?;
        let resource = resource.ok_or("Missing shared DX12 resource")?;
        // Open both objects once per stream. The unnamed NT handles can be
        // closed immediately, including if the second import fails.
        let texture: ID3D11Texture2D = unsafe {
            let handle = Owned::new(
                dx.CreateSharedHandle(&resource, None, GENERIC_ALL.0, None)
                    .map_err(native)?,
            );
            d11.OpenSharedResource1(HANDLE(handle.0)).map_err(native)?
        };
        let mut actual = D3D11_TEXTURE2D_DESC::default();
        unsafe { texture.GetDesc(&mut actual) };
        if (actual.Width, actual.Height) != (width, height)
            || actual.Format != DXGI_FORMAT_R8G8B8A8_UNORM
            || actual.SampleDesc.Count != 1
            || actual.ArraySize != 1
            || actual.MipLevels != 1
        {
            return Err("Unexpected D3D11 shared texture layout".into());
        }
        let produced: ID3D12Fence =
            unsafe { dx.CreateFence(0, D3D12_FENCE_FLAG_SHARED) }.map_err(native)?;
        let mut consumed = None;
        unsafe {
            let handle = Owned::new(
                dx.CreateSharedHandle(&produced, None, GENERIC_ALL.0, None)
                    .map_err(native)?,
            );
            d11.OpenSharedFence(HANDLE(handle.0), &mut consumed)
                .map_err(native)?;
        }
        let consumed = consumed.ok_or("Missing D3D11 shared fence")?;

        // Same device, zero-initialized committed heap, identical layout and
        // COMMON initial state. Ownership of the DX12 reference moves to wgpu.
        let spec = wgpu::TextureDescriptor {
            label: Some("ClickCapture D3D11 shared RGBA"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        };
        let target = unsafe {
            let raw = dx12::Device::texture_from_raw(
                resource,
                spec.format,
                spec.dimension,
                spec.size,
                spec.mip_level_count,
                spec.sample_count,
            );
            device.create_texture_from_hal::<dx12::Api>(raw, &spec)
        };
        Ok((
            Some(target),
            Self {
                queue,
                produced,
                consumed,
                context,
                texture,
                released: 0,
            },
        ))
    }

    fn wait(&self, value: u64) -> Result<(), String> {
        unsafe {
            if fence_reached(self.produced.GetCompletedValue(), value)? {
                return Ok(());
            }
            let event = Owned::new(CreateEventW(None, false, false, None).map_err(native)?);
            self.produced
                .SetEventOnCompletion(value, *event)
                .map_err(native)?;
            if WaitForSingleObject(*event, 10_000) != WAIT_OBJECT_0
                || !fence_reached(self.produced.GetCompletedValue(), value)?
            {
                return Err("D3D11 shared fence wait failed or timed out".into());
            }
        }
        Ok(())
    }
}

impl Renderer {
    pub(crate) fn new(input: (u32, u32), output: (u32, u32)) -> Result<Self, String> {
        let (gpu, shared) = Compositor::with_backend(input, output, Backends::DX12, |device| {
            Shared::open(device, output)
        })?;
        Ok(Self { gpu, shared })
    }

    pub(crate) fn render(
        &mut self,
        scene: Scene<'_>,
        consume: impl FnOnce(D3d11Frame<'_>) -> Result<(), String>,
    ) -> Result<(), String> {
        let s = &mut self.shared;
        let index = s.released / 2;
        let source_ms = scene.ms;
        let next = s.released.checked_add(2).ok_or("D3D11 fence exhausted")?;
        // At most two frames of commands in flight. The GPU wait below
        // protects the single texture even when the CPU is submitting ahead.
        s.wait(s.released.saturating_sub(2))?;
        self.gpu.submit_shared(scene)?;
        unsafe {
            s.queue.Signal(&s.produced, next - 1).map_err(native)?;
            s.context.Wait(&s.consumed, next - 1).map_err(native)?;
        }
        let result = consume(D3d11Frame {
            index,
            source_ms,
            context: &s.context,
            texture: &s.texture,
        });
        // Always release, even on a consumer error. Never enqueue a GPU wait
        // until the matching signal has been submitted and flushed.
        unsafe {
            s.context.Signal(&s.consumed, next).map_err(native)?;
            s.context.Flush();
            s.released = next;
            s.queue.Wait(&s.produced, next).map_err(native)?;
        }
        result
    }

    pub(crate) fn finish(self) -> Result<u64, String> {
        self.shared.wait(self.shared.released)?;
        Ok(self.shared.released / 2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::{
        physics::Pose,
        pip::{Layer, SIDE},
    };
    use cvcap::{CursorSample, EditRecipe, FrameUpdate, RedactionEntry};
    use std::sync::Arc;

    #[test]
    fn shared_fence_cannot_release_a_frame_on_device_loss_or_producer_signal() {
        assert!(fence_reached(0, 0).unwrap());
        assert!(!fence_reached(5, 6).unwrap());
        assert!(fence_reached(6, 6).unwrap());
        assert!(fence_reached(7, 6).unwrap());
        assert!(fence_reached(u64::MAX, 0).is_err());
        assert!(fence_reached(u64::MAX, 6).is_err());
    }

    // Retain a GPU snapshot per frame and map only after draining. Mapping in
    // the callback would serialize both queues and could hide missing waits.
    fn snapshot(frame: &D3d11Frame<'_>, area: Option<D3D11_BOX>) -> ID3D11Texture2D {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            frame.texture.GetDesc(&mut desc);
            if let Some(b) = area {
                assert!(b.right <= desc.Width && b.bottom <= desc.Height);
                desc.Width = b.right - b.left;
                desc.Height = b.bottom - b.top;
            }
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            let mut copy = None;
            frame
                .context
                .GetDevice()
                .unwrap()
                .CreateTexture2D(&desc, None, Some(&mut copy))
                .unwrap();
            let copy = copy.unwrap();
            frame.context.CopySubresourceRegion(
                &copy,
                0,
                0,
                0,
                0,
                frame.texture,
                0,
                area.as_ref().map(std::ptr::from_ref),
            );
            copy
        }
    }

    fn pixels(ctx: &ID3D11DeviceContext4, texture: &ID3D11Texture2D) -> Vec<u8> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(texture, 0, D3D11_MAP_READ, 0, Some(&mut map))
                .unwrap();
            let mut bytes = Vec::new();
            for y in 0..desc.Height {
                let row = map.pData.cast::<u8>().add((y * map.RowPitch) as usize);
                bytes.extend_from_slice(std::slice::from_raw_parts(row, desc.Width as usize * 4));
            }
            ctx.Unmap(texture, 0);
            bytes
        }
    }

    #[test]
    #[ignore = "Requires physical DX12 and D3D11.4 on the same adapter"]
    fn shared_d3d11_matches_dx12_readback_after_drain() {
        let size = (321, 180);
        let mut renderer = Renderer::new(size, size).unwrap();
        let (mut reference, ()) =
            Compositor::with_backend(size, size, Backends::DX12, |_| Ok((None, ()))).unwrap();
        let mut recipe = EditRecipe::default();
        recipe.frame.padding = 0;
        recipe.frame.radius = 0;
        recipe.redactions.push(RedactionEntry {
            id: "test".into(),
            mode: "solid".into(),
            start_ms: 50,
            end_ms: 130,
            x: 0.4,
            y: 0.4,
            w: 0.2,
            h: 0.2,
        });
        recipe.captions.cues = vec![
            serde_json::json!({"word":"First","startMs":0,"endMs":70}),
            serde_json::json!({"word":"Second","startMs":70,"endMs":160}),
        ];
        let pose = Pose {
            fx: 0.5,
            fy: 0.5,
            scale: 1.0,
            press: 1.0,
            tilt: 0.0,
            cursor: CursorSample {
                t: 0,
                nx: 0.5,
                ny: 0.5,
                visible: false,
                shape: "arrow".into(),
                down: false,
            },
        };
        let frame = FrameUpdate::from(Arc::new([210, 175, 22, 255].repeat(321 * 180)));
        let mut expected = vec![];
        let mut actual = vec![];
        let ctx = renderer.shared.context.clone();
        for shared in [false, true] {
            for i in 0..20 {
                let camera = [30 + i as u8 * 10, 80, 85, 255].repeat(SIDE.pow(2) as usize);
                let pip = Layer {
                    frame_index: i,
                    masked: false,
                    rgba: &camera,
                    rect: [40.0, 40.0, 60.0, 30.0],
                };
                let ms = (i % 5) * 40;
                let scene = Scene {
                    frame: &frame,
                    recipe: &recipe,
                    pose: &pose,
                    previous: &pose,
                    ms,
                    events: &[],
                    pip: Some(&pip),
                };
                if shared {
                    renderer
                        .render(scene, |f| {
                            assert_eq!((f.index, f.source_ms), (i, ms));
                            actual.push(snapshot(&f, None));
                            Ok(())
                        })
                        .unwrap();
                } else {
                    let slot = reference.take_readback().unwrap();
                    let pending = reference.submit(slot, scene).unwrap();
                    expected.push(pending.consume(|p| p.into_owned()).unwrap().1);
                }
            }
        }
        assert_eq!(renderer.finish().unwrap(), 20);
        for (i, snapshot) in actual.iter().enumerate() {
            let rgba = pixels(&ctx, snapshot);
            assert!(
                rgba == expected[i],
                "D3D11 frame {i} differs from DX12 readback"
            );
            assert_eq!(rgba[(40 * 321 + 40) * 4], 30 + i as u8 * 10);
            assert_eq!(
                rgba[(90 * 321 + 160) * 4],
                if matches!(i % 5, 2 | 3) { 15 } else { 210 }
            );
        }
    }

    #[test]
    #[ignore = "4K60 synthetic CVCap and physical Windows shared texture"]
    fn shared_d3d11_4k60_follows_edits_and_stops_on_sink_error() {
        use crate::export::{render_cvcap_to_d3d11, Mp4ExportOptions};
        use cvcap::{CutEntry, CvcapWriter, CvcapWriterConfig, DirtyRect, SpeedRamp, TileEncoding};
        let root = tempfile::tempdir().unwrap();
        let package = root.path().join("shared.cvcap");
        let mut writer = CvcapWriter::create(
            &package,
            CvcapWriterConfig {
                width: 3840,
                height: 2160,
                nominal_fps: 60,
                encoding: TileEncoding::Zpng,
                ..Default::default()
            },
        )
        .unwrap();
        let recipe = writer.edit_recipe_mut();
        recipe.frame.padding = 0;
        recipe.frame.radius = 0;
        recipe.cuts.push(CutEntry {
            id: "gap".into(),
            start_ms: 500,
            end_ms: 1000,
            reason: "test".into(),
        });
        recipe.speed_ramps.push(SpeedRamp {
            id: "fast".into(),
            start_ms: 1000,
            end_ms: 2000,
            rate: 2.0,
        });
        let time = |i: u64| {
            if i < 30 {
                (i * 1000 + 30) / 60
            } else {
                (i * 1000 + 15) / 30
            }
        };
        let area = DirtyRect {
            x: 1024,
            y: 512,
            width: 64,
            height: 64,
        };
        let mut rgba = [10, 35, 70, 255].repeat(3840 * 2160);
        for i in 0..60 {
            for y in 512..576 {
                let start = (y * 3840 + 1024) * 4;
                for p in rgba[start..start + 64 * 4].chunks_exact_mut(4) {
                    p[0] = i as u8 + 100;
                }
            }
            writer
                .write_frame_rgba_with_dirty_regions(
                    time(i) as u32,
                    &rgba,
                    (i > 0).then_some(std::slice::from_ref(&area)),
                )
                .unwrap();
        }
        writer.finish(Some(2000), false).unwrap();
        let opts = Mp4ExportOptions {
            resolution: "4k".into(),
            fps: 60,
        };
        let mut samples = Vec::new();
        let mut context = None;
        let start = std::time::Instant::now();
        let count = render_cvcap_to_d3d11(&package, &opts, |frame| {
            assert_eq!(frame.index, samples.len() as u64);
            assert_eq!(frame.source_ms, time(frame.index));
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            unsafe { frame.texture.GetDesc(&mut desc) };
            assert_eq!((desc.Width, desc.Height), (3840, 2160));
            context.get_or_insert_with(|| frame.context.clone());
            samples.push(snapshot(
                &frame,
                Some(D3D11_BOX {
                    left: 1056,
                    right: 1057,
                    top: 544,
                    bottom: 545,
                    front: 0,
                    back: 1,
                }),
            ));
            Ok(())
        })
        .unwrap();
        eprintln!(
            "4K60 shared texture, drained={count}, elapsed={:?}",
            start.elapsed()
        );
        assert_eq!(count, 60);
        let context = context.unwrap();
        for (i, sample) in samples.iter().enumerate() {
            assert_eq!(pixels(&context, sample), [i as u8 + 100, 35, 70, 255]);
        }
        let mut received = Vec::new();
        let result = render_cvcap_to_d3d11(&package, &opts, |frame| {
            received.push(frame.index);
            if frame.index == 2 {
                return Err("sink stopped".into());
            }
            Ok(())
        });
        assert_eq!(result, Err("sink stopped".into()));
        assert_eq!(received, [0, 1, 2]);
    }
}
