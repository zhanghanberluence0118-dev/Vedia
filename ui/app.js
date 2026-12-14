let session = null;
let playheadUs = 0;
let selectedAsset = null;
let selectedShot = null;
let selectedClip = null;
let playing = false;
let pxPerSec = 70;
let playTimer = 0;
let lastTick = 0;
let lastFrameBucket = -1;
let frameFallback = new Set();
const audioEls = new Map();

const TRACKS = [
  ["picture", "画面"],
  ["voice", "配音"],
  ["original", "原声"],
  ["sound_effect", "音效"],
  ["music", "音乐"],
];

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function formatUs(us) {
  us = Math.max(0, Math.round(us));
  const ms = Math.floor(us / 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const milli = ms % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
}

function secToUs(value) {
  if (value === "" || value == null || Number.isNaN(Number(value))) return null;
  return Math.round(Number(value) * 1000) * 1000;
}

function usToSec(us) {
  return (Math.round(us / 1000) / 1000).toFixed(3);
}

function project() { return session && session.project; }

function activeEpisode() {
  const p = project();
  if (!p) return null;
  return p.episodes.find((ep) => ep.id === p.active_episode_id) || p.episodes[0];
}

function toast(message, bad) {
  const el = document.getElementById("toast");
  el.hidden = !message;
  el.textContent = message || "";
  el.className = bad ? "bad" : "";
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { error: text }; }
  }
  if (!res.ok) throw new Error((data && data.error) || res.statusText);
  return data;
}

async function post(url, body) {
  const data = await api(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  applySession(data);
  return data;
}

function applySession(data) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, "project")) return;
  session = data;
  if (data.notice) toast(data.notice, false);
  render();
}

async function loadSession() {
  const data = await api("/api/session");
  session = data;
  render();
}

function sourceRange() {
  return {
    source_in_us: secToUs(document.getElementById("src-in").value),
    source_out_us: secToUs(document.getElementById("src-out").value),
  };
}

function render() {
  const p = project();
  document.getElementById("welcome").hidden = !!p;
  document.getElementById("workspace").hidden = !p;
  document.querySelectorAll("[data-action='undo']").forEach((b) => { b.disabled = !session?.can_undo; });
  document.querySelectorAll("[data-action='redo']").forEach((b) => { b.disabled = !session?.can_redo; });
  document.querySelectorAll("[data-action='save'],[data-action='assemble'],[data-action='export'],[data-action='play']").forEach((b) => { b.disabled = !p; });
  const parent = document.getElementById("parent-dir");
  if (session && parent && !parent.value) parent.value = session.suggested_parent || "";
  renderBanner();
  renderExport();
  renderFooter();
  if (!p) {
    document.getElementById("project-title").textContent = "未打开项目";
    document.getElementById("srt-link").hidden = true;
    return;
  }
  document.getElementById("project-title").textContent = `${p.name} · ${p.settings.aspect} · ${p.settings.fps}`;
  document.getElementById("srt-link").hidden = false;
  const stage = document.getElementById("stage");
  stage.style.aspectRatio = `${p.settings.width} / ${p.settings.height}`;
  stage.style.height = p.settings.height >= p.settings.width ? "100%" : "auto";
  stage.style.width = p.settings.height >= p.settings.width ? "auto" : "100%";
  renderStructure();
  renderMedia();
  renderTimeline();
  document.getElementById("timecode").textContent = formatUs(playheadUs);
  syncPreview(playheadUs, { force: !playing });
}

function renderBanner() {
  const el = document.getElementById("banner");
  const messages = session?.tools?.messages || [];
  el.hidden = messages.length === 0;
  el.innerHTML = messages.map((m) => `<div>${esc(m)}</div>`).join("");
}

