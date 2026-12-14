import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterEventsToZooms } from '../packages/cvcap/src/cursor.js';
import { defaultEditRecipe, normalizeEditRecipe } from '../packages/cvcap/src/schema.js';

const fixture = JSON.parse(readFileSync(new URL('../packages/cvcap/fixtures/focus.json', import.meta.url)));

test('CVCap JS and Rust share dwell, dead zone, bbox and intra-zoom focus timing', () => {
  assert.deepEqual(clusterEventsToZooms(fixture.events, fixture.durationMs), fixture.zooms);
  assert.deepEqual(clusterEventsToZooms(fixture.events, 1399), []);
  const [tail] = clusterEventsToZooms([{ t: 4999, kind: 'click', nx: 1, ny: 0 }], 5000);
  assert.equal(tail.endMs - tail.startMs, 1400);
});

test('V2 edit defaults stay intact and V3 optional fields survive normalization', () => {
  const old = defaultEditRecipe();
  assert.deepEqual(normalizeEditRecipe(old), old);
  const recipe = { ...old, ...fixture.settings, zooms: fixture.zooms,
    cursor: { ...old.cursor, springOmega: 21, springZeta: 0.91, velocityTilt: false } };
  assert.deepEqual(normalizeEditRecipe(recipe), recipe);
});
