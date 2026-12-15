use super::{
    device,
    physics::Pose,
    readback::{Pending, Readback},
    upload,
};
use crate::export::parse_hex_rgb;
use cvcap::{EditRecipe, EventRecord, FrameUpdate};
use std::borrow::Cow;
use std::sync::{Arc, Weak};
use wgpu::{util::DeviceExt, *};

const FORMAT: TextureFormat = TextureFormat::Rgba8Unorm;

pub(crate) struct Scene<'a> {
    pub frame: &'a FrameUpdate,
    pub recipe: &'a EditRecipe,
    pub pose: &'a Pose,
    pub previous: &'a Pose,
    pub ms: u64,
    pub events: &'a [EventRecord],
    pub pip: Option<&'a super::pip::Layer<'a>>,
}

fn pipeline(device: &Device, source: &str) -> RenderPipeline {
    let code = format!("{}\n{}", include_str!("shaders/fullscreen.wgsl"), source);
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: None,
        source: ShaderSource::Wgsl(code.into()),
    });
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: None,
        layout: None,
        vertex: VertexState {
            module: &module,
            entry_point: Some("vertex"),
            buffers: &[],
            compilation_options: Default::default(),
        },
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some("fragment"),
            targets: &[Some(FORMAT.into())],
            compilation_options: Default::default(),
        }),
        multiview: None,
        cache: None,
    })
}

// The second blur pass writes back into the source texture. Its identity
// therefore includes the exact, ordered, pixel-aligned mask commands.
fn active_masks(recipe: &EditRecipe, ms: u64, w: u32, h: u32) -> Vec<[u32; 5]> {
    recipe
        .redactions
        .iter()
        .filter(|r| r.start_ms <= ms && ms <= r.end_ms)
        .filter_map(|red| {
            let x = (red.x * w as f64).floor() as u32;
            let y = (red.y * h as f64).floor() as u32;
            let right = (((red.x + red.w) * w as f64).ceil() as u32).min(w);
            let bottom = (((red.y + red.h) * h as f64).ceil() as u32).min(h);
            let mode = match red.mode.as_str() {
                "solid" => 2,
                "mosaic" => 1,
                _ => 0,
            };
            (x < right && y < bottom).then_some([x, y, right, bottom, mode])
        })
        .collect()
}

#[derive(Default)]
struct Resident {
    // Keep identity without pinning a decoded 4K frame after LRU eviction.
    source: Weak<Vec<u8>>,
    masks: Vec<[u32; 5]>,
    // Each compositor belongs to exactly one package and camera decoder.
    camera: Option<(u64, bool)>,
}

impl Resident {
    fn matches(&self, raw: &Arc<Vec<u8>>, masks: &[[u32; 5]]) -> bool {
        self.source.as_ptr() == Arc::as_ptr(raw) && self.masks == masks
    }
}

#[cfg(test)]
#[derive(Debug, Default)]
pub struct Transfers {
    source_uploads: usize,
    region_uploads: usize,
    source_bytes: u64,
    camera_uploads: usize,
    packed_frames: usize,
    borrowed_frames: usize,
}

pub struct Compositor {
    resident: Resident,
    partial_upload: bool,
    upload_scratch: Vec<u8>,
    #[cfg(test)]
    pub transfers: Transfers,
    device: Device,
    queue: Queue,
    scene: RenderPipeline,
    mask: RenderPipeline,
    source: Texture,
    scratch: Texture,
    target: Texture,
    camera: Texture,
    sampler: Sampler,
    readback: Option<Readback>,
    text: super::text_glyphon::Text,
}

impl Compositor {
    pub fn new(input: (u32, u32), output: (u32, u32)) -> Result<Self, String> {
        Self::with_backend(input, output, Backends::all(), |_| Ok((None, ()))).map(|(gpu, ())| gpu)
    }

