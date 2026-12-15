struct Params {
  rect: vec4f,   // destination origin and size in output pixels
  crop: vec4f,   // normalized source origin and size
  style: vec4f,  // corner radius, shadow strength, ripple scale and progress
  cursor: vec4f, // click center in output pixels, straight-alpha readback flag
}
@group(0) @binding(0) var screen: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var<uniform> p: Params;

@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let vertices = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(vertices[i], 0, 1);
}

fn roundedDistance(point: vec2f, halfSize: vec2f, radius: f32) -> f32 {
  let q = abs(point) - halfSize + radius;
  return length(max(q, vec2f(0))) + min(max(q.x, q.y), 0.0) - radius;
}

@fragment fn fragment(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let local = pos.xy - p.rect.xy;
  let uv = p.crop.xy + local / p.rect.zw * p.crop.zw;
  let rgba = textureSample(screen, linearSampler, uv);
  let halfSize = p.rect.zw * 0.5;
  let radius = clamp(p.style.x, 0.0, min(halfSize.x, halfSize.y));
  let center = local - halfSize;
  let edge = roundedDistance(center, halfSize, radius);
  let mask = 1.0 - smoothstep(-0.5, 0.5, edge);
  let strength = p.style.y;
  let d = roundedDistance(center - vec2f(0, 14.0 * strength), halfSize, radius);
  let shadow = 0.7 * strength * (1.0 - smoothstep(-36.0 * strength, max(0.01, 36.0 * strength), d));

  // The screen has a black backing. Leave the area outside it transparent
  // for the workbench gradient, with premultiplied shadow and antialiasing.
  var color = rgba.rgb * rgba.a;
  let progress = p.style.w;
  if (progress >= 0.0 && progress < 1.0) {
    let ring = abs(distance(pos.xy, p.cursor.xy) - (10.0 + 26.0 * progress) * p.style.z);
    let line = 1.0 - smoothstep(-0.5, 0.5, ring - 1.25 * p.style.z);
    color = mix(color, vec3f(59, 130, 246) / 255.0, line * (1.0 - progress) * 0.8);
  }
  let alpha = mask + (1.0 - mask) * shadow;
  let premultiplied = color * mask;
  if (p.cursor.z > 0.0 && alpha > 0.0) {
    return vec4f(premultiplied / alpha, alpha);
  }
  return vec4f(premultiplied, alpha);
}
