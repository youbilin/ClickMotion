use wgpu::*;

pub fn request(max_dimension: u32, backends: Backends) -> Result<(Device, Queue), String> {
    let instance = Instance::new(&InstanceDescriptor {
        backends,
        ..Default::default()
    });
    let adapter = pollster::block_on(instance.request_adapter(&RequestAdapterOptions {
        power_preference: PowerPreference::HighPerformance,
        ..Default::default()
    }))
    .map_err(|e| format!("Adapter unavailable: {e}"))?;
    let info = adapter.get_info();
    if info.device_type == DeviceType::Cpu
        || max_dimension > adapter.limits().max_texture_dimension_2d
    {
        return Err("Adapter unavailable for requested texture size".into());
    }
    eprintln!(
        "ClickCapture compositor: {} ({:?})",
        info.name, info.backend
    );
    pollster::block_on(adapter.request_device(&DeviceDescriptor {
        required_limits: Limits::default().using_resolution(adapter.limits()),
        ..Default::default()
    }))
    .map_err(|e| e.to_string())
}
