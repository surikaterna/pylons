// The ordinary loopback installer and editor share a wall clock for metadata acceptance only.
export const grantLifetime = 60_000;
export const catalogReadTimeout = 2_000;
export const metadataFileBytes = 16_384;
export const catalogBytes = 17 * metadataFileBytes + 4_096;

export function grantIsCurrent(expiresAt: unknown, now = Date.now()): expiresAt is number {
  return typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && now < expiresAt && expiresAt <= now + grantLifetime;
}
