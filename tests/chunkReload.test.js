import test from 'node:test';
import assert from 'node:assert/strict';
import { CHUNK_RELOAD_COOLDOWN_MS, shouldReloadAfterChunkFailure } from '../src/utils/chunkReload.js';

test('reloads once when a stale lazy-loaded chunk fails', () => {
  assert.equal(shouldReloadAfterChunkFailure(null, 100_000), true);
});

test('does not loop reloads when a chunk still fails after refresh', () => {
  assert.equal(shouldReloadAfterChunkFailure(100_000, 100_001), false);
  assert.equal(shouldReloadAfterChunkFailure(100_000, 100_000 + CHUNK_RELOAD_COOLDOWN_MS), false);
});

test('allows recovery after the cooldown expires', () => {
  assert.equal(shouldReloadAfterChunkFailure(100_000, 100_000 + CHUNK_RELOAD_COOLDOWN_MS + 1), true);
});
