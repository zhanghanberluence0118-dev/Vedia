export interface SrtCue {
  startUs: number;
  endUs: number;
  text: string;
}

function stamp(value: string): number | null {
  const match = value.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!match) return null;
  const [, h, m, s, frac] = match;
  const ms = Number((frac + "000").slice(0, 3));
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1_000_000 + ms * 1000;
}

export function parseSrt(raw: string): SrtCue[] {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];
  const cues: SrtCue[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n").map((line) => line.trimEnd());
    const timeLine = lines.find((line) => line.includes("-->"));
    if (!timeLine) continue;
    const [startRaw, endRaw] = timeLine.split("-->");
    const startUs = stamp(startRaw ?? "");
    const endUs = stamp(endRaw ?? "");
    if (startUs === null || endUs === null || endUs <= startUs) continue;
    const textLines = lines.slice(lines.indexOf(timeLine) + 1).filter((line) => line.trim());
    if (!textLines.length) continue;
    cues.push({ startUs, endUs, text: textLines.join("\n") });
  }
  return cues;
}

export function mapSrtToShots(
  cues: SrtCue[],
  shots: { shot_id: string; timeline_start_us: number; duration_us: number }[],
): { shotId: string; text: string }[] {
  if (!cues.length || !shots.length) return [];
  if (cues.length === shots.length) {
    return shots.map((shot, i) => ({ shotId: shot.shot_id, text: cues[i].text }));
  }
  const grouped = new Map<string, string[]>();
  for (const cue of cues) {
    let best = shots[0];
    let bestOverlap = -1;
    for (const shot of shots) {
      const start = Math.max(cue.startUs, shot.timeline_start_us);
      const end = Math.min(cue.endUs, shot.timeline_start_us + shot.duration_us);
      const overlap = end - start;
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = shot;
      }
    }
    const list = grouped.get(best.shot_id) ?? [];
    list.push(cue.text);
    grouped.set(best.shot_id, list);
  }
  return [...grouped.entries()].map(([shotId, texts]) => ({ shotId, text: texts.join("\n") }));
}