    pub(super) fn with_backend<T>(
        (w, h): (u32, u32),
        (ow, oh): (u32, u32),
        backends: Backends,
        create_target: impl FnOnce(&Device) -> Result<(Option<Texture>, T), String>,
    ) -> Result<(Self, T), String> {
        if [w, h, ow, oh].contains(&0) {
            return Err("Unsupported frame dimensions".into());
        }
        let (device, queue) = device::request(w.max(h).max(ow).max(oh), backends)?;
        let (native, output) = create_target(&device)?;
        let readback = if native.is_none() {
            Some(Readback::new(&device, ow, oh)?)
        } else {
            None
        };
        device.push_error_scope(ErrorFilter::Validation);
        let texture = |width, height| {
            device.create_texture(&TextureDescriptor {
                label: None,
                size: Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format: FORMAT,
                usage: TextureUsages::COPY_DST
                    | TextureUsages::TEXTURE_BINDING
                    | TextureUsages::RENDER_ATTACHMENT
                    | TextureUsages::COPY_SRC,
                view_formats: &[],
            })
        };
        let source = texture(w, h);
        let scratch = texture(w, h);
        let target = native.unwrap_or_else(|| texture(ow, oh));
        let camera = texture(super::pip::SIDE, super::pip::SIDE);
        let sampler = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear,
            mag_filter: FilterMode::Linear,
            ..Default::default()
        });
        let scene = pipeline(&device, include_str!("shaders/scene.wgsl"));
        let mask = pipeline(&device, include_str!("shaders/redaction_blur.wgsl"));
        if let Some(e) = pollster::block_on(device.pop_error_scope()) {
            return Err(e.to_string());
        }
        Ok((
            Self {
                readback,
                resident: Resident::default(),
                partial_upload: std::env::var("CLICKCAPTURE_GPU_UPLOAD").as_deref() != Ok("full"),
                upload_scratch: Vec::new(),
                #[cfg(test)]
                transfers: Transfers::default(),
                device,
                queue,
                scene,
                mask,
                source,
                scratch,
                target,
                camera,
                sampler,
                text: Default::default(),
            },
            output,
        ))
    }

    fn pass(
        &self,
        encoder: &mut CommandEncoder,
        src: &Texture,
        dst: &Texture,
        params: &[u8],
        rect: Option<[u32; 4]>,
    ) {
        let pipeline = if rect.is_some() {
            &self.mask
        } else {
            &self.scene
        };
        let view = dst.create_view(&Default::default());
        let input = src.create_view(&Default::default());
        let uniform = self.device.create_buffer_init(&util::BufferInitDescriptor {
            label: None,
            contents: params,
            usage: BufferUsages::UNIFORM,
        });
        let mut entries = vec![
            BindGroupEntry {
                binding: 0,
                resource: BindingResource::TextureView(&input),
            },
            BindGroupEntry {
                binding: 1,
                resource: uniform.as_entire_binding(),
            },
        ];
        let camera_view = self.camera.create_view(&Default::default());
        if rect.is_none() {
            entries.push(BindGroupEntry {
                binding: 3,
                resource: BindingResource::TextureView(&camera_view),
            });
            entries.push(BindGroupEntry {
                binding: 2,
                resource: BindingResource::Sampler(&self.sampler),
            });
        }
        let group = self.device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &entries,
        });
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            color_attachments: &[Some(RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Load,
                    store: StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        if let Some([x, y, w, h]) = rect {
            pass.set_scissor_rect(x, y, w, h);
        }
        pass.draw(0..3, 0..1);
    }

    pub fn render<T>(
        &mut self,
        frame: &FrameUpdate,
        recipe: &EditRecipe,
        pose: &Pose,
        previous: &Pose,
        ms: u64,
        events: &[EventRecord],
        pip: Option<&super::pip::Layer>,
        consume: impl FnOnce(Cow<'_, [u8]>) -> T,
    ) -> Result<T, String> {
        let slot = self.take_readback()?;
        let pending = self.submit(
            slot,
            Scene {
                frame,
                recipe,
                pose,
                previous,
                ms,
                events,
                pip,
            },
        )?;
        match pending.consume(consume) {
            Ok((slot, value)) => {
                self.readback = Some(slot);
                Ok(value)
            }
            Err(error) => {
                self.resident = Resident::default();
                Err(error)
            }
        }
    }

    pub(crate) fn take_readback(&mut self) -> Result<Readback, String> {
        match self.readback.take() {
            Some(slot) => Ok(slot),
            None => Readback::new(&self.device, self.target.width(), self.target.height()),
        }
    }

    pub(crate) fn submit(&mut self, slot: Readback, scene: Scene<'_>) -> Result<Pending, String> {
        let encoder = self.encode(scene)?;
        #[cfg(test)]
        if slot.padded() {
            self.transfers.packed_frames += 1;
        } else {
            self.transfers.borrowed_frames += 1;
        }
        Ok(slot.submit(&self.device, &self.queue, encoder, &self.target))
    }

    #[cfg(windows)]
    pub(super) fn submit_shared(&mut self, scene: Scene<'_>) -> Result<(), String> {
        let mut encoder = self.encode(scene)?;
        // DX12 maps PRESENT to COMMON. Keep wgpu's tracker in sync with
        // the state in which D3D11 acquires and releases the shared texture.
        encoder.transition_resources(
            std::iter::empty(),
            std::iter::once(TextureTransition {
                texture: &self.target,
                selector: None,
                state: TextureUses::PRESENT,
            }),
        );
        self.queue.submit([encoder.finish()]);
        Ok(())
    }

    fn encode(&mut self, scene: Scene<'_>) -> Result<CommandEncoder, String> {
        let Scene {
            frame,
            recipe,
            pose,
            previous,
            ms,
            events,
            pip,
        } = scene;
        let (w, h) = (self.source.width(), self.source.height());
        let (ow, oh) = (self.target.width(), self.target.height());
        let raw = frame.rgba();
        if raw.len() != w as usize * h as usize * 4 {
            return Err("Invalid source frame".into());
        }
        // A single queue orders all texture changes and copies. Publish the
        // identity on submission so the next draw can reuse the texture while
        // the writer waits for the previous frame. A failed export drops it.
        let previous_textures = std::mem::take(&mut self.resident);
        let masks = active_masks(recipe, ms, w, h);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let unchanged = previous_textures.matches(raw, &masks);
        let regions = if !unchanged && self.partial_upload && previous_textures.masks == masks {
            frame
                .dirty_since(&previous_textures.source)
                .and_then(|tiles| upload::regions(tiles, w, h, &masks))
        } else {
            None
        };
        if let Some(regions) = regions {
            // Every update is disjoint from all active masks. Re-running
            // either blur pass here would progressively blur resident pixels.
            for r in regions {
                let data = upload::packed(raw, w, r, &mut self.upload_scratch);
                let mut destination = self.source.as_image_copy();
                destination.origin = Origin3d {
                    x: r.x,
                    y: r.y,
                    z: 0,
                };
                self.queue.write_texture(
                    destination,
                    data,
                    TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(r.width * 4),
                        rows_per_image: None,
                    },
                    Extent3d {
                        width: r.width,
                        height: r.height,
                        depth_or_array_layers: 1,
                    },
                );
                #[cfg(test)]
                {
                    self.transfers.region_uploads += 1;
                    self.transfers.source_bytes += data.len() as u64;
                }
            }
        } else if !unchanged {
            self.queue.write_texture(
                self.source.as_image_copy(),
                raw,
                TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(w * 4),
                    rows_per_image: None,
                },
                self.source.size(),
            );
            #[cfg(test)]
            {
                self.transfers.source_uploads += 1;
                self.transfers.source_bytes += raw.len() as u64;
            }
            for &[x, y, right, bottom, mode] in &masks {
                for (src, dst, dx, dy) in [
                    (&self.source, &self.scratch, 1, 0),
                    (&self.scratch, &self.source, 0, 1),
                ] {
                    let params = [x, y, right, bottom, dx, dy, mode, 0];
                    self.pass(
                        &mut encoder,
                        src,
                        dst,
                        bytemuck::cast_slice(&params),
                        Some([x, y, right - x, bottom - y]),
                    );
                }
            }
        }
        let bg = &recipe.frame.background;
        let rgb =
            |hex: Option<&str>, fallback| parse_hex_rgb(hex, fallback).map(|v| v as f64 / 255.0);
        let (a, b) = if bg.kind == "solid" {
            let v = rgb(bg.color.as_deref(), [19, 21, 26]);
            (v, v)
        } else {
            (
                rgb(bg.from.as_deref(), [22, 27, 38]),
                rgb(bg.to.as_deref(), [11, 13, 18]),
            )
        };
        let (width, height) = (ow as f64, oh as f64);
        let unit = width / 1280.0;
        let pad = recipe.frame.padding as f64 * unit;
        let fit = ((width - 2.0 * pad).max(64.0) / w as f64)
            .min((height - 2.0 * pad).max(64.0) / h as f64);
        let (dw, dh) = (fit * w as f64, fit * h as f64);
        let radius = (recipe.frame.radius as f64 * unit).min(dw.min(dh) / 2.0);
        let dz = (1.0 / pose.scale - 1.0 / previous.scale).abs() * 0.5;
        let velocity = (((pose.fx - previous.fx).abs() + dz) * dw)
            .hypot(((pose.fy - previous.fy).abs() + dz) * dh)
            * pose.scale;
        let opt = recipe.camera_physics.as_ref();
        let threshold = opt
            .and_then(|o| o.motion_blur_threshold_px)
            .unwrap_or(18.0)
            .max(0.0);
        let samples =
            if velocity > threshold && opt.and_then(|o| o.motion_blur_enabled) != Some(false) {
                opt.and_then(|o| o.motion_blur_samples)
                    .unwrap_or(10)
                    .clamp(8, 12)
            } else {
                1
            };
        let sharp = pose.scale >= 1.5 && velocity <= threshold;
        let c = &pose.cursor;
        let shape = match c.shape.as_str() {
            "ibeam" => 1.0,
            "hand" => 2.0,
            _ => 0.0,
        };
        let size = if c.visible {
            recipe.cursor.scale * unit * pose.press
        } else {
            0.0
        };
        let recent = events.partition_point(|e| e.t <= ms);
        let ripple = events[..recent]
            .iter()
            .rev()
            .take_while(|e| ms - e.t < 360)
            .find(|e| {
                e.t <= ms
                    && ms - e.t < 360
                    && matches!(e.kind.as_str(), "click" | "dblclick")
                    && recipe.cursor.click_ripple
            })
            .map_or(-1.0, |e| (ms - e.t) as f64 / 360.0);
        let camera_rect = if let Some(layer) = pip {
            if previous_textures.camera != Some((layer.frame_index, layer.masked)) {
                self.queue.write_texture(
                    self.camera.as_image_copy(),
                    layer.rgba,
                    TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(super::pip::SIDE * 4),
                        rows_per_image: None,
                    },
                    self.camera.size(),
                );
                #[cfg(test)]
                {
                    self.transfers.camera_uploads += 1;
                }
            }
            layer.rect
        } else {
            [0.0; 4]
        };
        let layout = self.text.layout(recipe, events, ms, ow, oh);
        let params = [
            width,
            height,
            dw,
            dh,
            a[0],
            a[1],
            a[2],
            radius,
            b[0],
            b[1],
            b[2],
            recipe.frame.shadow,
            pose.fx,
            pose.fy,
            pose.scale,
            samples as f64,
            previous.fx,
            previous.fy,
            previous.scale,
            sharp as u8 as f64,
            c.nx,
            c.ny,
            size,
            pose.tilt,
            shape,
            c.down as u8 as f64,
            ripple,
            pip.is_some_and(|layer| layer.masked) as u8 as f64,
        ]
        .map(|v| v as f32);
        let params = [
            &params[..],
            &layout.boxes[0],
            &layout.boxes[1],
            &layout.opacity(),
            &camera_rect,
        ]
        .concat();
        self.pass(
            &mut encoder,
            &self.source,
            &self.target,
            bytemuck::cast_slice(&params),
            None,
        );
        self.text.render(
            &self.device,
            &self.queue,
            &mut encoder,
            &self.target,
            &layout,
        )?;
        self.resident = Resident {
            source: Arc::downgrade(raw),
            masks,
            camera: pip.map(|layer| (layer.frame_index, layer.masked)),
        };
        Ok(encoder)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CursorSample, RedactionEntry};

    #[test]
    fn source_reuse_requires_the_same_snapshot_and_ordered_masks() {
        let mut pixels = Arc::new(vec![0; 16]);
        let masks = [[0, 0, 1, 2, 1], [0, 0, 2, 2, 2]];
        let resident = Resident {
            source: Arc::downgrade(&pixels),
            masks: masks.to_vec(),
            camera: None,
        };
        assert!(resident.matches(&pixels.clone(), &masks));
        assert!(!resident.matches(&pixels, &[masks[1], masks[0]]));
        assert!(!resident.matches(&pixels, &[]));
        assert!(!resident.matches(&Arc::new(vec![0; 16]), &masks));
        Arc::make_mut(&mut pixels)[0] = 255;
        assert!(!resident.matches(&pixels, &masks));
        assert!(resident.source.upgrade().is_none());
    }

    #[test]
    fn incremental_uploads_match_full_gpu_frames_through_mask_changes_and_seeks() {
        use cvcap::{CvcapReader, CvcapWriter, CvcapWriterConfig, TileEncoding};
        let dims = (129, 65);
        let mut gpu = match Compositor::new(dims, dims) {
            Ok(gpu) => gpu,
            Err(e) if e.contains("Adapter unavailable") => return,
            Err(e) => panic!("{e}"),
        };
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("updates.cvcap");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                width: dims.0,
                height: dims.1,
                tile_size: 16,
                keyframe_interval_ms: 100,
                encoding: TileEncoding::Zpng,
                ..Default::default()
            },
        )
        .unwrap();
        let mut pixels = [10, 15, 20, 255].repeat(129 * 65);
        for y in 0..65 {
            pixels[(y * 129 + 64) * 4..(y * 129 + 72) * 4].fill(255);
        }
        writer.write_frame_rgba(0, &pixels).unwrap();
        for (ms, x, y) in [
            (10, 128, 64),
            (20, 1, 1),
            (30, 31, 1),
            (40, 42, 1),
            (50, 65, 32),
            (60, 2, 2),
            (100, 3, 3),
            (110, 70, 32),
            (120, 128, 64),
        ] {
            pixels[(y * 129 + x) * 4] = ms as u8 + 90;
            writer.write_frame_rgba(ms, &pixels).unwrap();
        }
        writer.finish(Some(150), false).unwrap();

        let mut recipe = EditRecipe::default();
        recipe.frame.padding = 0;
        recipe.frame.radius = 0;
        for (mode, start_ms, end_ms) in [("blur", 0, 59), ("solid", 100, 119)] {
            recipe.redactions.push(RedactionEntry {
                id: mode.into(),
                mode: mode.into(),
                start_ms,
                end_ms,
                x: 0.4,
                y: 0.3,
                w: 0.2,
                h: 0.4,
            });
        }
        let mut render = |partial| {
            gpu.partial_upload = partial;
            gpu.resident = Resident::default();
            gpu.transfers = Transfers::default();
            let mut reader = CvcapReader::open(&dir, 4).unwrap();
            let pose = Pose {
                fx: 0.5,
                fy: 0.5,
                scale: 1.0,
                press: 1.0,
                tilt: 0.0,
                cursor: reader.get_cursor_at(0),
            };
            let mut output = vec![];
            for ms in [0, 10, 20, 25, 40, 50, 60, 20, 40, 100, 110, 120] {
                let update = reader.get_frame_update_at(ms).unwrap();
                let rgba = gpu
                    .render(&update, &recipe, &pose, &pose, ms as u64, &[], None, |p| {
                        p.into_owned()
                    })
                    .unwrap();
                output.push(rgba);
            }
            output
        };
        let reference = render(false);
        let actual = render(true);
        for (i, (a, b)) in actual.iter().zip(&reference).enumerate() {
            assert!(a == b, "GPU frame {i} diverged from full upload");
        }
        assert_ne!(actual[0], actual[1]);
        assert_eq!(actual[2], actual[7]);
        assert_eq!(actual[4], actual[8]);
        assert_eq!(actual[9], actual[10]); // changing a solid-masked pixel stays hidden
        assert_ne!(actual[10], actual[11]);
        assert_eq!(gpu.transfers.region_uploads, 3);
        assert_eq!(gpu.transfers.source_uploads, 8);
        assert_eq!(
            gpu.transfers.source_bytes,
            (8 * 129 * 65 + 1 + 16 * 16 + 32 * 16) * 4
        );
    }

    #[test]
    fn gpu_readback_and_redactions() {
        let mut gpu = match Compositor::new((100, 100), (100, 100)) {
            Ok(gpu) => gpu,
            Err(e) if e.contains("Adapter unavailable") => {
                eprintln!("No physical GPU: {e}");
                return;
            }
            Err(e) => panic!("{e}"),
        };
        let mut recipe = EditRecipe::default();
        recipe.frame.padding = 0;
        recipe.frame.radius = 0;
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
        let raw: Vec<_> = (0..10000)
            .flat_map(|i| {
                if i % 100 < 50 {
                    [0u8, 0, 0, 255]
                } else {
                    [255u8; 4]
                }
            })
            .collect();
        let raw = FrameUpdate::from(Arc::new(raw));
        let render = |gpu: &mut Compositor, recipe: &EditRecipe| {
            gpu.render(&raw, recipe, &pose, &pose, 12, &[], None, |p| {
                p.into_owned()
            })
            .unwrap()
        };
        assert_eq!(render(&mut gpu, &recipe), **raw.rgba());
        assert_eq!(gpu.transfers.packed_frames, 1);
        let camera = [240u8, 30, 80, 255].repeat((super::super::pip::SIDE.pow(2)) as usize);
        let mut layer = super::super::pip::Layer {
            frame_index: 0,
            masked: false,
            rgba: &camera,
            rect: [25.0, 25.0, 30.0, 15.0],
        };
        let result = gpu
            .render(&raw, &recipe, &pose, &pose, 12, &[], Some(&layer), |p| {
                p.into_owned()
            })
            .unwrap();
        assert_eq!(result[2525 * 4], 240);
        assert_eq!(result[1010 * 4], 0);
        layer.rect[0] = 75.0;
        let moved = gpu
            .render(&raw, &recipe, &pose, &pose, 20, &[], Some(&layer), |p| {
                p.into_owned()
            })
            .unwrap();
        assert_eq!(moved[2525 * 4], 0);
        assert_eq!(moved[2575 * 4], 240);
        assert_eq!(gpu.transfers.source_uploads, 1);
        assert_eq!(gpu.transfers.camera_uploads, 1);
        layer.frame_index = 1;
        let next = [42u8, 30, 80, 255].repeat((super::super::pip::SIDE.pow(2)) as usize);
        layer.rgba = &next;
        let changed = gpu
            .render(&raw, &recipe, &pose, &pose, 40, &[], Some(&layer), |p| {
                p[2575 * 4]
            })
            .unwrap();
        assert_eq!(changed, 42);
        assert_eq!(gpu.transfers.camera_uploads, 2);
        // Switching removal on a paused frame must evict the original texture.
        let transparent = vec![0; camera.len()];
        layer.rgba = &transparent;
        layer.masked = true;
        let hidden = gpu
            .render(&raw, &recipe, &pose, &pose, 40, &[], Some(&layer), |p| p.into_owned())
            .unwrap();
        assert_eq!(hidden, **raw.rgba());
        assert_eq!(gpu.transfers.camera_uploads, 3);
        let feather = [100u8, 0, 0, 128].repeat(camera.len() / 4);
        layer.rgba = &feather;
        layer.frame_index += 1;
        let blended = gpu
            .render(&raw, &recipe, &pose, &pose, 50, &[], Some(&layer), |p| p.into_owned())
            .unwrap();
        let mut cpu = raw.rgba().as_ref().clone();
        layer.draw(&mut cpu, (100,100));
        assert_eq!(&cpu[2575*4..2576*4], &[227,127,127,255]);
        assert_eq!(&blended[2575*4..2576*4], &cpu[2575*4..2576*4]);
        recipe.redactions.push(RedactionEntry {
            id: "r".into(),
            start_ms: 0,
            end_ms: 100,
            x: 0.25,
            y: 0.25,
            w: 0.5,
            h: 0.5,
            mode: "blur".into(),
        });
        recipe.captions.cues = vec![serde_json::json!({"word":"Test","startMs":0,"endMs":200})];
        let captioned = render(&mut gpu, &recipe);
        assert!(captioned
            .chunks_exact(4)
            .any(|p| p[0] > p[2].saturating_add(40)));
        recipe.captions.cues.clear();
        let blur = render(&mut gpu, &recipe);
        assert_eq!(gpu.transfers.source_uploads, 2);
        assert_eq!(render(&mut gpu, &recipe), blur);
        let pixel = |x: usize, y: usize| (100 * y + x) * 4;
        assert!(blur[pixel(49, 50)] > 80 && blur[pixel(49, 50)] < 128);
        assert!(blur[pixel(50, 50)] > 128 && blur[pixel(50, 50)] < 180);
        assert_eq!(blur[pixel(50, 24)], 255);
        recipe.redactions[0].mode = "mosaic".into();
        let mosaic = render(&mut gpu, &recipe);
        assert_eq!(mosaic[pixel(49, 50)], mosaic[pixel(50, 50)]);
        recipe.redactions[0].mode = "solid".into();
        let solid = render(&mut gpu, &recipe);
        assert_eq!(&solid[pixel(50, 50)..pixel(51, 50)], &[15, 17, 22, 255]);
        assert_eq!(gpu.transfers.source_uploads, 4);
        let restored = gpu
            .render(&raw, &recipe, &pose, &pose, 101, &[], None, |p| {
                p.into_owned()
            })
            .unwrap();
        assert_eq!(restored, **raw.rgba());
        assert_eq!(gpu.transfers.source_uploads, 5);
        assert_eq!(render(&mut gpu, &recipe), solid);
        assert_eq!(gpu.transfers.source_uploads, 6);
    }
}
