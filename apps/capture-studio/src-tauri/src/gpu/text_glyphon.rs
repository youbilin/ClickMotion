use cvcap::{EditRecipe, EventRecord};
use glyphon::{
    Attrs, Buffer, Cache, Color, Family, FontSystem, Metrics, Resolution, Shaping, SwashCache,
    TextArea, TextAtlas, TextBounds, TextRenderer, Viewport, Weight, Wrap,
};

struct Line {
    words: Vec<(String, Color)>,
    center_y: f32,
    size: f32,
    align: i32,
    serif: bool,
    glass: bool,
    alpha: u8,
}

fn overlay_lines(recipe: &EditRecipe, events: &[EventRecord], ms: u64) -> Vec<Line> {
    let mut lines = vec![];
    let style = recipe.captions.style.as_str();
    let mut words = vec![];
    for cue in &recipe.captions.cues {
        let (Some(word), Some(start), Some(end)) = (
            cue["word"].as_str(),
            cue["startMs"].as_u64(),
            cue["endMs"].as_u64(),
        ) else {
            continue;
        };
        if word.trim().is_empty()
            || ms.saturating_add(1200) < start
            || ms > end.saturating_add(1200)
            || recipe
                .cuts
                .iter()
                .any(|cut| cut.start_ms <= start && end <= cut.end_ms)
        {
            continue;
        }
        let color = if start <= ms && ms < end {
            Color::rgb(253, 224, 71)
        } else if cue["emphasis"] == true {
            Color::rgb(125, 211, 252)
        } else {
            Color::rgb(250, 248, 245)
        };
        words.push((
            format!("{}{}", if words.is_empty() { "" } else { " " }, word.trim()),
            color,
        ));
    }
    if !words.is_empty() {
        lines.push(Line {
            words,
            center_y: 0.89,
            size: 0.042,
            align: 0,
            serif: style == "editorial-serif",
            glass: style == "apple-glass",
            alpha: 255,
        });
    }
    if let Some(opt) = recipe
        .keystroke_hud
        .as_ref()
        .filter(|o| o.enabled == Some(true))
    {
        let hold = opt.duration_ms.unwrap_or(1400).clamp(100, 10000);
        // Unknown focus (including legacy events) is never eligible for display.
        let index = events.partition_point(|e| e.t <= ms);
        if let Some(e) = events[..index]
            .iter()
            .rev()
            .take_while(|e| ms - e.t < hold)
            .find(|e| e.kind == "key")
        {
            if let Some(keys) = e
                .keys
                .as_ref()
                .filter(|k| !k.is_empty() && e.target.as_ref().is_some_and(|t| !t.is_password))
            {
                let alpha = (((hold - (ms - e.t)) as f32 / 200.0).min(1.0) * 255.0) as u8;
                let align = match opt.position.as_deref() {
                    Some("bottom-left") => -1,
                    Some("bottom-right") => 1,
                    _ => 0,
                };
                lines.push(Line {
                    words: vec![(keys.join(" + "), Color::rgba(255, 255, 255, alpha))],
                    center_y: if lines.is_empty() { 0.89 } else { 0.775 },
                    size: 0.032,
                    align,
                    serif: false,
                    glass: true,
                    alpha,
                });
            }
        }
    }
    lines
}

impl Default for Text {
    fn default() -> Self {
        Self {
            fonts: None,
            swash: SwashCache::new(),
            gpu: None,
        }
    }
}

pub struct Text {
    fonts: Option<FontSystem>,
    swash: SwashCache,
    gpu: Option<Atlas>,
}

struct Atlas {
    atlas: TextAtlas,
    renderer: TextRenderer,
    viewport: Viewport,
}
struct Label {
    buffer: Buffer,
    left: f32,
    top: f32,
}

impl Text {
    // Rectangles are consumed by the scene shader before the text pass.
    pub fn layout(
        &mut self,
        recipe: &EditRecipe,
        events: &[EventRecord],
        ms: u64,
        w: u32,
        h: u32,
    ) -> Layout {
        let mut labels = vec![];
        let mut boxes = [[0.0; 4]; 2];
        let w = w as f32;
        let h = h as f32;
        for (index, line) in overlay_lines(recipe, events, ms).into_iter().enumerate() {
            let fonts = self.fonts.get_or_insert_with(FontSystem::new);
            let mut size = line.size * h;
            let attrs = Attrs::new().weight(Weight::SEMIBOLD).family(if line.serif {
                Family::Serif
            } else {
                Family::SansSerif
            });
            let mut buffer = Buffer::new(fonts, Metrics::new(size, size * 1.3));
            buffer.set_wrap(fonts, Wrap::None);
            buffer.set_rich_text(
                fonts,
                line.words
                    .iter()
                    .map(|(word, c)| (word.as_str(), attrs.clone().color(*c))),
                &attrs,
                Shaping::Advanced,
                None,
            );
            let mut width = buffer.layout_runs().next().map_or(0.0, |r| r.line_w);
            if width > w * 0.86 {
                size *= w * 0.86 / width;
                buffer.set_metrics(fonts, Metrics::new(size, size * 1.3));
                width = buffer.layout_runs().next().map_or(0.0, |r| r.line_w);
            }
            let center = match line.align {
                -1 => 0.06 * w + width / 2.0,
                1 => 0.94 * w - width / 2.0,
                _ => w / 2.0,
            };
            let y = line.center_y * h;
            let padding = if line.glass { 0.5 } else { 0.25 };
            boxes[index] = [
                center,
                y,
                width * 0.5 + size * padding,
                size * if line.glass { 0.89 } else { 0.73 },
            ];
            // Store the opacity alongside each box in the label.
            labels.push((
                Label {
                    buffer,
                    left: center - width / 2.0,
                    top: y - size * 0.65,
                },
                line.alpha as f32 / 255.0 * if line.glass { 0.78 } else { 0.60 },
            ));
        }
        Layout { labels, boxes }
    }

