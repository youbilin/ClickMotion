import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';

test('compose_scenes persists Shiki colors and preserves token identity when code moves', async (t) => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-code-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  const steps = [
    { atMs: 0, code: 'const value = 42;' },
    { atMs: 600, code: '// a new line\nconst value = 42;\nreturn value;', focusLines: [2] },
  ];
  const script = { segments: [{ id: 'example', primitive: 'code-magic-move', durationMs: 1800,
    props: { steps, lang: 'typescript' } }] };
  const { structuredContent: result } = await handleToolCall('compose_scenes', { script, workspaceDir });
  assert.deepEqual(result.geometryAudit.errors, []);
  const { segments } = JSON.parse(fs.readFileSync(result.timelinePath, 'utf8'));
  const [a, b] = segments[0].props.steps;
  assert.ok(new Set(a.tokens.map((t) => t.color)).size >= 3);
  const keyword = (step) => step.tokens.find((t) => t.content === 'const');
  assert.equal(keyword(a).key, keyword(b).key);
  assert.ok(keyword(b).offset > 0);
});
