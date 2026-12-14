@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let xy = array(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
    return vec4f(xy[index], 0, 1);
}
@group(0) @binding(0) var screen: texture_2d<f32>;
