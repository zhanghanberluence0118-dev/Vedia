export function formatTimecode(us: number): string {
  const safe = Math.max(0, Math.round(us));
  const totalMs = Math.floor(safe / 1000);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = String(totalMs % 1000).padStart(3, "0");
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${millis}`;
}

export function formatSec(us: number): string {
  return `${(Math.max(0, us) / 1_000_000).toFixed(1)}s`;
}

export function uid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function frameUs(fps: string) {
  const [n, d = 1] = fps.split("/").map(Number);
  return n > 0 && d > 0 ? (1e6 * d) / n : 40000;
}
