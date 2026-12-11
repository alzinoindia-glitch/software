export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

export const shouldReloadAfterChunkFailure = (lastReloadAt, now = Date.now()) => {
  const previous = Number(lastReloadAt);
  return !Number.isFinite(previous) || previous <= 0 || now - previous > CHUNK_RELOAD_COOLDOWN_MS;
};