function renderExport() {
  const exp = session?.export;
  const bar = document.getElementById("export-bar");
  if (!exp) { bar.hidden = true; return; }
  const active = exp.running || exp.error || exp.output_file;
  bar.hidden = !active;
  document.getElementById("export-fill").style.width = `${Math.round((exp.progress || 0) * 100)}%`;
  document.getElementById("export-text").textContent = exp.error || exp.message || "";
  document.querySelector("[data-action='cancel-export']").hidden = !exp.running;
  const link = document.getElementById("export-link");
  if (exp.output_file && !exp.running && !exp.error) {
    link.hidden = false;
    link.href = `/api/exports/${encodeURIComponent(exp.output_file)}`;
    link.textContent = `下载 ${exp.output_file}`;
  } else {
    link.hidden = true;
  }
}

function renderFooter() {
  const tools = session?.tools;
  const dir = session?.project_dir ? `项目目录 ${session.project_dir}` : "新建或打开一个项目文件夹";
  const enc = tools ? `导出 ${tools.export_video_encoder}+${tools.export_audio_encoder}` : "";
  const preview = tools?.preview_video_encoder ? `预览代理 ${tools.preview_video_encoder}` : "预览使用抽帧";
  const gpl = tools?.configuration_has_gpl ? "系统 FFmpeg 带 --enable-gpl，Vedia 只把它当外部程序调用" : "";
  const x264 = tools?.libx264_present ? "检测到 libx264，但默认不用" : "";
  document.getElementById("status").textContent = [dir, enc, preview, gpl, x264, "空格播放，Ctrl+Z 撤销，Delete 删除选中片段"].filter(Boolean).join(" · ");
}

