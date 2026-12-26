import { assembleEpisode } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";

export type AlignMode = "picture_to_voice" | "voice_to_picture";

export interface AlignRow {
  shotId: string;
  title: string;
  pictureUs: number | null;
  voiceUs: number | null;
  sourceUs: number | null;
  manual: boolean;
  action: string;
  nextPictureOut?: number;
  nextVoiceOut?: number;
  applicable: boolean;
}

const MIN_US = 100_000;

export function inspectAlignment(project: Project, mode: AlignMode, skipManual: boolean): AlignRow[] {
  return assembleEpisode(project).map((shot) => {
    const picture = shot.picture_take;
    const voice = shot.voice_take;
    const pictureUs = picture ? Math.max(0, picture.trim_out_us - picture.trim_in_us) : null;
    const voiceUs = voice ? Math.max(0, voice.trim_out_us - voice.trim_in_us) : null;
    const sourceUs = shot.picture_asset?.duration_us ?? null;
    const manual = Boolean(
      picture &&
        shot.picture_asset &&
        (picture.trim_in_us > 0 || picture.trim_out_us < shot.picture_asset.duration_us - 1_000),
    );
    const row: AlignRow = {
      shotId: shot.shot_id,
      title: shot.title,
      pictureUs,
      voiceUs,
      sourceUs,
      manual,
      action: "无需调整",
      applicable: false,
    };
    if (!voice || voiceUs === null) {
      row.action = "没有配音";
      return row;
    }
    if (mode === "picture_to_voice") {
      if (!picture || pictureUs === null || sourceUs === null) {
        row.action = "没有画面，时长已跟配音";
        return row;
      }
      if (skipManual && manual) {
        row.action = "已手动裁剪，默认跳过";
        return row;
      }
      const target = Math.max(MIN_US, voiceUs);
      const maxOut = sourceUs;
      const nextOut = Math.min(maxOut, picture.trim_in_us + target);
      if (Math.abs(nextOut - picture.trim_out_us) < 20_000) {
        row.action = nextOut < picture.trim_in_us + target ? "源片不够长，已到尽头" : "已对齐";
        return row;
      }
      row.nextPictureOut = nextOut;
      row.applicable = true;
      row.action =
        nextOut < picture.trim_in_us + target
          ? `画面延到源片尽头 ${(nextOut - picture.trim_in_us) / 1e6}s`
          : `画面改为 ${(nextOut - picture.trim_in_us) / 1e6}s`;
      return row;
    }
    if (pictureUs === null) {
      row.action = "没有画面";
      return row;
    }
    if (voiceUs <= pictureUs + 20_000) {
      row.action = "配音未超出画面";
      return row;
    }
    row.nextVoiceOut = voice!.trim_in_us + pictureUs;
    row.applicable = true;
    row.action = `配音裁到 ${pictureUs / 1e6}s`;
    return row;
  });
}
