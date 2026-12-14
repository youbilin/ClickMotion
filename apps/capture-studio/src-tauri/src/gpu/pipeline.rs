use super::{device, physics::Pose};
use crate::export::parse_hex_rgb;
use cvcap::{EditRecipe, EventRecord};
use wgpu::{util::DeviceExt, *};

const FORMAT: TextureFormat = TextureFormat::Rgba8Unorm;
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

pub struct Compositor {
    device: Device,
    queue: Queue,
    scene: RenderPipeline,
    mask: RenderPipeline,
    source: Texture,
    scratch: Texture,
    target: Texture,
    camera: Texture,
    sampler: Sampler,
    readback: Buffer,
    pitch: u32,
    text: super::text_glyphon::Text,
}

impl Compositor {
    pub fn new((w, h): (u32, u32), (ow, oh): (u32, u32)) -> Result<Self, String> {
        let (device, queue) = device::request(w.max(h).max(ow).max(oh))?;
        let pitch = (ow * 4).next_multiple_of(COPY_BYTES_PER_ROW_ALIGNMENT);
        let size = pitch as u64 * oh as u64;
        if size > device.limits().max_buffer_size || [w, h, ow, oh].contains(&0) {
            return Err("Unsupported frame dimensions".into());
        }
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
        let target = texture(ow, oh);
        let camera = texture(super::pip::SIDE, super::pip::SIDE);
        let readback = device.create_buffer(&BufferDescriptor {
            label: None,
            size,
            usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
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
        Ok(Self {
            device,
            queue,
            scene,
            mask,
            source,
            scratch,
            target,
            camera,
            sampler,
            readback,
            pitch,
            text: Default::default(),
        })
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

    pub fn render(
        &mut self,
        raw: &[u8],
        recipe: &EditRecipe,
        pose: &Pose,
        previous: &Pose,
        ms: u64,
        events: &[EventRecord],
        pip: Option<&super::pip::Layer>,
    ) -> Result<Vec<u8>, String> {
        let (w, h) = (self.source.width(), self.source.height());
        let (ow, oh) = (self.target.width(), self.target.height());
        if raw.len() != w as usize * h as usize * 4 {
            return Err("Invalid source frame".into());
        }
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
        let mut encoder = self.device.create_command_encoder(&Default::default());
        for red in recipe
            .redactions
            .iter()
            .filter(|r| r.start_ms <= ms && ms <= r.end_ms)
        {
            let x = (red.x * w as f64).floor() as u32;
            let y = (red.y * h as f64).floor() as u32;
            let right = (((red.x + red.w) * w as f64).ceil() as u32).min(w);
            let bottom = (((red.y + red.h) * h as f64).ceil() as u32).min(h);
            if x >= right || y >= bottom {
                continue;
            }
            let mode = match red.mode.as_str() {
                "solid" => 2,
                "mosaic" => 1,
                _ => 0,
            };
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
            0.0,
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
        encoder.copy_texture_to_buffer(
            self.target.as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &self.readback,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(self.pitch),
                    rows_per_image: None,
                },
            },
            self.target.size(),
        );
        self.queue.submit([encoder.finish()]);
        let slice = self.readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(MapMode::Read, move |result| {
            let _ = tx.send(result);
        });
        self.device
            .poll(PollType::Wait)
            .map_err(|e| e.to_string())?;
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let mut rgba = Vec::with_capacity(ow as usize * oh as usize * 4);
        for row in slice.get_mapped_range().chunks_exact(self.pitch as usize) {
            rgba.extend_from_slice(&row[..ow as usize * 4]);
        }
        self.readback.unmap();
        Ok(rgba)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CursorSample, RedactionEntry};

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
        let render = |gpu: &mut Compositor, recipe: &EditRecipe| {
            gpu.render(&raw, recipe, &pose, &pose, 12, &[], None)
                .unwrap()
        };
        assert_eq!(render(&mut gpu, &recipe), raw);
        let camera = [240u8, 30, 80, 255].repeat((super::super::pip::SIDE.pow(2)) as usize);
        let layer = super::super::pip::Layer {
            rgba: &camera,
            rect: [25.0, 25.0, 30.0, 15.0],
        };
        let result = gpu
            .render(&raw, &recipe, &pose, &pose, 12, &[], Some(&layer))
            .unwrap();
        assert_eq!(result[2525 * 4], 240);
        assert_eq!(result[1010 * 4], 0);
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
    }
}
