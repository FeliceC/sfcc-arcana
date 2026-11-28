/** A size limit in MB from the environment; a missing or malformed value falls back, so a typo never disables a guard. */
export function megabytesFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return (Number.isFinite(value) && value > 0 ? value : fallback) * 1024 * 1024;
}
