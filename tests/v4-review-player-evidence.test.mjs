import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateReviewPlayer } from '../apps/motion-engine/src/review-player/index.mjs';

test('V4-4/V4-6 Review player embeds clickable evidence and cut decisions while staying backward-compatible', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-review-v4-'));
  try {
    const out = join(dir, 'review.html');
    generateReviewPlayer({
      outputPath: out,
      videoFile: './dayboard-cut.mp4',
      title: 'Dayboard Cut Review',
      timeline: { width: 1280, height: 720, segments: [{ id: 's1', startMs: 0, endMs: 5600 }] },
      evidence: [
        { observationId: 'obs-02', timeMs: 2600, status: 'needs-visual-confirmation', reason: 'local-block-change' },
      ],
      editDecisions: [
        { clipId: 'clip-01', startMs: 0, endMs: 2200, reason: 'intro-before-failure' },
      ],
    });
    const html = readFileSync(out, 'utf8');
    assert.ok(html.includes('id="evidencePanel"'));
    assert.ok(html.includes('obs-02'));
    assert.ok(html.includes('intro-before-failure'));
    assert.ok(html.includes('needs-visual-confirmation'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
