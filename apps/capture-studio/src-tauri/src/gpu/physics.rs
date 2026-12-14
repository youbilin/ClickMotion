//! Integrate on the 240 Hz source clock, independent of display or encoding FPS.
//! Keep this in sync with ui/src/renderer/motion.js.
use cvcap::{CursorSample, EditRecipe, ZoomEntry};

const HZ: u64 = 240;

#[derive(Clone, Copy)]
struct Spring {
    x: f64,
    v: f64,
}
impl Spring {
    fn new(x: f64) -> Self {
        Self { x, v: 0.0 }
    }
    fn step(&mut self, target: f64, omega: f64, zeta: f64) {
        self.v += (omega * omega * (target - self.x) - 2.0 * zeta * omega * self.v) / HZ as f64;
        self.x += self.v / HZ as f64;
    }
}

#[derive(Clone)]
struct State {
    x: Spring,
    y: Spring,
    scale: Spring,
    cx: Spring,
    cy: Spring,
    press: Spring,
    anchor: CursorSample,
    last_move: u64,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct Pose {
    pub fx: f64,
    pub fy: f64,
    pub scale: f64,
    pub cursor: CursorSample,
    pub press: f64,
    pub tilt: f64,
}

fn center(x: f64, scale: f64) -> f64 {
    let half = 0.5 / scale;
    x.clamp(half, 1.0 - half)
}

pub struct Motion<'a> {
    recipe: &'a EditRecipe,
    zooms: Vec<&'a ZoomEntry>,
    tick: u64,
    state: State,
    checkpoints: Vec<State>,
}

impl<'a> Motion<'a> {
    pub fn new(recipe: &'a EditRecipe, initial: CursorSample) -> Self {
        let state = State {
            x: Spring::new(0.5),
            y: Spring::new(0.5),
            scale: Spring::new(1.0),
            cx: Spring::new(initial.nx),
            cy: Spring::new(initial.ny),
            press: Spring::new(1.0),
            anchor: initial,
            last_move: 0,
        };
        let mut zooms: Vec<_> = recipe.zooms.iter().collect();
        zooms.sort_by_key(|z| z.start_ms);
        Self {
            recipe,
            zooms,
            tick: 0,
            checkpoints: vec![state.clone()],
            state,
        }
    }

    fn target(&self, t: u64) -> (f64, f64, f64) {
        let index = self.zooms.partition_point(|z| z.start_ms <= t);
        let Some(z) = self.zooms[..index].last().filter(|z| t < z.end_ms) else {
            return (0.5, 0.5, 1.0);
        };
        let scale = z.scale.clamp(1.0, 3.0);
        let count = z.focus_points.partition_point(|p| p.t <= t);
        let (x, y) = z.focus_points[..count]
            .last()
            .filter(|_| z.source == "auto")
            .map_or((z.fx, z.fy), |p| (p.fx, p.fy));
        (center(x, scale), center(y, scale), scale)
    }

    pub fn sample(&mut self, ms: u64, cursor_at: impl Fn(u64) -> CursorSample) -> Pose {
        let opt = &self.recipe.cursor;
        let camera = self.recipe.camera_physics.as_ref();
        let omega = camera
            .and_then(|c| c.stiffness_omega)
            .unwrap_or(12.0)
            .clamp(4.0, 40.0);
        let zeta = camera
            .and_then(|c| c.damping_zeta)
            .unwrap_or(0.9)
            .clamp(0.5, 1.5);
        let cursor_omega = opt.spring_omega.unwrap_or(20.0).clamp(4.0, 60.0);
        let cursor_zeta = opt.spring_zeta.unwrap_or(0.92).clamp(0.5, 1.5);
        let end = ms * HZ / 1000;
        let second = (end / HZ).min(self.checkpoints.len() as u64 - 1);
        if self.tick > end || self.tick < second * HZ {
            self.state = self.checkpoints[second as usize].clone();
            self.tick = second * HZ;
        }
        while self.tick < end {
            self.tick += 1;
            let t = (self.tick * 1000 + HZ / 2) / HZ;
            let (x, y, scale) = self.target(t);
            let s = &mut self.state;
            s.x.step(x, omega, zeta);
            s.y.step(y, omega, zeta);
            s.scale.step(scale, 10.5, 0.92);
            let c = cursor_at(t);
            if c.down
                || c.visible != s.anchor.visible
                || (c.nx - s.anchor.nx).abs() + (c.ny - s.anchor.ny).abs() > 0.002
            {
                s.last_move = t;
                s.anchor = c.clone();
            }
            s.cx.step(c.nx, cursor_omega, cursor_zeta);
            s.cy.step(c.ny, cursor_omega, cursor_zeta);
            s.press.step(if c.down { 0.8 } else { 1.0 }, 28.0, 0.65);
            if self.tick == self.checkpoints.len() as u64 * HZ {
                self.checkpoints.push(s.clone());
            }
        }
        let s = &self.state;
        let scale = s.scale.x.clamp(1.0, 3.0);
        let mut cursor = cursor_at(ms);
        let blend = opt.smoothing.clamp(0.0, 1.0);
        cursor.nx = (cursor.nx + (s.cx.x - cursor.nx) * blend).clamp(0.0, 1.0);
        cursor.ny = (cursor.ny + (s.cy.x - cursor.ny) * blend).clamp(0.0, 1.0);
        cursor.visible &=
            cursor.down || opt.hide_when_idle_ms == 0 || ms - s.last_move < opt.hide_when_idle_ms;
        Pose {
            fx: center(s.x.x, scale),
            fy: center(s.y.x, scale),
            scale,
            cursor,
            press: s.press.x,
            tilt: if opt.velocity_tilt == Some(false) {
                0.0
            } else {
                (s.cx.v * 0.065).clamp(-0.2, 0.2)
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cursor(t: u64) -> CursorSample {
        CursorSample {
            t,
            nx: if t < 3000 { 0.2 } else { 0.8 },
            ny: 0.4,
            down: (3000..3200).contains(&t),
            visible: true,
            shape: "arrow".into(),
        }
    }

    #[test]
    fn seek_and_frame_rate_match_canvas() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../packages/cvcap/fixtures/focus.json"
        ))
        .unwrap();
        let recipe = EditRecipe {
            zooms: serde_json::from_value(fixture["zooms"].clone()).unwrap(),
            ..Default::default()
        };
        for fps in [30, 60, 120] {
            let mut sampler = Motion::new(&recipe, cursor(0));
            for frame in 0..fps * 6 {
                let pose = sampler.sample(frame * 1000 / fps, cursor);
                let half = 0.5 / pose.scale;
                assert!((half..=1.0 - half).contains(&pose.fx));
                assert!((half..=1.0 - half).contains(&pose.fy));
            }
            let pose = sampler.sample(3100, cursor);
            assert!((pose.fx - 0.5770931024460699).abs() < 1e-10);
            assert!((pose.fy - 0.4229068975539298).abs() < 1e-10);
            assert!((pose.cursor.nx - 0.6355654160688045).abs() < 1e-10);
            assert!((pose.press - 0.8010057939467536).abs() < 1e-10);
            assert!(!sampler.sample(2500, cursor).cursor.visible);
            assert!(sampler.sample(3100, cursor).cursor.visible);
        }
    }
}
