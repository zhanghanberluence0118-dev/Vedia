import type { Scene } from "../types/vedia";
import { uid } from "./time";

export function addStoryboardRow(
  scenes: Scene[],
  current: string,
  title: string,
  description: string,
  dialogue: string,
  durationUs = 3_000_000,
  subtitles = !!dialogue,
) {
  let scene = scenes[scenes.length - 1];
  if (scene?.title !== current) {
    scene = { id: uid(), number: scenes.length + 1, title: current, shots: [] };
    scenes.push(scene);
  }
  const number = scene.shots.length + 1;
  scene.shots.push({
    id: uid(),
    number,
    title: title || "镜头 " + number,
    picture_description: description,
    dialogue_text: dialogue,
    subtitle_enabled: subtitles,
    fallback_duration_us: durationUs,
    picture_takes: [],
    active_picture_id: null,
    voice_takes: [],
    active_voice_id: null,
  });
}