    pub fn render(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        target: &wgpu::Texture,
        layout: &Layout,
    ) -> Result<(), String> {
        let Some(fonts) = self.fonts.as_mut().filter(|_| !layout.labels.is_empty()) else {
            return Ok(());
        };
        let gpu = self.gpu.get_or_insert_with(|| {
            let cache = Cache::new(device);
            let viewport = Viewport::new(device, &cache);
            let mut atlas = TextAtlas::new(device, queue, &cache, target.format());
            let renderer =
                TextRenderer::new(&mut atlas, device, wgpu::MultisampleState::default(), None);
            Atlas {
                atlas,
                renderer,
                viewport,
            }
        });
        gpu.viewport.update(
            queue,
            Resolution {
                width: target.width(),
                height: target.height(),
            },
        );
        gpu.renderer
            .prepare(
                device,
                queue,
                fonts,
                &mut gpu.atlas,
                &gpu.viewport,
                layout.labels.iter().map(|(label, _)| TextArea {
                    buffer: &label.buffer,
                    left: label.left,
                    top: label.top,
                    scale: 1.0,
                    bounds: TextBounds::default(),
                    default_color: Color::rgb(255, 255, 255),
                    custom_glyphs: &[],
                }),
                &mut self.swash,
            )
            .map_err(|e| e.to_string())?;
        let view = target.create_view(&Default::default());
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        gpu.renderer
            .render(&gpu.atlas, &gpu.viewport, &mut pass)
            .map_err(|e| e.to_string())?;
        drop(pass);
        gpu.atlas.trim();
        Ok(())
    }

    pub fn cpu(&mut self, frame: &mut [u8], w: u32, h: u32, layout: &Layout) {
        let Some(fonts) = self.fonts.as_mut() else {
            return;
        };
        let mut blend = |x: i32, y: i32, rgba: [u8; 4]| {
            if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
                return;
            }
            let i = (y as usize * w as usize + x as usize) * 4;
            let a = rgba[3] as u32;
            for j in 0..3 {
                frame[i + j] = ((frame[i + j] as u32 * (255 - a) + rgba[j] as u32 * a) / 255) as u8;
            }
        };
        for ((label, opacity), [cx, cy, dx, dy]) in layout.labels.iter().zip(layout.boxes) {
            for y in (cy - dy) as i32..(cy + dy) as i32 {
                for x in (cx - dx) as i32..(cx + dx) as i32 {
                    let radius = dy * 0.45;
                    let edge = ((x as f32 - cx).abs() - dx + radius)
                        .max(0.0)
                        .hypot(((y as f32 - cy).abs() - dy + radius).max(0.0));
                    if edge <= radius {
                        blend(x, y, [14, 18, 25, (opacity * 255.0) as u8]);
                    }
                }
            }
            label.buffer.draw(
                fonts,
                &mut self.swash,
                Color::rgb(255, 255, 255),
                |x, y, _, _, color| {
                    blend(
                        x + label.left.round() as i32,
                        y + label.top.round() as i32,
                        color.as_rgba(),
                    );
                },
            );
        }
    }
}

pub struct Layout {
    labels: Vec<(Label, f32)>,
    pub boxes: [[f32; 4]; 2],
}
impl Layout {
    pub fn opacity(&self) -> [f32; 4] {
        let mut alpha = [0.0; 4];
        for (i, (_, a)) in self.labels.iter().enumerate() {
            alpha[i] = *a;
        }
        alpha
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hide_private_unknown_and_expired_keys() {
        let mut recipe = EditRecipe::default();
        recipe.keystroke_hud = Some(cvcap::KeystrokeHud {
            enabled: Some(true),
            ..Default::default()
        });
        let mut e: EventRecord = serde_json::from_value(serde_json::json!({
            "kind":"key","keys":["Ctrl","S"],"t":100,"nx":0.3,"ny":0.4,
            "target":{"name":"","controlType":"Edit","source":"uia","is_password":true}
        }))
        .unwrap();
        let lines = |ev: &EventRecord, t| overlay_lines(&recipe, std::slice::from_ref(ev), t);
        assert!(lines(&e, 300).is_empty());
        e.target.as_mut().unwrap().is_password = false;
        assert_eq!(lines(&e, 300)[0].words[0].0, "Ctrl + S");
        assert!(lines(&e, 1500).is_empty());
        e.target = None;
        assert!(lines(&e, 300).is_empty());
    }

    #[test]
    fn cpu_rasterizes_active_word_and_removes_cut_cues() {
        let mut recipe = EditRecipe::default();
        recipe.captions.cues = vec![serde_json::json!({"word":"Hello","startMs":10,"endMs":100})];
        let mut text = Text::default();
        let layout = text.layout(&recipe, &[], 50, 640, 360);
        let mut frame = vec![0; 640 * 360 * 4];
        text.cpu(&mut frame, 640, 360, &layout);
        assert!(frame
            .chunks_exact(4)
            .any(|c| c[0] > 180 && c[1] > 150 && c[2] < 100));
        recipe.cuts.push(cvcap::CutEntry {
            id: "c".into(),
            start_ms: 0,
            end_ms: 110,
            reason: "transcript".into(),
        });
        assert!(overlay_lines(&recipe, &[], 120).is_empty());
    }
}