function renderStructure() {
  const p = project();
  const ep = activeEpisode();
  const scroll = document.getElementById("structure").scrollTop;
  let html = `<h2>${esc(p.name)}</h2><div class="meta">${esc(session.project_dir || "")}</div>`;
  html += `<div class="row"><select data-change="aspect">${["9:16", "16:9", "1:1"].map((a) => `<option ${p.settings.aspect === a ? "selected" : ""}>${a}</option>`).join("")}</select>`;
  html += `<select data-change="fps">${["24/1", "25/1", "30/1", "30000/1001"].map((f) => `<option ${p.settings.fps === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>`;
  html += `<div class="row"><button type="button" data-action="add-episode">新建集</button></div>`;
  for (const episode of p.episodes) {
    const on = episode.id === ep.id ? "selected" : "";
    html += `<article class="card ${on}"><div class="row"><strong>${esc(episode.title)}</strong><button type="button" data-action="activate-episode" data-id="${episode.id}">作为当前集</button></div>`;
    html += `<input data-change="episode-title" data-id="${episode.id}" value="${esc(episode.title)}">`;
    html += `<button type="button" data-action="add-scene" data-id="${episode.id}">新建场</button>`;
    if (episode.id === ep.id) {
      for (const scene of episode.scenes) {
        html += `<h3>场 ${scene.number}</h3><input data-change="scene-description" data-id="${scene.id}" value="${esc(scene.description)}">`;
        html += `<button type="button" data-action="add-shot" data-id="${scene.id}">新建镜头</button>`;
        for (const shot of scene.shots) {
          html += renderShot(shot);
        }
      }
      html += renderCues(episode);
    }
    html += `</article>`;
  }
  html += `<label>打开其他项目 <input id="open-path-2" placeholder="项目目录"></label><button type="button" data-action="open-project-2">打开</button>`;
  document.getElementById("structure").innerHTML = html;
  document.getElementById("structure").scrollTop = scroll;
}

function renderShot(shot) {
  const timing = session.shot_timings?.[shot.id];
  const selected = shot.id === selectedShot ? "selected" : "";
  let html = `<div class="card ${selected}" data-shot-id="${shot.id}"><div class="row"><strong>${esc(shot.title)}</strong><span class="meta" title="${esc(shot.id)}">ID ${esc(shot.id.slice(0, 8))}</span></div>`;
  html += `<div class="meta">装配时长 ${timing ? usToSec(timing.duration_us) : "?"} 秒</div>`;
  if (shot.duration_warning || timing?.warning) html += `<div class="warn">${esc(shot.duration_warning || timing.warning)}</div>`;
  if (shot.id === selectedShot) {
    html += `<input data-change="shot-title" data-id="${shot.id}" value="${esc(shot.title)}">`;
    html += `<textarea data-change="shot-description" data-id="${shot.id}" placeholder="画面描述">${esc(shot.picture_description)}</textarea>`;
    html += `<textarea data-change="shot-dialogue" data-id="${shot.id}" placeholder="台词或旁白">${esc(shot.dialogue_text)}</textarea>`;
    html += `<select data-change="audio-mode" data-id="${shot.id}">${[["narration", "旁白"], ["original", "原声"], ["mixed", "混合"]].map(([v, n]) => `<option value="${v}" ${shot.audio_mode === v ? "selected" : ""}>${n}</option>`).join("")}</select>`;
    html += `<label><input type="checkbox" data-change="lock-duration" data-id="${shot.id}" ${shot.duration_locked ? "checked" : ""}> 锁定时长</label>`;
    if (shot.duration_locked) {
      html += `<input data-change="manual-duration" data-id="${shot.id}" type="number" min="0.1" step="0.1" value="${usToSec(shot.manual_duration_us || timing?.duration_us || 3000000)}">`;
    }
    html += `<div class="row"><button type="button" data-action="move-shot" data-id="${shot.id}" data-dir="-1">上移</button><button type="button" data-action="move-shot" data-id="${shot.id}" data-dir="1">下移</button><button type="button" data-action="delete-shot" data-id="${shot.id}">删除镜头</button><button type="button" data-action="dialogue-cue" data-id="${shot.id}">台词做成字幕</button></div>`;
    for (const [slot, label] of [["picture", "画面"], ["voice", "配音"], ["original", "原声"]]) {
      const data = shot.slots[slot];
      html += `<h3>${label}</h3>`;
      if (!data.versions.length) html += `<div class="meta">还没有版本</div>`;
      for (const version of data.versions) {
        const asset = project().assets.find((a) => a.id === version.asset_id);
        const current = data.current_version_id === version.id;
        html += `<div class="row"><label><input type="radio" name="${shot.id}-${slot}" data-action="use-version" data-shot="${shot.id}" data-slot="${slot}" data-version="${version.id}" ${current ? "checked" : ""}> ${esc(version.label)} ${esc(asset ? asset.original_name : "")}</label><button type="button" data-action="delete-version" data-shot="${shot.id}" data-slot="${slot}" data-version="${version.id}">删除版本</button></div>`;
      }
      html += `<button type="button" data-action="add-version" data-shot="${shot.id}" data-slot="${slot}">把选中素材加入${label}</button>`;
    }
  }
  html += `</div>`;
  return html;
}

function renderCues(episode) {
  let html = `<h3>字幕轨</h3><button type="button" data-action="add-cue">在播放头添加字幕</button>`;
  for (const cue of episode.subtitles) {
    html += `<div class="card"><input data-change="cue-text" data-id="${cue.id}" value="${esc(cue.text)}"><div class="row"><input data-change="cue-start" data-id="${cue.id}" type="number" step="0.1" value="${usToSec(cue.start_us)}"><input data-change="cue-end" data-id="${cue.id}" type="number" step="0.1" value="${usToSec(cue.end_us)}"><button type="button" data-action="delete-cue" data-id="${cue.id}">删除</button></div></div>`;
  }
  return html;
}

function renderMedia() {
  const buttons = [
    ["add-version-toolbar", "picture", "加入画面版本"],
    ["add-version-toolbar", "voice", "加入配音版本"],
    ["add-version-toolbar", "original", "加入原声版本"],
    ["place", "picture", "追加到画面轨"],
    ["place", "voice", "放到配音轨"],
    ["place", "original", "放到原声轨"],
    ["place", "sound_effect", "放到音效轨"],
    ["place", "music", "放到音乐轨"],
  ];
  document.getElementById("place-buttons").innerHTML = buttons.map(([action, slot, label]) =>
    `<button type="button" data-action="${action}" data-slot="${slot}" data-track="${slot}">${label}</button>`).join("");
  const assets = project().assets;
  document.getElementById("media-list").innerHTML = assets.map((asset) => {
    const probe = asset.probe || {};
    const thumb = asset.derived.thumbnail_status === "ready" ? `/api/derived/${asset.id}/thumb` : "";
    const selected = asset.id === selectedAsset ? "selected" : "";
    const dur = probe.duration_us ? `${usToSec(probe.duration_us)} 秒` : asset.kind;
    const size = probe.display_width ? `${probe.display_width}×${probe.display_height}` : "";
    return `<article class="asset ${selected}" draggable="true" data-asset-id="${asset.id}">
      ${thumb ? `<img src="${thumb}" alt="">` : `<div class="meta">${esc(asset.kind)}</div>`}
      <div><strong>${esc(asset.original_name)}</strong>
      <div class="meta">${esc(asset.kind)} · ${esc(dur)} ${esc(size)} · ${esc(asset.source)}</div>
      <div class="meta">代理 ${esc(asset.derived.proxy_status)} · 波形 ${esc(asset.derived.waveform_status)}</div></div></article>`;
  }).join("") || `<p class="hint">把文件拖到这里，或使用上面的文件选择。也可以生成本地测试素材。</p>`;
}

function renderTimeline() {
  const ep = activeEpisode();
  const scroll = document.querySelector("#timeline .tl-scroll")?.scrollLeft || 0;
  const end = timelineEnd();
  const width = Math.max(900, (end / 1e6) * pxPerSec + 240);
  let html = `<div class="tl-scroll" id="tl-scroll"><div class="tl-inner" style="width:${width}px">`;
  html += `<div class="ruler" data-lane="1">${ticks(width)}</div>`;
  for (const [kind, label] of TRACKS) {
    const track = ep.tracks.find((t) => t.kind === kind);
    html += `<div class="lane" data-track="${kind}" data-lane="1"><span class="lane-label">${label} <button type="button" data-action="mute" data-track="${kind}">${track?.muted ? "取消静音" : "静音"}</button></span>`;
    for (const clip of track?.clips || []) html += clipHtml(clip, kind);
    html += `</div>`;
  }
  html += `<div class="lane" data-lane="1"><span class="lane-label">字幕</span>`;
  for (const cue of ep.subtitles) {
    const left = (cue.start_us / 1e6) * pxPerSec;
    const w = Math.max(8, ((cue.end_us - cue.start_us) / 1e6) * pxPerSec);
    html += `<div class="clip kind-subtitle" style="left:${left}px;width:${w}px">${esc(cue.text)}</div>`;
  }
  html += `</div><div class="playhead" style="left:${(playheadUs / 1e6) * pxPerSec}px"></div></div></div>`;
  document.getElementById("timeline").innerHTML = html;
  const scroller = document.getElementById("tl-scroll");
  if (scroller) scroller.scrollLeft = scroll;
}

function ticks(width) {
  let html = "";
  for (let x = 0; x < width; x += pxPerSec) {
    html += `<span class="tick" style="left:${x}px">${x / pxPerSec}s</span>`;
  }
  return html;
}

function clipHtml(clip, kind) {
  const left = (clip.timeline_start_us / 1e6) * pxPerSec;
  const w = Math.max(8, (clip.timeline_duration_us / 1e6) * pxPerSec);
  const asset = project().assets.find((a) => a.id === clip.asset_id);
  const wave = asset && asset.derived.waveform_status === "ready" ? `background-image:linear-gradient(rgba(0,0,0,.35),rgba(0,0,0,.35)),url(/api/derived/${asset.id}/wave);background-size:100% 100%;` : "";
  return `<div class="clip kind-${kind} ${clip.id === selectedClip ? "selected" : ""}" data-clip-id="${clip.id}" style="left:${left}px;width:${w}px;${wave}">${esc(clip.label)}${clip.hold_last_frame ? " · 末帧" : ""}</div>`;
}

function timelineEnd() {
  const ep = activeEpisode();
  if (!ep) return 0;
  let end = 0;
  for (const track of ep.tracks) {
    for (const clip of track.clips) end = Math.max(end, clip.timeline_start_us + clip.timeline_duration_us);
  }
  for (const cue of ep.subtitles) end = Math.max(end, cue.end_us);
  return end;
}

function pictureAt(us) {
  const ep = activeEpisode();
  const track = ep?.tracks.find((t) => t.kind === "picture");
  return track?.clips.find((c) => c.enabled && us >= c.timeline_start_us && us < c.timeline_start_us + c.timeline_duration_us) || null;
}

function updateSubs(us) {
  const cues = (activeEpisode()?.subtitles || []).filter((c) => us >= c.start_us && us < c.end_us);
  document.getElementById("preview-subs").textContent = cues.map((c) => c.text).join("\n");
}

function syncPreview(us, opts = {}) {
  updateSubs(us);
  const video = document.getElementById("preview-video");
  const img = document.getElementById("preview-image");
  const clip = pictureAt(us);
  if (!clip || clip.generated === "black" || !clip.asset_id) {
    video.pause();
    video.style.display = "none";
    img.style.display = "none";
    return;
  }
  const asset = project().assets.find((a) => a.id === clip.asset_id);
  const into = us - clip.timeline_start_us;
  let sourceUs = clip.source_in_us + into;
  if (sourceUs > clip.source_out_us) sourceUs = clip.source_out_us;
  const hold = clip.hold_last_frame && sourceUs >= clip.source_out_us - 1000;
  const proxy = asset && asset.derived.proxy_status === "ready" && !frameFallback.has(asset.id) && !hold && asset.kind === "video";
  if (proxy && !opts.forceFrame) {
    const url = `/api/derived/${asset.id}/proxy`;
    if (video.dataset.clipId !== clip.id) {
      video.dataset.clipId = clip.id;
      video.src = url;
      video.onloadedmetadata = () => {
        video.currentTime = (clip.source_in_us + Math.max(0, playheadUs - clip.timeline_start_us)) / 1e6;
        if (playing) video.play().catch(() => {});
      };
    } else if (opts.force && Math.abs(video.currentTime * 1e6 - sourceUs) > 200000) {
      video.currentTime = sourceUs / 1e6;
    }
    video.style.display = "block";
    img.style.display = "none";
    if (playing && video.paused) video.play().catch(() => {});
    return;
  }
  video.pause();
  video.style.display = "none";
  const bucket = Math.floor(us / 200000);
  if (opts.force || bucket !== lastFrameBucket) {
    lastFrameBucket = bucket;
    img.src = `/api/preview/frame?us=${Math.max(0, us)}`;
  }
  if (asset?.kind === "image") img.src = `/api/media/${asset.id}`;
  img.style.display = "block";
}

function syncAudio(us, play) {
  const ep = activeEpisode();
  if (!ep) return;
  const active = new Set();
  for (const track of ep.tracks) {
    if (!["voice", "original", "sound_effect", "music"].includes(track.kind) || track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.enabled || !clip.asset_id) continue;
      const end = clip.timeline_start_us + clip.timeline_duration_us;
      if (us < clip.timeline_start_us || us >= end) continue;
      active.add(clip.id);
      let el = audioEls.get(clip.id);
      if (!el) {
        el = new Audio(`/api/media/${clip.asset_id}`);
        audioEls.set(clip.id, el);
      }
      const local = (clip.source_in_us + (us - clip.timeline_start_us)) / 1e6;
      if (Math.abs(el.currentTime - local) > 0.35) el.currentTime = Math.max(0, local);
      if (play && el.paused) el.play().catch(() => {});
    }
  }
  for (const [id, el] of audioEls) if (!active.has(id)) el.pause();
}

function setPlayhead(us, opts) {
  playheadUs = Math.max(0, Math.round(us));
  const head = document.querySelector(".playhead");
  if (head) head.style.left = `${(playheadUs / 1e6) * pxPerSec}px`;
  document.getElementById("timecode").textContent = formatUs(playheadUs);
  syncPreview(playheadUs, opts || {});
  if (playing) syncAudio(playheadUs, true);
}

function togglePlay() {
  playing = !playing;
  document.getElementById("play-button").textContent = playing ? "暂停" : "播放";
  if (!playing) {
    cancelAnimationFrame(playTimer);
    document.getElementById("preview-video").pause();
    for (const el of audioEls.values()) el.pause();
    return;
  }
  if (playheadUs >= timelineEnd()) playheadUs = 0;
  lastTick = performance.now();
  syncPreview(playheadUs, { force: true });
  playTimer = requestAnimationFrame(tick);
}

function tick(now) {
  if (!playing) return;
  const video = document.getElementById("preview-video");
  const clip = pictureAt(playheadUs);
  if (video.style.display !== "none" && clip && video.dataset.clipId === clip.id && !video.paused && video.readyState >= 2) {
    const rel = video.currentTime * 1e6 - clip.source_in_us;
    const next = clip.timeline_start_us + rel;
    if (video.currentTime * 1e6 >= clip.source_out_us - 30000) {
      setPlayhead(clip.timeline_start_us + clip.timeline_duration_us + 1000, { force: true });
    } else {
      setPlayhead(next, {});
    }
  } else {
    const dt = now - lastTick;
    lastTick = now;
    const next = playheadUs + dt * 1000;
    if (next >= timelineEnd()) {
      playing = false;
      document.getElementById("play-button").textContent = "播放";
      setPlayhead(timelineEnd(), { force: true });
      return;
    }
    setPlayhead(next, {});
  }
  playTimer = requestAnimationFrame(tick);
}

async function upload(files) {
  const body = new FormData();
  for (const file of files) body.append("file", file);
  toast("正在导入并生成缩略图、波形和预览代理…", false);
  const data = await api("/api/import", { method: "POST", body });
  applySession(data);
}

document.body.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) {
    const shot = event.target.closest("[data-shot-id]");
    if (shot && !event.target.closest("input,textarea,select,button")) {
      selectedShot = shot.dataset.shotId;
      render();
    }
    const asset = event.target.closest("[data-asset-id]");
    if (asset) {
      selectedAsset = asset.dataset.assetId;
      render();
    }
    return;
  }
  try {
    await handleAction(button);
  } catch (err) {
    toast(err.message, true);
  }
});

document.body.addEventListener("change", async (event) => {
  const el = event.target.closest("[data-change]");
  if (!el || !project()) return;
  try {
    const id = el.dataset.id;
    switch (el.dataset.change) {
      case "aspect": await post("/api/settings", { aspect: el.value }); break;
      case "fps": await post("/api/settings", { fps: el.value }); break;
      case "episode-title": await post("/api/episodes/rename", { episode_id: id, title: el.value }); break;
      case "scene-description": await post("/api/scenes/rename", { scene_id: id, description: el.value }); break;
      case "shot-title": await post("/api/shots/update", { shot_id: id, title: el.value }); break;
      case "shot-description": await post("/api/shots/update", { shot_id: id, picture_description: el.value }); break;
      case "shot-dialogue": await post("/api/shots/update", { shot_id: id, dialogue_text: el.value }); break;
      case "audio-mode": await post("/api/shots/update", { shot_id: id, audio_mode: el.value }); break;
      case "lock-duration": await post("/api/shots/update", { shot_id: id, duration_locked: el.checked }); break;
      case "manual-duration": await post("/api/shots/update", { shot_id: id, manual_duration_us: secToUs(el.value) }); break;
      case "cue-text": await post("/api/subtitles/update", { cue_id: id, text: el.value }); break;
      case "cue-start": await post("/api/subtitles/update", { cue_id: id, start_us: secToUs(el.value) }); break;
      case "cue-end": await post("/api/subtitles/update", { cue_id: id, end_us: secToUs(el.value) }); break;
      default: break;
    }
  } catch (err) {
    toast(err.message, true);
  }
});

async function handleAction(el) {
  const action = el.dataset.action;
  if (action === "create-project") {
    await post("/api/projects", {
      name: document.getElementById("project-name").value,
      parent_dir: document.getElementById("parent-dir").value,
      aspect: document.getElementById("new-aspect").value,
      fps: document.getElementById("new-fps").value,
    });
    return;
  }
  if (action === "open-project" || action === "open-project-2") {
    const path = action === "open-project"
      ? document.getElementById("open-path").value
      : document.getElementById("open-path-2").value;
    await post("/api/projects/open", { path });
    return;
  }
  if (action === "play") { togglePlay(); return; }
  if (action === "undo") { await post("/api/undo"); return; }
  if (action === "redo") { await post("/api/redo"); return; }
  if (action === "save") { await post("/api/projects/save"); return; }
  if (action === "assemble") { await post("/api/timeline/assemble"); return; }
  if (action === "export") {
    await post("/api/export", { file_name: "episode.mp4" });
    pollExport();
    return;
  }
  if (action === "cancel-export") { await post("/api/export/cancel"); pollExport(); return; }
  if (action === "add-episode") { await post("/api/episodes", {}); return; }
  if (action === "activate-episode") { await post("/api/episodes/activate", { episode_id: el.dataset.id }); return; }
  if (action === "add-scene") { await post("/api/scenes", { episode_id: el.dataset.id }); return; }
  if (action === "add-shot") { const data = await post("/api/shots", { scene_id: el.dataset.id }); const ep = activeEpisode(); selectedShot = ep?.scenes.flatMap((s) => s.shots).slice(-1)[0]?.id || selectedShot; render(); return data; }
  if (action === "delete-shot") {
    if (!confirm("删除这个镜头？已导入的文件会留在素材库。")) return;
    await post("/api/shots/delete", { shot_id: el.dataset.id });
    return;
  }
  if (action === "move-shot") { await post("/api/shots/move", { shot_id: el.dataset.id, direction: Number(el.dataset.dir) }); return; }
  if (action === "add-version" || action === "add-version-toolbar") {
    if (!selectedAsset || !(el.dataset.shot || selectedShot)) { toast("先选中镜头和素材", true); return; }
    await post("/api/versions", { shot_id: el.dataset.shot || selectedShot, slot: el.dataset.slot, asset_id: selectedAsset, ...sourceRange() });
    return;
  }
  if (action === "use-version") {
    await post("/api/versions/current", { shot_id: el.dataset.shot, slot: el.dataset.slot, version_id: el.dataset.version });
    return;
  }
  if (action === "delete-version") {
    if (!confirm("删除这个版本记录？其他版本和素材文件会保留。")) return;
    await post("/api/versions/delete", { shot_id: el.dataset.shot, slot: el.dataset.slot, version_id: el.dataset.version });
    return;
  }
  if (action === "place") {
    if (!selectedAsset) { toast("先在素材库选中一条素材", true); return; }
    await post("/api/timeline/place", { asset_id: selectedAsset, track: el.dataset.track, timeline_start_us: playheadUs, ...sourceRange() });
    return;
  }
  if (action === "mute") {
    const ep = activeEpisode();
    const track = ep.tracks.find((t) => t.kind === el.dataset.track);
    await post("/api/tracks/mute", { kind: el.dataset.track, muted: !track.muted });
    return;
  }
  if (action === "add-cue") {
    await post("/api/subtitles", { start_us: playheadUs, end_us: playheadUs + 2000000, text: "字幕" });
    return;
  }
  if (action === "delete-cue") { await post("/api/subtitles/delete", { cue_id: el.dataset.id }); return; }
  if (action === "dialogue-cue") {
    const shot = activeEpisode().scenes.flatMap((s) => s.shots).find((s) => s.id === el.dataset.id);
    await post("/api/subtitles", { start_us: playheadUs, end_us: playheadUs + 3000000, text: shot?.dialogue_text || shot?.title || "字幕", shot_id: shot?.id });
    return;
  }
  if (action === "mock") {
    await post("/api/mock", {
      kind: document.getElementById("mock-kind").value,
      color: document.getElementById("mock-color").value,
      duration_us: 3000000,
      with_audio: document.getElementById("mock-kind").value !== "image",
      label: "测试",
    });
  }
}

async function pollExport() {
  const data = await api("/api/export/status");
  if (session) session.export = data;
  renderExport();
  if (data.running) setTimeout(pollExport, 400);
  else if (data.error) toast(data.error, true);
  else toast(data.message || "导出结束", false);
}

document.getElementById("file-input").addEventListener("change", async (event) => {
  if (!event.target.files?.length) return;
  try { await upload(event.target.files); } catch (err) { toast(err.message, true); }
  event.target.value = "";
});

document.getElementById("zoom").addEventListener("input", (event) => {
  pxPerSec = Number(event.target.value);
  if (project()) renderTimeline();
});

const media = document.getElementById("media");
media.addEventListener("dragover", (event) => { event.preventDefault(); media.classList.add("drop"); });
media.addEventListener("dragleave", () => media.classList.remove("drop"));
media.addEventListener("drop", async (event) => {
  event.preventDefault();
  media.classList.remove("drop");
  if (event.dataTransfer.files?.length) {
    try { await upload(event.dataTransfer.files); } catch (err) { toast(err.message, true); }
  }
});
media.addEventListener("dragstart", (event) => {
  const asset = event.target.closest("[data-asset-id]");
  if (!asset) return;
  event.dataTransfer.setData("text/vedia-asset", asset.dataset.assetId);
});

const timeline = document.getElementById("timeline");
timeline.addEventListener("dragover", (event) => event.preventDefault());
timeline.addEventListener("drop", async (event) => {
  const track = event.target.closest("[data-track]");
  const id = event.dataTransfer.getData("text/vedia-asset");
  if (event.dataTransfer.files?.length) {
    toast("文件已拖到时间线，仍会先导入素材库。请再拖素材到轨道。", false);
    try { await upload(event.dataTransfer.files); } catch (err) { toast(err.message, true); }
    return;
  }
  if (!id || !track) return;
  try {
    await post("/api/timeline/place", { asset_id: id, track: track.dataset.track, timeline_start_us: playheadUs, ...sourceRange() });
  } catch (err) { toast(err.message, true); }
});
timeline.addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  const inner = document.querySelector(".tl-inner");
  if (!inner) return;
  const x = event.clientX - inner.getBoundingClientRect().left;
  const clip = event.target.closest("[data-clip-id]");
  if (clip) selectedClip = clip.dataset.clipId;
  setPlayhead(Math.max(0, (x / pxPerSec) * 1e6), { force: true });
  if (clip) renderTimeline();
});

document.getElementById("preview-video").addEventListener("error", () => {
  const clip = pictureAt(playheadUs);
  if (clip?.asset_id) frameFallback.add(clip.asset_id);
  syncPreview(playheadUs, { force: true, forceFrame: true });
});

window.addEventListener("keydown", async (event) => {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName);
  if (event.code === "Space" && !typing) {
    event.preventDefault();
    if (project()) togglePlay();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !typing) {
    event.preventDefault();
    try { await post(event.shiftKey ? "/api/redo" : "/api/undo"); } catch (err) { toast(err.message, true); }
  }
  if (event.key === "Delete" && selectedClip && !typing) {
    try { await post("/api/clips/delete", { clip_id: selectedClip }); selectedClip = null; } catch (err) { toast(err.message, true); }
  }
});

loadSession().catch((err) => toast(err.message, true));
