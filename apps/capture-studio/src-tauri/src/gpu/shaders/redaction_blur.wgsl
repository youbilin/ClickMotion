struct Mask {
    lo: vec2i,
    hi: vec2i,
    direction: vec2i,
    mode: i32,
    pad: i32,
}
@group(0) @binding(1) var<uniform> mask: Mask;

// A scissored pass reads only the masked region. Successive masks operate
// on the preceding result so overlaps can never restore original pixels.
@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = vec2i(position.xy);
    if mask.mode == 2 { return vec4f(15, 17, 22, 255) / 255.0; }
    var color = vec3f(0);
    var weight = 0.0;
    if mask.mode == 1 {
        if mask.direction.y == 1 { return textureLoad(screen, p, 0); }
        let origin = mask.lo + (p - mask.lo) / 14 * 14;
        let limit = min(origin + 14, mask.hi);
        for (var y = origin.y; y < limit.y; y++) {
            for (var x = origin.x; x < limit.x; x++) {
                color += textureLoad(screen, vec2i(x, y), 0).rgb;
                weight += 1;
            }
        }
    } else {
        for (var i = -18; i <= 18; i++) {
            let w = exp(-f32(i*i) / 72.0);
            let pixel = clamp(p + i * mask.direction, mask.lo, mask.hi - 1);
            color += textureLoad(screen, pixel, 0).rgb * w;
            weight += w;
        }
    }
    return vec4f(color / weight, 1);
}
