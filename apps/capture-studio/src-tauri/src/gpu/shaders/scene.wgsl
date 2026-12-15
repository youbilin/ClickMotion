struct Scene {
    canvas: vec2f, extent: vec2f,
    top: vec3f, radius: f32,
    bottom: vec3f, shadow: f32,
    focus: vec2f, zoom: f32, samples: f32,
    old_focus: vec2f, old_zoom: f32, sharp: f32,
    cursor: vec2f, size: f32, tilt: f32,
    shape: f32, down: f32, ripple: f32, portrait: f32,
    panels: array<vec4f,2>, opacity: vec4f,
    pip: vec4f,
}
@group(0) @binding(1) var<uniform> s: Scene;
@group(0) @binding(2) var linear_sampler: sampler;

@group(0) @binding(3) var facecam: texture_2d<f32>;

fn card(p: vec2f) -> f32 {
    let q = abs(p) - s.extent * 0.5 + s.radius;
    return length(max(q, vec2f(0))) + min(0.0, max(q.x, q.y)) - s.radius;
}

fn camera(local: vec2f) -> vec3f {
    let uv = local / s.zoom + s.focus;
    if s.samples > 1 {
        let prev = local / s.old_zoom + s.old_focus;
        var color = vec3f(0);
        for (var i = 0; i < i32(s.samples); i++) {
            color += textureSampleLevel(screen, linear_sampler, mix(uv, prev, f32(i) / (s.samples * 2)), 0.0).rgb;
        }
        return color / s.samples;
    }
    if s.sharp > 0 {
        let dims = vec2f(textureDimensions(screen));
        let pixel = uv * dims - 0.5;
        let sharpened = (floor(pixel) + smoothstep(vec2f(0.2), vec2f(0.8), fract(pixel)) + 0.5) / dims;
        return textureSampleLevel(screen, linear_sampler, sharpened, 0.0).rgb;
    }
    return textureSampleLevel(screen, linear_sampler, uv, 0.0).rgb;
}

fn segment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    let q = b - a;
    return length(p - a - q * clamp(dot(p-a,q) / dot(q,q), 0.0, 1.0));
}

fn pointer(p: vec2f) -> f32 {
    if s.shape == 1 {
        return min(segment(p, vec2f(0,-9), vec2f(0,9)),
            segment(abs(p), vec2f(0,9), vec2f(4,9))) - 1.1;
    }
    if s.shape == 2 {
        return min(segment(p,vec2f(0,0),vec2f(0,12)) - 2.3,
            segment(p,vec2f(2,12),vec2f(4,15)) - 6.5);
    }
    let pts = array(vec2f(0,0),vec2f(0,19),vec2f(4.6,14.8),vec2f(8.5,22),
        vec2f(11.4,20.6),vec2f(7.4,13.4),vec2f(13.6,13.4));
    var sign = 1.0;
    var dist = 100.0;
    for (var i = 0; i < 7; i++) {
        let a = pts[i];
        let b = pts[(i+1)%7];
        dist = min(dist, segment(p,a,b));
        if ((a.y > p.y) != (b.y > p.y)) && (p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) {
            sign *= -1;
        }
    }
    return dist * sign;
}

fn backdrop(rgb: vec3f, pos: vec2f) -> vec4f {
    var result = rgb;
    if s.pip.z > 0 {
        let rel = pos - s.pip.xy;
        let q = abs(rel) - s.pip.z * 0.5 + s.pip.w;
        let d = length(max(q, vec2f(0))) + min(0.0, max(q.x,q.y)) - s.pip.w;
        if d < 1.5 {
            let face = textureSampleLevel(facecam, linear_sampler, rel / s.pip.z + 0.5, 0.0);
            let coverage = clamp(0.5 - d, 0.0, 1.0);
            if s.portrait > 0 {
                result = face.rgb * coverage + result * (1.0 - face.a * coverage);
            } else {
                result = mix(result, vec3f(1), clamp(1.5 - d, 0.0, 1.0) * 0.72);
                result = mix(result, face.rgb, coverage);
            }
        }
    }
    for (var i = 0; i < 2; i++) {
        let area = s.panels[i];
        let r = area.w * 0.45;
        let q = abs(pos - area.xy) - area.zw + r;
        let edge = length(max(q, vec2f(0))) + min(0.0, max(q.x, q.y)) - r;
        result = mix(result, vec3f(0.055,0.071,0.098), s.opacity[i]*clamp(0.5-edge,0.0,1.0));
    }
    return vec4f(result,1);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = position.xy - s.canvas * 0.5;
    let d = card(p);
    let unit = s.canvas.x / 1280;
    let shadow_d = max(0.0, card(p - vec2f(0, 14 * s.shadow * unit))) / (22 * unit);
    let bg = mix(s.top, s.bottom, position.y / s.canvas.y) * (1 - 0.7 * s.shadow * exp(-shadow_d*shadow_d));
    if d >= 0.5 { return backdrop(bg, position.xy); }
    var color = camera(p / s.extent);
    if s.size > 0 {
        let rel = (p - (s.cursor - s.focus) * s.zoom * s.extent) / s.size;
        if s.ripple >= 0 {
            let ring = abs(length(rel) - (10 + 26 * s.ripple));
            color = mix(color, vec3f(0.23,0.51,0.96), (1 - smoothstep(0.6,1.8,ring)) * (1 - s.ripple) * 0.8);
        }
        if all(abs(rel) < vec2f(28)) {
            let c = cos(s.tilt);
            let a = sin(s.tilt);
            let sd = pointer(vec2f(c*rel.x + a*rel.y, c*rel.y - a*rel.x)) * s.size;
            let fill = mix(vec3f(1), vec3f(0.576,0.773,0.992), s.down);
            color = mix(color, vec3f(0.059,0.09,0.165), 1 - smoothstep(-0.5,0.5,sd - 0.9*s.size));
            color = mix(color, fill, 1 - smoothstep(-0.5,0.5,sd + 0.6*s.size));
        }
    }
    return backdrop(mix(bg, color, clamp(0.5 - d, 0.0, 1.0)), position.xy);
}
