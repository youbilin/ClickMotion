import React from 'react';

import type { CaptureResolution } from '../types';

export function ResolutionSelector({ value, onChange }: {
  value: CaptureResolution;
  onChange: (resolution: CaptureResolution) => void;
}) {
  return (
    <select
      aria-label="录制分辨率"
      className="pill-toggle"
      value={value}
      onChange={(event) => onChange(event.target.value === 'native' ? 'native' : 'standard')}
    >
      <option value="standard">标准 · 宽至 1920</option>
      <option value="native">原尺寸 · 最高 4K</option>
    </select>
  );
}
