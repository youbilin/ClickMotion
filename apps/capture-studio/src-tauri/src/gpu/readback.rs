//! A staging buffer is either available to the compositor or owned by one
//! submitted frame. It can only be recycled after the consumer releases it.
use std::{borrow::Cow, sync::mpsc};
use wgpu::*;

pub(crate) struct Readback {
    buffer: Buffer,
    pitch: u32,
    row_bytes: u32,
}

pub(crate) struct Pending {
    slot: Readback,
    device: Device,
    submission: SubmissionIndex,
    mapped: mpsc::Receiver<Result<(), BufferAsyncError>>,
}

impl Readback {
    pub(super) fn new(device: &Device, width: u32, height: u32) -> Result<Self, String> {
        let row_bytes = width * 4;
        let pitch = row_bytes.next_multiple_of(COPY_BYTES_PER_ROW_ALIGNMENT);
        let size = u64::from(pitch) * u64::from(height);
        if size > device.limits().max_buffer_size {
            return Err("Unsupported frame dimensions".into());
        }
        device.push_error_scope(ErrorFilter::OutOfMemory);
        let buffer = device.create_buffer(&BufferDescriptor {
            label: Some("ClickCapture RGBA readback"),
            size,
            usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        if let Some(e) = pollster::block_on(device.pop_error_scope()) {
            return Err(e.to_string());
        }
        Ok(Self {
            buffer,
            pitch,
            row_bytes,
        })
    }

    #[cfg(test)]
    pub(super) fn padded(&self) -> bool {
        self.pitch != self.row_bytes
    }

    pub(super) fn submit(
        self,
        device: &Device,
        queue: &Queue,
        mut encoder: CommandEncoder,
        target: &Texture,
    ) -> Pending {
        encoder.copy_texture_to_buffer(
            target.as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &self.buffer,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(self.pitch),
                    rows_per_image: None,
                },
            },
            target.size(),
        );
        let submission = queue.submit([encoder.finish()]);
        let (tx, mapped) = mpsc::channel();
        self.buffer
            .slice(..)
            .map_async(MapMode::Read, move |result| {
                let _ = tx.send(result);
            });
        Pending {
            slot: self,
            device: device.clone(),
            submission,
            mapped,
        }
    }
}

impl Pending {
    pub(crate) fn consume<T>(
        self,
        consume: impl FnOnce(Cow<'_, [u8]>) -> T,
    ) -> Result<(Readback, T), String> {
        // A later queue submission can also drive the mapping callback.
        // If it hasn't run yet, only wait for this copy.
        let result = match self.mapped.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => {
                self.device
                    .poll(PollType::WaitForSubmissionIndex(self.submission))
                    .map_err(|e| e.to_string())?;
                self.mapped.recv().map_err(|e| e.to_string())?
            }
            Err(e) => return Err(e.to_string()),
        };
        result.map_err(|e| e.to_string())?;
        let slot = self.slot;
        let mapped = slot.buffer.slice(..).get_mapped_range();
        let result = if slot.pitch == slot.row_bytes {
            consume(Cow::Borrowed(&mapped))
        } else {
            let rows = mapped.chunks_exact(slot.pitch as usize);
            let mut rgba = Vec::with_capacity(rows.len() * slot.row_bytes as usize);
            for row in rows {
                rgba.extend_from_slice(&row[..slot.row_bytes as usize]);
            }
            consume(Cow::Owned(rgba))
        };
        drop(mapped);
        slot.buffer.unmap();
        Ok((slot, result))
    }
}
