#[derive(Clone, Copy, Debug)]
pub enum Scene {
    Desktop,
    Typing,
    Scroll,
    Motion,
}

pub fn pixel(scene: Scene, x: u32, y: u32, i: u32) -> [u8; 4] {
    let text = |x: u32, y: u32| {
        let cell = (x / 9 + 53 * (y / 20)).wrapping_mul(0x9e3779b9);
        x % 9 < 7 && (4..16).contains(&(y % 20)) && cell.rotate_left(y % 20) >> (x % 9) & 1 != 0
    };
    match scene {
        Scene::Desktop if y < 64 => [34, 41, 55, 255],
        Scene::Desktop if x < 260 => [18, 21, 27, 255],
        Scene::Desktop if x % 420 < 320 && text(x, y) => [223, 231, 241, 255],
        Scene::Desktop => [26, 30, 42, 255],
        Scene::Typing if x / 9 + y / 20 * 15 < i % 90 && text(x, y) => [203, 224, 244, 255],
        Scene::Typing if x % 9 == 0 && x / 9 + y / 20 * 15 == i % 90 => [71, 170, 255, 255],
        Scene::Typing => [20, 24, 32, 255],
        Scene::Scroll => {
            let row = y + i * 7;
            if row % 40 == 0 {
                [196, 200, 209, 255]
            } else if text(x, row) {
                [24, 27, 30, 255]
            } else {
                [245, 246, 249, 255]
            }
        }
        Scene::Motion => {
            // Moving gradient with deterministic per-channel grain.
            let n = (x + 1920 * y + 2073600 * i).wrapping_mul(0x9e3779b9);
            let n = (n ^ (n >> 16)).wrapping_mul(0x85ebca6b);
            [
                (x + i * 11 + (n & 31)) as u8,
                (y + i * 19 + (n >> 8 & 31)) as u8,
                (x / 2 + y / 3 + (n >> 16 & 31)) as u8,
                255,
            ]
        }
    }
}
