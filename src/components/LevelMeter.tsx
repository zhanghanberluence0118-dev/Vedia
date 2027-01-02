import { useMemo } from "react";
import { envelope, musicDuration } from "../lib/audio";
import { duckGain, duckWindows, resolveDuckingDepth } from "../lib/ducking";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot, BgmClip } from "../types/vedia";

function busLevel(
  shots: AssembledShot[],
  music: BgmClip[],
  time: number,
  total: number,
  ducking: boolean,
  depth: number,
) {
  const shot = shots.find((item) => time >= item.timeline_start_us && time < item.timeline_start_us + item.duration_us);
  const picture =
    shot?.picture_asset?.has_audio && shot.picture_take && !shot.picture_take.muted
      ? shot.picture_take.volume
      : 0;
  const voice =
    shot?.voice_asset?.has_audio && shot.voice_take && !shot.voice_take.muted ? shot.voice_take.volume : 0;
  let bed = 0;
  for (const clip of music) {
    const duration = musicDuration(clip, total);
    const elapsed = time - clip.timeline_start_us;
    if (clip.muted || elapsed < 0 || elapsed >= duration) continue;
    bed = Math.max(bed, clip.volume * envelope(clip, duration, elapsed));
  }
  if (ducking) bed *= duckGain(duckWindows(shots), time, depth);
  return { voice: Math.max(picture, voice), music: bed };
}

export function LevelMeter({
  music,
  totalUs,
}: {
  music: BgmClip[];
  totalUs: number;
}) {
  const project = useStore((s) => s.project);
  const time = useStore((s) => s.playheadUs);
  const playing = useStore((s) => s.isPlaying);
  const reverse = useStore((s) => s.playbackRate < 0);
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const levels = busLevel(
    shots,
    music,
    time,
    totalUs,
    !!project.settings.music_ducking,
    resolveDuckingDepth(project.settings.ducking_depth),
  );
  const live = playing && !reverse;
  const voice = live ? Math.min(1, levels.voice / 2) : 0;
  const bed = live ? Math.min(1, levels.music / 2) : 0;
  return (
    <div className="mix-meters" aria-label="人声与配乐电平">
      <Meter name="人声" value={voice} />
      <Meter name="配乐" value={bed} />
    </div>
  );
}

function Meter({ name, value }: { name: string; value: number }) {
  return (
    <div className="mix-meter">
      <span>{name}</span>
      <i style={{ transform: `scaleX(${value})` }} />
    </div>
  );
}
