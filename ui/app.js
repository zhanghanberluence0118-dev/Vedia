let session = null;
let playheadUs = 0;
let selectedAsset = null;
let selectedShot = null;
let selectedClip = null;
let selectedCue = null;
let playing = false;
let shuttle = 0;
let pxPerSec = 70;
let playTimer = 0;
let lastTick = 0;
let frameFallback = new Set();
let nativeFallback = new Set();
let compare = null;
let compareAudio = null;
let drag = null;
let previewOverride = null;
let frameBusy = false;
let frameQueued = null;
let seekRaf = 0;
let seekWanted = null;
let derivePoll = 0;
let lastPreciseAt = 0;
let shownSlot = 0;
let choiceOpen = false;
let createOpen = false;
let focusRestore = null;
let receiveNote = "";
let scrubTimer = 0;
let scrubDir = 1;
let focusSent = "";
let fixIntent = null;
let snapEnabled = true;
try { snapEnabled = localStorage.getItem("vedia-snap") !== "0"; } catch { snapEnabled = true; }
const stillCache = new Map();
const seenFails = new Set();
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

let toastTimer = 0;
function toast(message, bad) {
  const el = document.getElementById("toast");
  el.hidden = !message;
  el.textContent = message || "";
  el.className = bad ? "bad" : "";
  clearTimeout(toastTimer);
  if (message) toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 6500 : 3800);
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { error: text }; }
  }
  if (!res.ok) {
    const err = new Error((data && (data.error || data.summary)) || res.statusText);
    err.code = data && data.code;
    err.details = data;
    throw err;
  }
  return data;
}

function askChoice(payload) {
  return new Promise((resolve) => {
    choiceOpen = true;
    toast("", false);
    const root = document.getElementById("choice");
    root.hidden = false;
    document.getElementById("choice-summary").textContent = payload.summary || payload.error || "";
    document.getElementById("choice-changes").innerHTML = (payload.changes || [])
      .map((line) => `<li>${esc(line)}</li>`)
      .join("");
    const apply = document.getElementById("choice-apply");
    const keep = document.getElementById("choice-keep");
    const cancel = document.getElementById("choice-cancel");
    apply.textContent = payload.apply_label || "继续";
    keep.textContent = payload.keep_label || "保持不动";
    keep.hidden = !!payload.hide_keep;
    const finish = (value) => {
      choiceOpen = false;
      root.hidden = true;
      apply.onclick = null;
      keep.onclick = null;
      cancel.onclick = null;
      document.removeEventListener("keydown", onKey, true);
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    apply.onclick = () => finish("apply");
    keep.onclick = () => finish("keep");
    cancel.onclick = () => finish(null);
    const focus = payload.focus === "apply" ? apply : (payload.hide_keep ? cancel : keep);
    focus.focus();
  });
}

async function postFollow(url, body) {
  const payload = { ...(body || {}), timeline: (body && body.timeline) || "auto" };
  try {
    return await post(url, payload);
  } catch (err) {
    if (err.code !== "timeline_choice") throw err;
    const choice = await askChoice(err.details || {});
    if (!choice) return null;
    return await post(url, { ...payload, timeline: choice });
  }
}

function rememberShotClip(shotId) {
  if (selectedClip && findClip(selectedClip)) return;
  const picture = activeEpisode()?.tracks.find((track) => track.kind === "picture");
  const clip = picture?.clips.find((item) => item.shot_id === shotId);
  if (clip) selectedClip = clip.id;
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
  else toast("", false);
  render();
  watchDerive();
}

async function loadSession() {
  const data = await api("/api/session");
  session = data;
  render();
  watchDerive();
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
  const wrap = document.getElementById("monitor-wrap");
  const maxW = Math.max(160, wrap.clientWidth - 24);
  const maxH = Math.max(120, wrap.clientHeight - 24);
  const ratio = p.settings.width / p.settings.height;
  let frameW = maxW;
  let frameH = frameW / ratio;
  if (frameH > maxH) {
    frameH = maxH;
    frameW = frameH * ratio;
  }
  stage.style.width = `${Math.floor(frameW)}px`;
  stage.style.height = `${Math.floor(frameH)}px`;
  stage.style.maxWidth = "none";
  stage.style.maxHeight = "none";
  stage.style.aspectRatio = `${p.settings.width} / ${p.settings.height}`;
  renderStructure();
  renderMedia();
  renderTimeline();
  renderDerive();
  document.getElementById("timecode").textContent = formatUs(playheadUs);
  syncPreview(playheadUs, { force: !playing });
  if (focusRestore) {
    const target = document.querySelector(`[data-change="${focusRestore.change}"][data-id="${focusRestore.id}"]`);
    focusRestore = null;
    if (target) target.focus();
  }
}

function frameUs() {
  const fps = project()?.settings?.fps || "25/1";
  const [n, d] = fps.split("/").map(Number);
  if (!n) return 40000;
  return Math.max(1, Math.round((1000000 * (d || 1)) / n));
}

function findShot(id) {
  for (const episode of project()?.episodes || []) {
    for (const scene of episode.scenes) {
      const shot = scene.shots.find((item) => item.id === id);
      if (shot) return shot;
    }
  }
  return null;
}

function findClip(id) {
  const episode = activeEpisode();
  if (!episode) return null;
  for (const track of episode.tracks) {
    const clip = track.clips.find((item) => item.id === id);
    if (clip) return { clip, kind: track.kind };
  }
  return null;
}

function versionSpanUs(version, asset) {
  if (!version) return null;
  const inn = version.source_in_us || 0;
  const out = version.source_out_us || asset?.probe?.duration_us;
  if (out == null || out <= inn) return asset?.kind === "image" ? null : null;
  return out - inn;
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
  const active = exp.running || !!exp.error;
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
  const el = document.getElementById("status");
  el.textContent = "空格 / JKL · ←→逐帧 · Q 从这开始 · W 到这结束 · S 分割";
  el.title = "J 倒放，K 暂停，L 播放。连按 J 或 L 加快，最快四倍。Shift+方向键一次十帧。Home 到开头，End 到结尾。Q 把播放头前面的部分剪掉，W 把播放头后面的部分剪掉。[ ] 把头或尾收进一帧，按住 Shift 放出一帧。↑↓ 跳到画面切点。吸附在时间线工具条，按住 Alt 拖动时暂时不对齐。";
}

function formatCheckpoint(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "";
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

function checkpointsHtml() {
  const open = document.querySelector("#checkpoints")?.open;
  const points = [...(session?.checkpoints || [])].reverse();
  let html = `<details id="checkpoints" class="tools-fold" ${open ? "open" : ""}><summary>保存点</summary>`;
  if (!points.length) {
    html += `<p>改过一会儿，或点一次保存，这里会留下可以回去的旧项目。平时不用展开。</p>`;
  } else {
    html += `<p>恢复前会再确认。刚才这份会先留在保存点里。</p>`;
    for (const point of points) {
      html += `<div class="row"><span>${esc(formatCheckpoint(point.saved_at))}</span><button type="button" data-action="restore-checkpoint" data-name="${esc(point.name)}">恢复</button></div>`;
    }
  }
  html += `</details>`;
  return html;
}

function toolsNote() {
  const tools = session?.tools;
  if (!tools) return "";
  const parts = [
    session?.project_dir ? `项目目录 ${session.project_dir}` : "",
    `导出 ${tools.export_video_encoder}+${tools.export_audio_encoder}`,
    tools.preview_video_encoder ? `预览代理 ${tools.preview_video_encoder}` : "预览使用抽帧",
    tools.configuration_has_gpl ? "系统 FFmpeg 带 --enable-gpl，Vedia 只把它当外部程序调用" : "",
    tools.libx264_present ? "检测到 libx264，但默认不用" : "",
    "刷新页面后，这次运行里的撤销还在。",
  ].filter(Boolean);
  return `<details class="tools-fold"><summary>本机工具</summary><p>${esc(parts.join("。"))}</p></details>`;
}

function kindName(kind) {
  return { video: "视频", audio: "音频", image: "图片", subtitle: "字幕" }[kind] || kind;
}
function statusName(status) {
  return { ready: "就绪", pending: "等待", failed: "失败", not_applicable: "不适用" }[status] || status;
}
function sourceName(source) {
  return { local_import: "本地导入", mock: "本地测试", generated: "外部生成" }[source] || source;
}
function stageLabel(stage) {
  return {
    receiving: "正在接收",
    rendering: "正在生成本地测试素材",
    queued: "排队",
    hashing: "正在核对",
    probing: "正在探测",
    thumbnail: "缩略图",
    waveform: "波形",
    strip: "预览条",
    proxy: "预览代理",
    failed: "失败",
    done: "完成",
  }[stage] || stage;
}

function renderDerive() {
  const bar = document.getElementById("derive-bar");
  if (!bar) return;
  const jobs = [];
  if (receiveNote) jobs.push({ key: "receive", text: receiveNote, progress: 0, bad: false });
  for (const job of session?.import_jobs || []) {
    if (job.stage === "done") continue;
    const bad = job.stage === "failed";
    const pct = Math.round((job.progress || 0) * 100);
    const detail = bad ? (job.error || "导入失败") : `${stageLabel(job.stage)} ${pct}%`;
    jobs.push({
      key: `import-${job.id}`,
      text: `${job.name}：${detail}`,
      progress: pct,
      bad,
      kind: "import",
      id: job.id,
    });
  }
  for (const job of session?.derive_jobs || []) {
    if (job.stage === "done") continue;
    const bad = job.stage === "failed";
    const pct = Math.round((job.progress || 0) * 100);
    const detail = bad ? (job.error || "生成失败") : `${stageLabel(job.stage)} ${pct}%`;
    jobs.push({
      key: `derive-${job.asset_id}`,
      text: `${job.name}：${detail}`,
      progress: pct,
      bad,
      kind: "derive",
      id: job.asset_id,
    });
  }
  if (!jobs.length) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  bar.hidden = false;
  bar.innerHTML = jobs.map((job) => `<div class="job-line ${job.bad ? "bad" : ""}">
    <span>${esc(job.text)}</span>
    ${job.bad ? "" : `<span class="fill"><span style="width:${job.progress}%"></span></span>`}
    ${job.bad && job.id ? `<button type="button" data-action="dismiss-job" data-kind="${job.kind}" data-id="${esc(job.id)}">知道了</button>` : ""}
  </div>`).join("");
}

function noteJobs(data) {
  const imports = data?.import_jobs || [];
  for (const job of imports) {
    if (job.stage === "failed" && job.error && !seenFails.has(job.id)) {
      seenFails.add(job.id);
      toast(`${job.name}：${job.error}`, true);
    }
  }
  for (const job of data?.derive_jobs || []) {
    const key = `derive-${job.asset_id}`;
    if (job.stage === "failed" && job.error && !seenFails.has(key)) {
      seenFails.add(key);
      toast(`${job.name}：${job.error}`, true);
    }
  }
  const now = new Set(imports.map((job) => job.id));
  for (const job of session?.import_jobs || []) {
    if (!now.has(job.id) && job.stage !== "failed" && !seenFails.has(`ok-${job.id}`)) {
      seenFails.add(`ok-${job.id}`);
      toast(`${job.name} 已进入素材库`, false);
    }
  }
}

function watchDerive() {
  const jobs = session?.derive_jobs || [];
  const imports = session?.import_jobs || [];
  const pending = (project()?.assets || []).some((asset) =>
    ["thumbnail_status", "waveform_status", "proxy_status"].some((key) => asset.derived[key] === "pending"));
  const active = pending
    || jobs.some((job) => job.stage !== "done" && job.stage !== "failed")
    || imports.some((job) => job.stage !== "done" && job.stage !== "failed");
  if (!active || derivePoll) return;
  const tick = async () => {
    const still = (project()?.assets || []).some((asset) =>
      ["thumbnail_status", "waveform_status", "proxy_status"].some((key) => asset.derived[key] === "pending"))
      || (session?.derive_jobs || []).some((job) => job.stage !== "done" && job.stage !== "failed")
      || (session?.import_jobs || []).some((job) => job.stage !== "done" && job.stage !== "failed");
    if (!still) {
      derivePoll = 0;
      renderDerive();
      return;
    }
    try {
      const data = await api("/api/session");
      noteJobs(data);
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
      if (drag || typing || choiceOpen) {
        if (session) {
          session.derive_jobs = data.derive_jobs || [];
          session.import_jobs = data.import_jobs || [];
          if (data.project?.assets && session.project) session.project.assets = data.project.assets;
        }
        renderDerive();
        if (!drag && !typing && !choiceOpen) renderMedia();
      } else {
        const before = JSON.stringify((session?.project?.assets || []).map((asset) => [asset.id, asset.derived, asset.original_name]));
        const jobsBefore = JSON.stringify([session?.import_jobs, session?.derive_jobs, session?.review]);
        session = data;
        const after = JSON.stringify((data.project?.assets || []).map((asset) => [asset.id, asset.derived, asset.original_name]));
        const jobsAfter = JSON.stringify([data.import_jobs, data.derive_jobs, data.review]);
        if (before !== after || jobsBefore !== jobsAfter) render();
        else renderDerive();
      }
    } catch (err) {
      toast(err.message, true);
    }
    derivePoll = setTimeout(tick, 700);
  };
  derivePoll = setTimeout(tick, 400);
}

function reviewHtml() {
  const items = session?.review || [];
  if (!items.length) return "";
  const blocks = items.filter((item) => item.severity === "block").length;
  const warns = items.length - blocks;
  const was = document.querySelector("#review");
  const opened = was ? was.open : false;
  let summary = "出片检查";
  if (blocks && warns) summary += ` · ${blocks} 处要处理，${warns} 处留意`;
  else if (blocks) summary += ` · ${blocks} 处要处理`;
  else summary += ` · ${warns} 处留意`;
  let html = `<details id="review" class="review" ${opened ? "open" : ""}><summary>${summary}</summary>`;
  for (const item of items) {
    const kind = item.severity === "block" ? "review-block" : "review-warn";
    html += `<div class="review-row"><button type="button" class="jump ${kind}" data-action="jump-review" data-shot="${esc(item.shot_id || "")}" data-clip="${esc(item.clip_id || "")}" data-at="${item.at_us == null ? "" : item.at_us}">${esc(item.message)}</button>${reviewFixes(item)}</div>`;
  }
  html += `</details>`;
  return html;
}

function reviewFixes(item) {
  const shot = esc(item.shot_id || "");
  const asset = esc(item.asset_id || "");
  if (item.code === "no_picture") return `<button type="button" data-action="fix-picture" data-shot="${shot}">选画面</button>`;
  if (item.code === "missing_media" && item.asset_id) return `<button type="button" data-action="fix-file" data-asset="${asset}">重新指定</button>`;
  if (item.code === "not_on_timeline") return `<button type="button" data-action="place-shot" data-shot="${shot}">放到时间线</button>`;
  if (item.code === "dialogue") return `<button type="button" data-action="dialogue-cue" data-id="${shot}">做成字幕</button><button type="button" data-action="fix-voice" data-shot="${shot}">挂配音</button>`;
  if (item.code === "duration") return `<button type="button" data-action="resolve-duration" data-id="${shot}" data-how="shorten_longer">收到一样长</button><button type="button" data-action="resolve-duration" data-id="${shot}" data-how="accept">保持现状</button>`;
  return "";
}

function renderStructure() {
  const p = project();
  const ep = activeEpisode();
  const scroll = document.getElementById("structure").scrollTop;
  let html = `<h2>${esc(p.name)}</h2><div class="path" title="${esc(session.project_dir || "")}">${esc(session.project_dir || "")}</div>`;
  html += `<div class="row"><select data-change="aspect">${["9:16", "16:9", "1:1"].map((a) => `<option ${p.settings.aspect === a ? "selected" : ""}>${a}</option>`).join("")}</select>`;
  html += `<select data-change="fps">${["24/1", "25/1", "30/1", "30000/1001"].map((f) => `<option ${p.settings.fps === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>`;
  html += reviewHtml();
  html += `<div class="row"><button type="button" data-action="add-episode">新建集</button><button type="button" data-action="show-create">新建项目</button></div>`;
  html += `<p class="meta">名称、台词和字幕改完后，点到别处或按回车就会保存。</p>`;
  if (createOpen) {
    html += `<div class="card"><h3>新建项目</h3><p class="meta">当前项目已经写在磁盘上。新建会换成另一个项目，撤销不会带过去。</p>`;
    html += `<input id="create-name" value="未命名短剧" placeholder="项目名称">`;
    html += `<div class="row"><select id="create-aspect"><option>9:16</option><option selected>16:9</option><option>1:1</option></select>`;
    html += `<select id="create-fps"><option>24/1</option><option selected>25/1</option><option>30/1</option><option>30000/1001</option></select></div>`;
    html += `<div class="row"><button type="button" data-action="create-project-2">创建</button><button type="button" data-action="hide-create">取消</button></div></div>`;
  }
  for (const episode of p.episodes) {
    const on = episode.id === ep.id ? "selected" : "";
    html += `<article class="card ${on}">`;
    if (episode.id === ep.id) {
      html += `<input data-change="episode-title" data-id="${episode.id}" value="${esc(episode.title)}" aria-label="集名称">`;
    } else {
      html += `<div class="row"><strong>${esc(episode.title)}</strong><button type="button" data-action="activate-episode" data-id="${episode.id}">作为当前集</button></div>`;
    }
    html += `<button type="button" data-action="add-scene" data-id="${episode.id}">新建场</button>`;
    if (episode.id === ep.id) {
      for (const scene of episode.scenes) {
        html += `<h3>场 ${scene.number}</h3><input data-change="scene-description" data-id="${scene.id}" value="${esc(scene.description)}">`;
        html += `<button type="button" data-action="add-shot" data-id="${scene.id}">在场 ${scene.number} 新建镜头</button>`;
        for (const shot of scene.shots) {
          html += renderShot(shot);
        }
      }
      html += renderCues(episode);
    }
    html += `</article>`;
  }
  html += `<label>打开其他项目 <input id="open-path-2" placeholder="项目目录"></label><button type="button" data-action="open-project-2">打开</button>`;
  html += checkpointsHtml();
  html += toolsNote();
  document.getElementById("structure").innerHTML = html;
  document.getElementById("structure").scrollTop = scroll;
}

function versionChips(shot, slot, withDelete) {
  const data = shot.slots[slot];
  if (!data.versions.length) return "";
  const slotName = slot === "picture" ? "画面" : slot === "voice" ? "配音" : "原声";
  let html = `<div class="versions" aria-label="${slotName}版本">`;
  for (const version of data.versions) {
    const asset = project().assets.find((item) => item.id === version.asset_id);
    const current = data.current_version_id === version.id;
    const comparing = compare && compare.shotId === shot.id && compare.slot === slot && compare.versionId === version.id;
    const thumb = slot === "picture" && asset?.derived.thumbnail_status === "ready" ? `/api/derived/${asset.id}/thumb` : "";
    const span = versionSpanUs(version, asset);
    const dur = span ? `${usToSec(span)}s` : (asset?.kind === "image" ? "静帧" : "");
    const file = asset ? asset.original_name : "";
    html += `<button type="button" class="chip ${current ? "current" : ""} ${comparing ? "comparing" : ""}" data-action="compare-version" data-shot="${shot.id}" data-slot="${slot}" data-version="${version.id}" title="${esc(file)}">${thumb ? `<img src="${thumb}" alt="">` : ""}${esc(version.label)}${current ? " 当前" : ""} ${esc(dur)}</button>`;
    if (withDelete) {
      html += `<button type="button" data-action="delete-version" data-shot="${shot.id}" data-slot="${slot}" data-version="${version.id}" title="删除${esc(version.label)}">删除</button>`;
    }
  }
  html += `</div>`;
  return html;
}

function renderShot(shot) {
  const timing = session.shot_timings?.[shot.id];
  const selected = shot.id === selectedShot ? "selected" : "";
  const needs = timing?.status === "needs_confirm" || shot.duration_status === "needs_confirm";
  let html = `<div class="card ${selected}" data-shot-id="${shot.id}">`;
  if (shot.id !== selectedShot) {
    html += `<div class="row"><strong>${esc(shot.title)}</strong>`;
    if (needs) html += `<span class="badge">时长待确认</span>`;
    else if ((shot.duration_warning || timing?.warning || "").includes("已确认")) html += `<span class="badge quiet">已确认</span>`;
    html += `</div>`;
  } else {
    html += `<div class="row">`;
    if (needs) html += `<span class="badge">时长待确认</span>`;
    else if ((shot.duration_warning || timing?.warning || "").includes("已确认")) html += `<span class="badge quiet">已确认</span>`;
    html += `</div><input data-change="shot-title" data-id="${shot.id}" value="${esc(shot.title)}" aria-label="镜头名称">`;
  }
  html += `<div class="row"><button type="button" data-action="move-shot" data-id="${shot.id}" data-dir="-1">上移</button><button type="button" data-action="move-shot" data-id="${shot.id}" data-dir="1">下移</button></div>`;
  html += `<div class="meta">装配时长 ${timing ? usToSec(timing.duration_us) : "?"} 秒</div>`;
  html += versionChips(shot, "picture", shot.id === selectedShot);
  html += versionChips(shot, "voice", shot.id === selectedShot);
  if (shot.duration_warning || timing?.warning) html += `<div class="warn">${esc(shot.duration_warning || timing.warning)}</div>`;
  if (needs) {
    html += `<div class="row"><button type="button" data-action="resolve-duration" data-id="${shot.id}" data-how="shorten_longer" title="把较长的收到和另一条一样长。如果这一镜被手动剪过，会先问你。">收到一样长</button><button type="button" data-action="resolve-duration" data-id="${shot.id}" data-how="accept" title="保持现在的时长。时间线如果已经对上，就只做个记号">保持现状</button></div>`;
  }
  if (shot.id === selectedShot) {
    html += `<textarea data-change="shot-description" data-id="${shot.id}" placeholder="画面描述">${esc(shot.picture_description)}</textarea>`;
    html += `<textarea data-change="shot-dialogue" data-id="${shot.id}" placeholder="台词或旁白">${esc(shot.dialogue_text)}</textarea>`;
    html += `<select data-change="audio-mode" data-id="${shot.id}">${[["narration", "旁白"], ["original", "原声"], ["mixed", "混合"]].map(([v, n]) => `<option value="${v}" ${shot.audio_mode === v ? "selected" : ""}>${n}</option>`).join("")}</select>`;
    html += `<label><input type="checkbox" data-change="lock-duration" data-id="${shot.id}" ${shot.duration_locked ? "checked" : ""}> 锁定时长</label>`;
    if (shot.duration_locked) {
      html += `<input data-change="manual-duration" data-id="${shot.id}" type="number" min="0.1" step="0.1" value="${usToSec(shot.manual_duration_us || timing?.duration_us || 3000000)}">`;
    }
    html += `<div class="row"><button type="button" data-action="delete-shot" data-id="${shot.id}">删除镜头</button><button type="button" data-action="dialogue-cue" data-id="${shot.id}">台词做成字幕</button></div>`;
    html += `<div class="row"><select id="use-slot" aria-label="用到哪个槽"><option value="picture">画面</option><option value="voice">配音</option><option value="original">原声</option></select><button type="button" data-action="add-version-picked" data-shot="${shot.id}">把选中素材用作这个槽</button></div>`;
    if (!shot.slots.original.versions.length) html += `<div class="meta">原声还没有版本。点上面的小图可以比较画面和配音。</div>`;
  }
  html += `</div>`;
  return html;
}

function renderCues(episode) {
  let html = `<h3>字幕轨</h3><button type="button" data-action="add-cue">在播放头添加字幕</button>`;
  for (const cue of episode.subtitles) {
    html += `<div class="card"><input data-change="cue-text" data-id="${cue.id}" title="字幕文本" value="${esc(cue.text)}"><div class="row"><label>开始秒<input data-change="cue-start" data-id="${cue.id}" type="number" step="0.1" value="${usToSec(cue.start_us)}"></label><label>结束秒<input data-change="cue-end" data-id="${cue.id}" type="number" step="0.1" value="${usToSec(cue.end_us)}"></label><button type="button" data-action="delete-cue" data-id="${cue.id}">删除</button></div></div>`;
  }
  return html;
}

function renderMedia() {
  document.getElementById("place-buttons").innerHTML = `<div class="place-primary"><button type="button" data-action="place" data-track="picture">放到画面轨</button><button type="button" data-action="add-version-toolbar" data-slot="picture">用作这一镜的画面</button></div><details class="place-more"><summary>其他轨道和槽位</summary><div class="row"><button type="button" data-action="place" data-track="voice">配音轨</button><button type="button" data-action="place" data-track="original">原声轨</button><button type="button" data-action="place" data-track="sound_effect">音效轨</button><button type="button" data-action="place" data-track="music">音乐轨</button></div><div class="row"><button type="button" data-action="add-version-toolbar" data-slot="voice">用作配音</button><button type="button" data-action="add-version-toolbar" data-slot="original">用作原声</button></div></details>`;
  const assets = project().assets;
  const incoming = (session.import_jobs || []).filter((job) => job.stage !== "done").map((job) => {
    const bad = job.stage === "failed";
    return `<article class="asset ${bad ? "bad" : ""}"><div class="meta">${esc(stageLabel(job.stage))}</div><div><strong>${esc(job.name)}</strong><div class="meta">${esc(bad ? (job.error || "导入失败") : stageLabel(job.stage))}</div></div></article>`;
  }).join("");
  document.getElementById("media-list").innerHTML = incoming + assets.map((asset) => {
    const probe = asset.probe || {};
    const thumb = asset.derived.thumbnail_status === "ready" ? `/api/derived/${asset.id}/thumb` : "";
    const selected = asset.id === selectedAsset ? "selected" : "";
    const dur = probe.duration_us ? `${usToSec(probe.duration_us)} 秒` : (asset.kind === "image" ? "图片" : kindName(asset.kind));
    const size = probe.display_width ? `${probe.display_width}×${probe.display_height}` : "";
    const job = (session.derive_jobs || []).find((item) => item.asset_id === asset.id && item.stage !== "done");
    const pending = ["thumbnail_status", "waveform_status", "proxy_status"].some((key) => asset.derived[key] === "pending");
    const problems = [asset.derived.thumbnail_error, asset.derived.waveform_error, asset.derived.proxy_error].filter(Boolean);
    const stage = job
      ? `${stageLabel(job.stage)} ${Math.round((job.progress || 0) * 100)}%${job.error ? ` · ${job.error}` : ""}`
      : (problems[0] || (pending ? "等待后台生成" : `代理 ${statusName(asset.derived.proxy_status)} · 波形 ${statusName(asset.derived.waveform_status)}`));
    const width = job ? Math.round((job.progress || 0) * 100) : 0;
    return `<article class="asset ${selected}" draggable="true" data-asset-id="${asset.id}">
      ${thumb ? `<img src="${thumb}" alt="">` : `<div class="meta">${esc(kindName(asset.kind))}</div>`}
      <div><strong>${esc(asset.original_name)}</strong>
      <div class="meta">${esc(kindName(asset.kind))} · ${esc(dur)} ${esc(size)} · ${esc(sourceName(asset.source))}</div>
      <div class="meta">${esc(stage)}</div>
      ${job ? `<div class="bar"><span style="width:${width}%"></span></div>` : ""}
      </div></article>`;
  }).join("") || `<p class="hint">把文件拖到这里，或使用上面的文件选择。也可以生成本地测试素材。</p>`;
}

function renderTimeline() {
  const ep = activeEpisode();
  const scroll = document.querySelector("#timeline .tl-scroll")?.scrollLeft || 0;
  const end = timelineEnd();
  const width = Math.max(900, (end / 1e6) * pxPerSec + 240);
  const found = selectedClip ? findClip(selectedClip) : null;
  const clip = found?.clip;
  const frameStep = (frameUs() / 1e6).toFixed(3);
  let html = `<div class="tl-tools">`;
  html += `<div class="tl-group"><button type="button" data-action="split-clip">分割</button>`;
  html += `<button type="button" data-action="delete-clip" ${clip ? "" : "disabled"}>删除</button>`;
  html += `<button type="button" data-action="move-clip" data-dir="-1" ${clip ? "" : "disabled"}>前移</button>`;
  html += `<button type="button" data-action="move-clip" data-dir="1" ${clip ? "" : "disabled"}>后移</button></div>`;
  html += `<div class="tl-group"><label>入点<input data-change="clip-in" data-id="${clip ? clip.id : ""}" type="number" min="0" step="${frameStep}" ${clip ? "" : "disabled"} value="${clip ? usToSec(clip.source_in_us) : ""}"></label>`;
  html += `<label>出点<input data-change="clip-out" data-id="${clip ? clip.id : ""}" type="number" min="0" step="${frameStep}" ${clip ? "" : "disabled"} value="${clip ? usToSec(clip.source_out_us) : ""}"></label></div>`;
  if (!clip) html += `<span class="meta">先选中一段</span>`;
  html += `<label class="snap-toggle" title="靠近画面切点、片段边缘或播放头时对齐。按住 Alt 暂时关掉。"><input id="snap-toggle" type="checkbox" ${snapEnabled ? "checked" : ""}> 吸附</label>`;
  html += `</div><div class="tl-body"><div class="tl-labels"><div class="ruler-spacer"></div>`;
  for (const [kind, label] of TRACKS) {
    const track = ep.tracks.find((item) => item.kind === kind);
    html += `<div class="lane-label">${label} <button type="button" data-action="mute" data-track="${kind}">${track?.muted ? "取消静音" : "静音"}</button></div>`;
  }
  const cueLanes = layoutCues(ep.subtitles || []);
  const cueRows = Math.max(1, cueLanes.reduce((max, lane) => Math.max(max, lane + 1), 1));
  html += `<div class="lane-label" style="height:${cueRows * 48}px">字幕</div></div>`;
  html += `<div class="tl-scroll" id="tl-scroll"><div class="tl-inner" style="width:${width}px">`;
  html += `<div class="ruler" data-lane="1">${ticks(width)}</div>`;
  for (const [kind] of TRACKS) {
    const track = ep.tracks.find((item) => item.kind === kind);
    html += `<div class="lane" data-track="${kind}" data-lane="1">`;
    for (const item of track?.clips || []) html += clipHtml(item, kind);
    html += `</div>`;
  }
  html += `<div class="lane" data-lane="1" style="height:${cueRows * 48}px">`;
  ep.subtitles.forEach((cue, index) => {
    const left = (cue.start_us / 1e6) * pxPerSec;
    const w = Math.max(8, ((cue.end_us - cue.start_us) / 1e6) * pxPerSec);
    const top = 8 + (cueLanes[index] || 0) * 36;
    html += `<div class="clip kind-subtitle ${cue.id === selectedCue ? "selected" : ""}" data-cue-id="${cue.id}" style="left:${left}px;width:${w}px;top:${top}px">${esc(cue.text)}</div>`;
  });
  html += `</div><div class="playhead" style="left:${(playheadUs / 1e6) * pxPerSec}px"></div><div class="snap-guide" hidden><span>对齐</span></div></div></div></div>`;
  document.getElementById("timeline").innerHTML = html;
  const scroller = document.getElementById("tl-scroll");
  if (scroller) scroller.scrollLeft = scroll;
}

function layoutCues(cues) {
  const lanes = [];
  cues.forEach((cue, index) => {
    let lane = 0;
    while (cues.slice(0, index).some((other, otherIndex) => lanes[otherIndex] === lane && cue.start_us < other.end_us - 1000 && other.start_us < cue.end_us - 1000)) {
      lane += 1;
    }
    lanes.push(lane);
  });
  return lanes;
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
  const at = (clip.timeline_start_us / 1e6).toFixed(1);
  const link = clip.sync_picture_clip_id ? " · 跟随" : "";
  return `<div class="clip kind-${kind} ${clip.id === selectedClip ? "selected" : ""}" data-clip-id="${clip.id}" style="left:${left}px;width:${w}px;${wave}"><span class="handle left" data-edge="in"></span>${esc(clip.label)} · ${at}s${link}${clip.hold_last_frame ? " · 末帧" : ""}<span class="handle right" data-edge="out"></span></div>`;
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

function pictureSpan(shotId) {
  const clips = (activeEpisode()?.tracks.find((track) => track.kind === "picture")?.clips || [])
    .filter((clip) => clip.enabled && clip.shot_id === shotId);
  if (!clips.length) return null;
  const start = Math.min(...clips.map((clip) => clip.timeline_start_us));
  const end = Math.max(...clips.map((clip) => clip.timeline_start_us + clip.timeline_duration_us));
  if (end <= start) return null;
  return { start, end };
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

function playableUrl(asset, opts = {}) {
  if (!asset || asset.kind !== "video" || frameFallback.has(asset.id)) return null;
  if (asset.derived.proxy_status === "ready") return `/api/derived/${asset.id}/proxy`;
  if ((opts.scrub || opts.precise) && (asset.derived.strip_count || 0) > 0) return null;
  const ext = (asset.original_name.split(".").pop() || "").toLowerCase();
  if (!nativeFallback.has(asset.id) && ["mp4", "webm", "mov", "m4v"].includes(ext)) return `/api/media/${asset.id}`;
  return null;
}

function stripUrl(asset, sourceUs) {
  const count = asset?.derived?.strip_count || 0;
  const step = asset?.derived?.strip_step_us || 0;
  if (!count || !step) return null;
  const index = Math.max(0, Math.min(count - 1, Math.floor(sourceUs / step)));
  return `/api/strip/${asset.id}/${index}`;
}

function deck() {
  return [document.getElementById("preview-video"), document.getElementById("preview-video-b")];
}

function activeVideo() {
  return deck()[shownSlot] || deck()[0];
}

function pauseVideos() {
  for (const video of deck()) video.pause();
}

function showVideoEl(video) {
  const els = deck();
  shownSlot = Math.max(0, els.indexOf(video));
  for (const el of els) {
    const on = el === video;
    el.style.display = on ? "block" : "none";
    if (!on) el.pause();
  }
  document.getElementById("preview-image").style.display = "none";
}

function seekVideo(video, seconds, scrub) {
  seconds = Math.max(0, seconds);
  video._seek = { seconds, scrub: !!scrub };
  if (video._seekRaf) return;
  const apply = () => {
    const want = video._seek;
    if (!want) return;
    if (video.readyState < 1) {
      video.addEventListener("loadedmetadata", apply, { once: true });
      return;
    }
    if (Math.abs(video.currentTime - want.seconds) < 0.04) return;
    if (want.scrub && typeof video.fastSeek === "function") video.fastSeek(want.seconds);
    else video.currentTime = want.seconds;
  };
  video._seekRaf = requestAnimationFrame(() => {
    video._seekRaf = 0;
    apply();
  });
}

function claimVideo(url, key) {
  const els = deck();
  const ready = els.find((video) => video.dataset.srcUrl === url && video.dataset.clipKey === key);
  if (ready) return ready;
  const host = els[1 - shownSlot] || els[0];
  host.dataset.srcUrl = url;
  host.dataset.clipKey = key;
  host.preload = "auto";
  host.src = url;
  return host;
}

function sortedPictures() {
  return (activeEpisode()?.tracks.find((track) => track.kind === "picture")?.clips || [])
    .filter((clip) => clip.enabled)
    .slice()
    .sort((a, b) => a.timeline_start_us - b.timeline_start_us);
}

function primeClip(clip) {
  if (!clip?.asset_id || clip.generated === "black") return;
  const asset = project().assets.find((item) => item.id === clip.asset_id);
  const url = playableUrl(asset);
  if (!url) return;
  const key = `${clip.id}:${url}`;
  const host = deck().find((video) => video.dataset.clipKey === key && video.dataset.srcUrl === url) || deck()[1 - shownSlot];
  if (!host || host === activeVideo()) return;
  const target = Math.max(0, (clip.source_in_us || 0) / 1e6);
  const seek = () => {
    if (host.dataset.clipKey !== key) return;
    if (Math.abs(host.currentTime - target) > 0.05) host.currentTime = target;
  };
  if (host.dataset.srcUrl !== url || host.dataset.clipKey !== key) {
    host.dataset.srcUrl = url;
    host.dataset.clipKey = key;
    host.preload = "auto";
    host.src = url;
    host.addEventListener("loadedmetadata", seek, { once: true });
  } else if (host.readyState >= 1) seek();
  else host.addEventListener("loadedmetadata", seek, { once: true });
}

function primeNeighbor(us) {
  const clips = sortedPictures();
  const index = clips.findIndex((clip) => us >= clip.timeline_start_us && us < clip.timeline_start_us + clip.timeline_duration_us);
  if (index < 0) return;
  const clip = clips[index];
  const into = us - clip.timeline_start_us;
  const nearEnd = clip.timeline_duration_us - into < 500000;
  const nearStart = into < 250000;
  const next = nearStart && !nearEnd ? clips[index - 1] : clips[index + 1];
  if (next) primeClip(next);
}

function prefetchAudio(us) {
  const episode = activeEpisode();
  if (!episode) return;
  for (const track of episode.tracks) {
    if (!["voice", "original", "sound_effect", "music"].includes(track.kind) || track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.asset_id || !clip.enabled) continue;
      const lead = clip.timeline_start_us - us;
      if (lead <= 0 || lead > 600000) continue;
      let el = audioEls.get(clip.id);
      if (!el) {
        el = new Audio(`/api/media/${clip.asset_id}`);
        el.preload = "auto";
        audioEls.set(clip.id, el);
      }
      const at = Math.max(0, clip.source_in_us / 1e6);
      if (el.paused && Math.abs(el.currentTime - at) > 0.2) el.currentTime = at;
    }
  }
}

function stillKey(assetId, timelineUs) {
  return `${assetId}:${Math.floor(Math.max(0, timelineUs) / 200000) * 200000}`;
}

function nearestStill(assetId, timelineUs) {
  let best = "";
  let bestDist = Infinity;
  const prefix = `${assetId}:`;
  for (const [key, src] of stillCache) {
    if (!key.startsWith(prefix)) continue;
    const at = Number(key.slice(prefix.length));
    const dist = Math.abs(at - timelineUs);
    if (dist < bestDist) {
      bestDist = dist;
      best = src;
    }
  }
  return best;
}

function noteScrubAsset(asset) {
  if (!asset || asset.kind !== "video") return;
  if (asset.derived?.proxy_status === "ready") return;
  if (focusSent === asset.id) return;
  focusSent = asset.id;
  api("/api/derive/focus", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ asset_id: asset.id }),
  }).catch(() => { focusSent = ""; });
}

function rememberStill(key, src) {
  stillCache.delete(key);
  stillCache.set(key, src);
  while (stillCache.size > 36) stillCache.delete(stillCache.keys().next().value);
}

function scheduleScrubStill(timelineUs, assetId) {
  const quant = Math.floor(Math.max(0, timelineUs) / 200000) * 200000;
  const key = stillKey(assetId, quant);
  if (stillCache.has(key)) return;
  clearTimeout(scrubTimer);
  scrubTimer = setTimeout(() => loadScrubStill(quant, assetId, true), 40);
}

function loadScrubStill(quant, assetId, follow) {
  const key = stillKey(assetId, quant);
  if (stillCache.has(key) || frameBusy) return;
  frameBusy = true;
  const req = new Image();
  const src = `/api/preview/frame?us=${quant}`;
  req.onload = () => {
    frameBusy = false;
    rememberStill(key, src);
    const img = document.getElementById("preview-image");
    const nearest = nearestStill(assetId, playheadUs);
    if (follow && !compare && !previewOverride && nearest && img.style.display !== "none") {
      img.src = nearest;
    }
    const neighbor = quant + scrubDir * 200000;
    if (follow && neighbor >= 0 && !stillCache.has(stillKey(assetId, neighbor))) loadScrubStill(neighbor, assetId, false);
  };
  req.onerror = () => { frameBusy = false; };
  req.src = src;
}

function requestPreciseFrame(us) {
  frameQueued = Math.max(0, us);
  if (frameBusy) return;
  frameBusy = true;
  const want = frameQueued;
  const img = document.getElementById("preview-image");
  const req = new Image();
  req.onload = () => {
    if (!compare && !previewOverride) img.src = req.src;
    img.style.display = "block";
    frameBusy = false;
    const clip = pictureAt(want);
    if (clip?.asset_id) rememberStill(stillKey(clip.asset_id, want), req.src);
    if (frameQueued != null && Math.abs(frameQueued - want) > 120000) requestPreciseFrame(frameQueued);
  };
  req.onerror = () => { frameBusy = false; };
  req.src = `/api/preview/frame?us=${Math.floor(want / 100000) * 100000}`;
}

function showAssetFrame(asset, sourceUs, opts = {}) {
  const img = document.getElementById("preview-image");
  sourceUs = Math.max(0, sourceUs);
  if (!asset) {
    pauseVideos();
    for (const video of deck()) video.style.display = "none";
    img.style.display = "none";
    return;
  }
  if (asset.kind === "image") {
    pauseVideos();
    for (const video of deck()) video.style.display = "none";
    img.src = `/api/media/${asset.id}`;
    img.style.display = "block";
    return;
  }
  noteScrubAsset(asset);
  const url = playableUrl(asset, { scrub: !!opts.scrub, precise: !!opts.precise });
  if (url && !opts.forceFrame) {
    const key = `${opts.clipId || asset.id}:${url}`;
    const video = claimVideo(url, key);
    const driving = playing && !opts.scrub && !opts.force && video.dataset.clipKey === key && !video.paused && video.style.display !== "none";
    if (!driving) seekVideo(video, sourceUs / 1e6, opts.scrub || opts.force);
    showVideoEl(video);
    if (video.readyState < 2) {
      const pendingStrip = stripUrl(asset, sourceUs);
      const thumb = asset.derived.thumbnail_status === "ready" ? `/api/derived/${asset.id}/thumb` : "";
      const next = pendingStrip || thumb;
      if (next) {
        if (!img.getAttribute("src") && thumb) img.src = thumb;
        img.style.display = "block";
        const paint = new Image();
        paint.onload = () => {
          if (video.readyState < 2) {
            img.src = paint.src;
            img.style.display = "block";
          }
        };
        paint.src = next;
        const reveal = () => {
          if (video.readyState >= 2 && video.style.display !== "none") img.style.display = "none";
        };
        video.addEventListener("loadeddata", reveal, { once: true });
        video.addEventListener("seeked", reveal, { once: true });
      }
    }
    if (playing && !compare && !previewOverride && !opts.scrub && video.paused) video.play().catch(() => {});
    if (!playing || opts.scrub) video.pause();
    if (opts.timelineUs != null) primeNeighbor(opts.timelineUs);
    return;
  }
  pauseVideos();
  for (const video of deck()) video.style.display = "none";
  const strip = stripUrl(asset, sourceUs);
  const thumb = asset.derived.thumbnail_status === "ready" ? `/api/derived/${asset.id}/thumb` : "";
  const cached = opts.timelineUs != null ? stillCache.get(stillKey(asset.id, opts.timelineUs)) : "";
  if (opts.scrub) {
    const near = opts.timelineUs != null ? nearestStill(asset.id, opts.timelineUs) : "";
    const next = strip || near || cached || thumb;
    if (next) {
      img.style.display = "block";
      if (!img.getAttribute("src") && (thumb || near)) img.src = thumb || near;
      const paint = new Image();
      paint.onload = () => {
        if (!compare) {
          img.src = paint.src;
          img.style.display = "block";
        }
      };
      paint.src = next;
    }
    if (!strip && opts.timelineUs != null) scheduleScrubStill(opts.timelineUs, asset.id);
    return;
  }
  if (strip && !opts.precise) {
    img.src = strip;
    img.style.display = "block";
    return;
  }
  if (opts.precise || !strip) {
    const now = performance.now();
    if (cached && !opts.precise) img.src = cached;
    if (!playing || now - lastPreciseAt > 700) {
      lastPreciseAt = now;
      requestPreciseFrame(opts.timelineUs ?? sourceUs);
    } else if (strip || cached || thumb) {
      img.src = strip || cached || thumb;
    }
    img.style.display = "block";
  }
}

function stopCompareAudio() {
  if (compareAudio) {
    compareAudio.pause();
    compareAudio.src = "";
    compareAudio = null;
  }
}

function showCompare() {
  const shot = findShot(compare.shotId);
  const slot = shot?.slots?.[compare.slot];
  const version = slot?.versions?.find((item) => item.id === compare.versionId);
  const asset = project().assets.find((item) => item.id === version?.asset_id);
  const bar = document.getElementById("compare-bar");
  const currentVersion = slot?.current_version_id === version?.id;
  const key = `${compare.shotId}:${compare.slot}:${compare.versionId}:${currentVersion}`;
  if (bar.dataset.key !== key) {
    bar.dataset.key = key;
    const current = currentVersion;
    const kind = compare.slot === "voice" ? "配音" : compare.slot === "original" ? "原声" : "画面";
    const placed = pictureSpan(compare.shotId);
    const follow = placed ? "用作当前版本后，时间线上的这一镜会跟着换。" : "时间线上还没有这一镜，用作当前版本只改镜头。";
    bar.innerHTML = `<span>正在比较${kind} ${esc(version?.label || "")}${current ? "（当前版本）" : ""}。${follow}</span><button type="button" data-action="use-compared">用作当前版本</button><button type="button" data-action="clear-compare">返回时间线</button>`;
  }
  bar.hidden = false;
  if (!asset || !version) return;
  if (compare.slot === "voice" || compare.slot === "original") {
    const url = `/api/media/${asset.id}`;
    if (!compareAudio || compareAudio.dataset.url !== url) {
      stopCompareAudio();
      compareAudio = new Audio(url);
      compareAudio.dataset.url = url;
      compareAudio.currentTime = Math.max(0, (version.source_in_us || 0) / 1e6);
      compareAudio.play().catch(() => {});
    }
    document.getElementById("preview-subs").textContent = "正在听这条声音，可和另一条版本来回点选";
    return;
  }
  showAssetFrame(asset, version.source_in_us || 0, { scrub: true, clipId: `compare-${version.id}` });
}

function syncPreview(us, opts = {}) {
  const bar = document.getElementById("compare-bar");
  if (compare && !opts.ignoreCompare) {
    updateSubs(us);
    showCompare();
    return;
  }
  if (bar) {
    bar.hidden = true;
    bar.dataset.key = "";
  }
  updateSubs(us);
  if (previewOverride) {
    const asset = project().assets.find((item) => item.id === previewOverride.assetId);
    showAssetFrame(asset, previewOverride.sourceUs, { scrub: true, clipId: `trim-${previewOverride.assetId}` });
    return;
  }
  const img = document.getElementById("preview-image");
  const clip = pictureAt(us);
  if (!clip || clip.generated === "black" || !clip.asset_id) {
    pauseVideos();
    for (const video of deck()) video.style.display = "none";
    img.style.display = "none";
    return;
  }
  const asset = project().assets.find((item) => item.id === clip.asset_id);
  const into = us - clip.timeline_start_us;
  let sourceUs = clip.source_in_us + into;
  const hold = clip.hold_last_frame && sourceUs >= clip.source_out_us - 1000;
  if (sourceUs > clip.source_out_us) sourceUs = Math.max(clip.source_in_us, clip.source_out_us - 1000);
  if (hold) {
    showAssetFrame(asset, sourceUs, { scrub: true, clipId: clip.id, force: opts.force, timelineUs: us });
    return;
  }
  showAssetFrame(asset, sourceUs, {
    scrub: opts.scrub,
    force: opts.force,
    precise: opts.precise || opts.forceFrame,
    forceFrame: opts.forceFrame,
    clipId: clip.id,
    timelineUs: us,
  });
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
      const rate = Math.max(1, shuttle || 1);
      if (el.playbackRate !== rate) el.playbackRate = rate;
      if (Math.abs(el.currentTime - local) > 0.35) el.currentTime = Math.max(0, local);
      if (play && shuttle > 0 && el.paused) el.play().catch(() => {});
      if (shuttle < 0) el.pause();
    }
  }
  for (const [id, el] of audioEls) if (!active.has(id)) el.pause();
}

function revealPlayhead() {
  const scroller = document.getElementById("tl-scroll");
  if (!scroller) return;
  const x = (playheadUs / 1e6) * pxPerSec;
  const margin = 72;
  const left = scroller.scrollLeft;
  const right = left + scroller.clientWidth;
  if (x < left + margin) scroller.scrollLeft = Math.max(0, x - margin);
  else if (x > right - margin) scroller.scrollLeft = Math.max(0, x - scroller.clientWidth + margin);
}

function setPlayhead(us, opts) {
  us = Math.max(0, Math.round(us));
  if (opts?.scrub) scrubDir = us >= playheadUs ? 1 : -1;
  playheadUs = us;
  const head = document.querySelector(".playhead");
  if (head) head.style.left = `${(playheadUs / 1e6) * pxPerSec}px`;
  document.getElementById("timecode").textContent = formatUs(playheadUs);
  syncPreview(playheadUs, opts || {});
  if (playing && shuttle > 0) syncAudio(playheadUs, true);
  if (!opts?.scrub || opts?.follow) revealPlayhead();
}

function togglePlay() {
  if (playing) setShuttle(0);
  else setShuttle(1);
}

function tick(now) {
  if (!playing) return;
  const dt = Math.min(80, Math.max(0, now - lastTick));
  lastTick = now;
  if (shuttle < 0) {
    const next = playheadUs + dt * 1000 * shuttle;
    if (next <= 0) {
      setPlayhead(0, { scrub: true, follow: true, force: true });
      setShuttle(0);
      return;
    }
    setPlayhead(next, { scrub: true, follow: true });
    playTimer = requestAnimationFrame(tick);
    return;
  }
  const speed = Math.max(1, shuttle || 1);
  for (const video of deck()) {
    if (video.playbackRate !== speed) video.playbackRate = speed;
  }
  prefetchAudio(playheadUs);
  const video = activeVideo();
  const clip = pictureAt(playheadUs);
  const videoKey = video.dataset.clipKey || "";
  if (video.style.display !== "none" && clip && videoKey.startsWith(`${clip.id}:`) && !video.paused && video.readyState >= 2 && !clip.hold_last_frame) {
    const rel = video.currentTime * 1e6 - clip.source_in_us;
    const next = clip.timeline_start_us + rel;
    const remain = clip.source_out_us - video.currentTime * 1e6;
    if (remain < 1000000) primeNeighbor(playheadUs + 800000);
    if (remain <= 40000) {
      const clips = sortedPictures();
      const index = clips.findIndex((item) => item.id === clip.id);
      const upcoming = clips[index + 1];
      const asset = upcoming && project().assets.find((item) => item.id === upcoming.asset_id);
      const url = asset && playableUrl(asset);
      const primed = url && deck().find((item) => item.dataset.clipKey === `${upcoming.id}:${url}` && item.readyState >= 2);
      if (primed) {
        const at = Math.max(0, upcoming.source_in_us / 1e6);
        if (Math.abs(primed.currentTime - at) > 0.08) primed.currentTime = at;
        if (primed.paused) primed.play().catch(() => {});
        showVideoEl(primed);
        setPlayhead(upcoming.timeline_start_us, {});
      } else {
        setPlayhead(clip.timeline_start_us + clip.timeline_duration_us + 1000, { force: true });
      }
    } else {
      setPlayhead(next, {});
    }
  } else if (video.style.display !== "none" && clip && videoKey.startsWith(`${clip.id}:`) && clip.hold_last_frame) {
    const sourceNow = clip.source_in_us + (playheadUs - clip.timeline_start_us);
    if (sourceNow >= clip.source_out_us - 30000) {
      video.pause();
      const end = clip.timeline_start_us + clip.timeline_duration_us;
      if (end - playheadUs < 1000000) primeNeighbor(playheadUs + 800000);
      if (playheadUs + dt * 1000 * speed >= end) setPlayhead(end + 1000, { force: true });
      else setPlayhead(playheadUs + dt * 1000 * speed, { scrub: true, follow: true });
    } else if (!video.paused && video.readyState >= 2) {
      const rel = video.currentTime * 1e6 - clip.source_in_us;
      setPlayhead(clip.timeline_start_us + rel, {});
    } else {
      setPlayhead(playheadUs + dt * 1000 * speed, {});
    }
  } else {
    const next = playheadUs + dt * 1000 * speed;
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

function upload(files) {
  const body = new FormData();
  const names = [];
  for (const file of files) {
    body.append("file", file, file.name);
    names.push(file.name);
  }
  receiveNote = names.length > 1 ? `正在接收 ${names.length} 个文件` : `正在接收 ${names[0] || "文件"}`;
  renderDerive();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        receiveNote = `正在接收 ${Math.round((event.loaded / event.total) * 100)}%`;
      }
      renderDerive();
    };
    xhr.onload = () => {
      receiveNote = "";
      let data = null;
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { data = { error: xhr.responseText }; }
      if (xhr.status < 200 || xhr.status >= 300) {
        const err = new Error((data && data.error) || "导入失败");
        err.code = data && data.code;
        reject(err);
        return;
      }
      applySession(data);
      watchDerive();
      resolve(data);
    };
    xhr.onerror = () => {
      receiveNote = "";
      renderDerive();
      reject(new Error("上传没有完成，编辑器还可以继续用。"));
    };
    xhr.open("POST", "/api/import");
    xhr.send(body);
  });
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
  focusRestore = { change: el.dataset.change, id: el.dataset.id || "" };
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
      case "clip-in":
      case "clip-out": {
        const found = findClip(id);
        if (!found) break;
        const clip = found.clip;
        const inn = el.dataset.change === "clip-in" ? secToUs(el.value) : clip.source_in_us;
        const out = el.dataset.change === "clip-out" ? secToUs(el.value) : clip.source_out_us;
        const data = await postFollow("/api/clips/update", { clip_id: id, source_in_us: inn, source_out_us: out });
        if (!data) render();
        break;
      }
      default: break;
    }
  } catch (err) {
    focusRestore = null;
    toast(err.message, true);
    render();
  }
});

async function handleAction(el) {
  const action = el.dataset.action;
  if (action === "show-create") { createOpen = true; render(); return; }
  if (action === "hide-create") { createOpen = false; render(); return; }
  if (action === "create-project-2") {
    await post("/api/projects", {
      name: document.getElementById("create-name").value,
      parent_dir: session?.suggested_parent || "",
      aspect: document.getElementById("create-aspect").value,
      fps: document.getElementById("create-fps").value,
    });
    createOpen = false;
    return;
  }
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
  if (action === "restore-checkpoint") {
    const choice = await askChoice({
      summary: "恢复到这个保存点？",
      changes: ["当前剪辑会换成那时的内容。", "恢复前会先把现在这份留在保存点里。"],
      apply_label: "恢复",
      hide_keep: true,
    });
    if (choice !== "apply") return;
    await post("/api/projects/restore", { name: el.dataset.name });
    return;
  }
  if (action === "assemble") {
    const ep = activeEpisode();
    const busy = ep?.tracks.some((track) => ["picture", "voice", "original"].includes(track.kind) && track.clips.length);
    if (busy) {
      const choice = await askChoice({
        summary: "按镜头装配会重写这一集的画面、配音和原声。",
        changes: ["已经做过的分割、修剪和调序会被覆盖。", "直接放在画面、配音、原声上、没有挂到镜头的片段也会被换掉。", "音效、音乐和字幕会留下来。"],
        apply_label: "按镜头重排",
        keep_label: "先不装配",
      });
      if (choice !== "apply") return;
    }
    await post("/api/timeline/assemble");
    return;
  }
  if (action === "dismiss-job") {
    await post("/api/jobs/dismiss", { kind: el.dataset.kind, id: el.dataset.id });
    return;
  }
  if (action === "export") {
    const items = session?.review || [];
    const blocks = items.filter((item) => item.severity === "block");
    if (items.length) {
      const lines = items.map((item) => item.message);
      if (blocks.some((item) => item.code === "missing_media")) {
        lines.push("缺了文件时，导出会停住，不会写出成片。");
      }
      const choice = await askChoice({
        summary: blocks.length
          ? "这一集还有不能放心出片的问题。可以回去补，也可以仍然导出。"
          : "这一集还有几处可以留意。可以回去看，也可以现在导出。",
        changes: lines,
        apply_label: "仍然导出",
        keep_label: "回去处理",
        focus: blocks.length ? "keep" : "apply",
      });
      if (choice !== "apply") return;
    }
    await post("/api/export", { file_name: "episode.mp4" });
    pollExport();
    return;
  }
  if (action === "jump-review") {
    if (el.dataset.shot) selectedShot = el.dataset.shot;
    if (el.dataset.clip) selectedClip = el.dataset.clip;
    render();
    if (el.dataset.shot) document.querySelector(`[data-shot-id="${el.dataset.shot}"]`)?.scrollIntoView({ block: "nearest" });
    if (el.dataset.at !== "") setPlayhead(Number(el.dataset.at), { precise: true, force: true });
    if (el.dataset.clip) document.querySelector(`[data-clip-id="${el.dataset.clip}"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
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
  if (action === "add-version" || action === "add-version-toolbar" || action === "add-version-picked") {
    if (!selectedAsset || !(el.dataset.shot || selectedShot)) { toast("先选中镜头和素材", true); return; }
    const shotId = el.dataset.shot || selectedShot;
    const slot = action === "add-version-picked" ? document.getElementById("use-slot").value : el.dataset.slot;
    const data = await postFollow("/api/versions", { shot_id: shotId, slot, asset_id: selectedAsset, ...sourceRange() });
    if (data) rememberShotClip(shotId);
    return;
  }
  if (action === "compare-version") {
    selectedShot = el.dataset.shot;
    const same = compare && compare.shotId === el.dataset.shot && compare.slot === el.dataset.slot && compare.versionId === el.dataset.version;
    stopCompareAudio();
    if (playing) { playing = false; document.getElementById("play-button").textContent = "播放"; cancelAnimationFrame(playTimer); }
    compare = same ? null : { shotId: el.dataset.shot, slot: el.dataset.slot, versionId: el.dataset.version };
    render();
    return;
  }
  if (action === "use-compared") {
    if (!compare) return;
    const shotId = compare.shotId;
    const data = await postFollow("/api/versions/current", { shot_id: shotId, slot: compare.slot, version_id: compare.versionId });
    if (data) {
      stopCompareAudio();
      compare = null;
      rememberShotClip(shotId);
      render();
    }
    return;
  }
  if (action === "clear-compare") {
    stopCompareAudio();
    compare = null;
    render();
    return;
  }
  if (action === "select-shot") {
    selectedShot = el.dataset.id;
    render();
    document.querySelector(`[data-shot-id="${selectedShot}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (action === "resolve-duration") {
    stopCompareAudio();
    compare = null;
    const shotId = el.dataset.id;
    const data = await postFollow("/api/shots/resolve", { shot_id: shotId, action: el.dataset.how });
    if (data) rememberShotClip(shotId);
    return;
  }
  if (action === "use-version") {
    const shotId = el.dataset.shot;
    const data = await postFollow("/api/versions/current", { shot_id: shotId, slot: el.dataset.slot, version_id: el.dataset.version });
    if (data) rememberShotClip(shotId);
    return;
  }
  if (action === "split-clip") {
    await splitAtPlayhead();
    return;
  }
  if (action === "delete-clip") {
    if (!selectedClip) { toast("先选中片段", true); return; }
    await post("/api/clips/delete", { clip_id: selectedClip });
    return;
  }
  if (action === "move-clip") {
    if (!selectedClip) { toast("先选中片段", true); return; }
    const data = await postFollow("/api/clips/move", { clip_id: selectedClip, direction: Number(el.dataset.dir) });
    if (!data) render();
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
    const span = pictureSpan(shot?.id);
    const start = span ? span.start : playheadUs;
    const end = span ? span.end : start + 3000000;
    await post("/api/subtitles", { start_us: start, end_us: Math.max(end, start + 1000), text: shot?.dialogue_text || shot?.title || "字幕", shot_id: shot?.id });
    return;
  }
  if (action === "place-shot") {
    const data = await postFollow("/api/timeline/place-shot", { shot_id: el.dataset.shot });
    if (data) rememberShotClip(el.dataset.shot);
    return;
  }
  if (action === "fix-picture" || action === "fix-voice") {
    const slot = action === "fix-picture" ? "picture" : "voice";
    const asset = project().assets.find((item) => item.id === selectedAsset);
    const ok = asset && (slot === "picture" ? asset.kind === "video" || asset.kind === "image" : asset.kind === "audio" || asset.kind === "video");
    if (ok) {
      const data = await postFollow("/api/versions", { shot_id: el.dataset.shot, slot, asset_id: asset.id, ...sourceRange() });
      if (data) rememberShotClip(el.dataset.shot);
      return;
    }
    fixIntent = { kind: slot, shotId: el.dataset.shot };
    document.getElementById("fix-file").click();
    return;
  }
  if (action === "fix-file") {
    fixIntent = { kind: "replace", assetId: el.dataset.asset };
    document.getElementById("fix-file").click();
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

document.getElementById("pick-files").addEventListener("click", () => {
  document.getElementById("file-input").click();
});
document.getElementById("fix-file").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  const intent = fixIntent;
  fixIntent = null;
  event.target.value = "";
  if (!file || !intent) return;
  try {
    if (intent.kind === "replace") {
      const body = new FormData();
      body.append("asset_id", intent.assetId);
      body.append("file", file, file.name);
      const res = await fetch("/api/assets/replace", { method: "POST", body });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "没有换成新文件");
      applySession(data);
      return;
    }
    await upload([file]);
    const asset = await waitForNamedAsset(file.name);
    const data = await postFollow("/api/versions", { shot_id: intent.shotId, slot: intent.kind, asset_id: asset.id });
    if (data) rememberShotClip(intent.shotId);
  } catch (err) {
    toast(err.message, true);
  }
});

async function waitForNamedAsset(name) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const found = (project()?.assets || []).find((asset) => asset.original_name === name);
    if (found) return found;
    const data = await api("/api/session");
    applySession(data);
    const again = (project()?.assets || []).find((asset) => asset.original_name === name);
    if (again) return again;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("文件还在核对，稍后再把它用作这一镜的画面。");
}

document.getElementById("file-input").addEventListener("change", async (event) => {
  const files = event.target.files;
  const names = document.getElementById("file-names");
  if (!files?.length) {
    if (names) names.textContent = "未选择文件";
    return;
  }
  if (names) names.textContent = files.length === 1 ? files[0].name : `已选 ${files.length} 个文件`;
  try { await upload(files); } catch (err) { toast(err.message, true); }
  event.target.value = "";
  if (names) names.textContent = "未选择文件";
});

document.getElementById("zoom").addEventListener("input", (event) => {
  pxPerSec = Number(event.target.value);
  if (project()) {
    renderTimeline();
    revealPlayhead();
  }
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
timeline.addEventListener("wheel", (event) => {
  const scroller = document.getElementById("tl-scroll");
  const labels = document.querySelector(".tl-labels");
  if (!scroller) return;
  if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    scroller.scrollLeft += event.deltaX || event.deltaY;
  } else {
    scroller.scrollTop += event.deltaY;
  }
  if (labels) labels.scrollTop = scroller.scrollTop;
  event.preventDefault();
}, { passive: false });
timeline.addEventListener("dragover", (event) => event.preventDefault());
timeline.addEventListener("drop", async (event) => {
  const track = event.target.closest("[data-track]");
  const id = event.dataTransfer.getData("text/vedia-asset");
  if (event.dataTransfer.files?.length) {
    toast("文件会先进入素材库。探测完成后，再把它拖到轨道上。", false);
    try { await upload(event.dataTransfer.files); } catch (err) { toast(err.message, true); }
    return;
  }
  if (!id || !track) return;
  try {
    await post("/api/timeline/place", { asset_id: id, track: track.dataset.track, timeline_start_us: playheadUs, ...sourceRange() });
  } catch (err) { toast(err.message, true); }
});
function insideClip(clip) {
  if (!clip) return false;
  const frame = frameUs();
  const start = clip.timeline_start_us;
  const end = start + clip.timeline_duration_us;
  return playheadUs >= start + frame && playheadUs <= end - frame;
}

function clipToSplit() {
  const selected = findClip(selectedClip);
  if (selected && insideClip(selected.clip)) return selected.clip;
  const picture = pictureAt(playheadUs);
  if (picture && insideClip(picture)) return picture;
  return null;
}

async function splitAtPlayhead() {
  const at = clipToSplit();
  if (!at) {
    const near = pictureAt(playheadUs) || findClip(selectedClip)?.clip;
    toast(near ? "播放头要落在片段中间，两端至少留一帧" : "先把播放头放进要分割的片段", true);
    return;
  }
  const data = await postFollow("/api/clips/split", { clip_id: at.id, at_us: Math.round(playheadUs) });
  if (!data) render();
}

function snapping(event) {
  return snapEnabled && !(event && event.altKey);
}

function showSnap(us) {
  const line = document.querySelector(".snap-guide");
  if (!line) return;
  if (us == null) {
    line.hidden = true;
    return;
  }
  line.hidden = false;
  line.style.left = `${(us / 1e6) * pxPerSec}px`;
}

function snapTargets(skip) {
  const times = [];
  const ep = activeEpisode();
  if (!ep) return times;
  for (const track of ep.tracks) {
    for (const clip of track.clips) {
      if (clip.id === skip.clipId) continue;
      times.push(clip.timeline_start_us);
      times.push(clip.timeline_start_us + clip.timeline_duration_us);
    }
  }
  for (const cue of ep.subtitles || []) {
    if (cue.id === skip.cueId) continue;
    times.push(cue.start_us);
    times.push(cue.end_us);
  }
  if (skip.playhead) times.push(playheadUs);
  return times;
}

function snapPoint(us, targets) {
  const threshold = (12 / Math.max(1, pxPerSec)) * 1e6;
  let best = null;
  let bestDist = threshold;
  for (const target of targets) {
    const dist = Math.abs(target - us);
    if (dist <= bestDist) {
      bestDist = dist;
      best = target;
    }
  }
  return best;
}

function snapSpan(start, duration, targets) {
  const startHit = snapPoint(start, targets);
  const endHit = snapPoint(start + duration, targets);
  let next = start;
  let guide = null;
  let best = Infinity;
  if (startHit != null) {
    const delta = Math.abs(startHit - start);
    if (delta <= best) {
      best = delta;
      next = startHit;
      guide = startHit;
    }
  }
  if (endHit != null) {
    const delta = Math.abs(endHit - (start + duration));
    if (delta < best) {
      next = start + (endHit - (start + duration));
      guide = endHit;
    }
  }
  return { start: Math.max(0, Math.round(next)), guide };
}

function timelineUs(event) {
  const inner = document.querySelector(".tl-inner");
  if (!inner) return 0;
  const x = event.clientX - inner.getBoundingClientRect().left;
  return Math.max(0, (x / pxPerSec) * 1e6);
}

function trimPayload(state, clientX) {
  const dx = clientX - state.originX;
  const delta = Math.round((dx / pxPerSec) * 1e6);
  const clip = state.clip;
  const frame = frameUs();
  const asset = project().assets.find((item) => item.id === clip.asset_id);
  const mediaEnd = asset?.kind === "image" ? clip.source_in_us + 30 * 60 * 1e6 : (asset?.probe?.duration_us ?? clip.source_out_us);
  let inn = clip.source_in_us;
  let out = clip.source_out_us;
  let start = clip.timeline_start_us;
  const span = Math.max(frame, out - inn);
  const extra = clip.hold_last_frame ? Math.max(0, clip.timeline_duration_us - (clip.source_out_us - clip.source_in_us)) : 0;
  if (state.edge === "in") {
    const next = Math.max(0, Math.min(inn + delta, out - frame));
    const applied = next - inn;
    inn = next;
    if (state.kind !== "picture") start = Math.max(0, start + applied);
  } else if (clip.hold_last_frame && extra > 0 && delta > -(extra + frame)) {
    const nextTimeline = Math.max(span, clip.timeline_duration_us + delta);
    if (nextTimeline <= span + frame) out = inn + span;
    const body = {
      clip_id: clip.id,
      source_in_us: Math.round(inn),
      source_out_us: Math.round(out),
      timeline_duration_us: Math.round(Math.max(out - inn, nextTimeline)),
    };
    if (state.kind !== "picture") body.timeline_start_us = Math.round(start);
    return body;
  } else {
    out = Math.max(inn + frame, Math.min(mediaEnd, out + delta));
  }
  const timeline = Math.max(frame, (out - inn) + (state.edge === "in" ? extra : extra));
  const body = {
    clip_id: clip.id,
    source_in_us: Math.round(inn),
    source_out_us: Math.round(out),
    timeline_duration_us: Math.round(timeline),
  };
  if (state.kind !== "picture") body.timeline_start_us = Math.round(start);
  return body;
}

function snappedTrim(state, clientX, event) {
  const body = trimPayload(state, clientX);
  if (!snapping(event)) {
    showSnap(null);
    return body;
  }
  const start = body.timeline_start_us ?? state.clip.timeline_start_us;
  const end = start + body.timeline_duration_us;
  const moving = state.edge === "in" && state.kind !== "picture" ? start : end;
  const hit = snapPoint(moving, snapTargets({ clipId: state.clipId, playhead: true }));
  if (hit == null) {
    showSnap(null);
    return body;
  }
  const dx = ((hit - moving) / 1e6) * pxPerSec;
  showSnap(hit);
  return trimPayload(state, clientX + dx);
}

function dropIndex(clipId, us) {
  const found = findClip(clipId);
  if (!found) return 0;
  const track = activeEpisode().tracks.find((item) => item.kind === found.kind);
  const clips = [...(track?.clips || [])].filter((clip) => clip.id !== clipId)
    .sort((a, b) => a.timeline_start_us - b.timeline_start_us);
  let index = 0;
  for (const clip of clips) {
    const mid = clip.timeline_start_us + clip.timeline_duration_us / 2;
    if (us > mid) index += 1;
  }
  return index;
}

function scrubUs(event) {
  let us = timelineUs(event);
  if (!snapping(event)) {
    showSnap(null);
    return us;
  }
  const hit = snapPoint(us, snapTargets({}));
  showSnap(hit);
  return hit == null ? us : hit;
}

function slideTo(state, event) {
  const delta = Math.round(((event.clientX - state.originX) / pxPerSec) * 1e6);
  if (Math.abs(event.clientX - state.originX) > 4) state.moved = true;
  let start = Math.max(0, state.originStart + delta);
  let guide = null;
  if (snapping(event)) {
    const snapped = snapSpan(start, state.duration, snapTargets({ clipId: state.clipId, cueId: state.cueId, playhead: true }));
    start = snapped.start;
    guide = snapped.guide;
  } else {
    showSnap(null);
  }
  state.start = start;
  showSnap(guide);
  const el = state.cueId
    ? document.querySelector(`[data-cue-id="${state.cueId}"]`)
    : document.querySelector(`[data-clip-id="${state.clipId}"]`);
  if (el) {
    el.style.left = `${(start / 1e6) * pxPerSec}px`;
    el.classList.add("sliding");
  }
}

timeline.addEventListener("change", (event) => {
  if (event.target.id !== "snap-toggle") return;
  snapEnabled = event.target.checked;
  try { localStorage.setItem("vedia-snap", snapEnabled ? "1" : "0"); } catch { /* 浏览器不允许时只在这一页记住 */ }
  if (!snapEnabled) showSnap(null);
});

timeline.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || event.target.closest("button, input, select, a, .tl-labels")) return;
  const handle = event.target.closest(".handle");
  const clipEl = event.target.closest("[data-clip-id]");
  const cueEl = event.target.closest("[data-cue-id]");
  const us = timelineUs(event);
  if (playing) {
    playing = false;
    document.getElementById("play-button").textContent = "播放";
    cancelAnimationFrame(playTimer);
    pauseVideos();
    for (const el of audioEls.values()) el.pause();
  }
  if (handle && clipEl) {
    selectedCue = null;
    const found = findClip(clipEl.dataset.clipId);
    if (!found) return;
    selectedClip = found.clip.id;
    drag = {
      kind: found.kind === "picture" ? "picture" : found.kind,
      edge: handle.dataset.edge,
      clipId: found.clip.id,
      originX: event.clientX,
      clip: { ...found.clip },
      mode: "trim",
    };
    timeline.setPointerCapture(event.pointerId);
    return;
  }
  if (clipEl) {
    selectedCue = null;
    const found = findClip(clipEl.dataset.clipId);
    selectedClip = clipEl.dataset.clipId;
    if (found && found.kind !== "picture") {
      drag = {
        mode: "slide",
        clipId: found.clip.id,
        originX: event.clientX,
        originUs: us,
        originStart: found.clip.timeline_start_us,
        duration: found.clip.timeline_duration_us,
        start: found.clip.timeline_start_us,
        moved: false,
      };
    } else {
      drag = { mode: "clip", clipId: clipEl.dataset.clipId, originX: event.clientX, originUs: us, moved: false };
    }
    timeline.setPointerCapture(event.pointerId);
    return;
  }
  if (cueEl) {
    const cue = (activeEpisode()?.subtitles || []).find((item) => item.id === cueEl.dataset.cueId);
    if (!cue) return;
    drag = {
      mode: "slide-cue",
      cueId: cue.id,
      originX: event.clientX,
      originUs: us,
      originStart: cue.start_us,
      duration: cue.end_us - cue.start_us,
      start: cue.start_us,
      moved: false,
    };
    timeline.setPointerCapture(event.pointerId);
    return;
  }
  stopCompareAudio();
  compare = null;
  drag = { mode: "scrub" };
  timeline.setPointerCapture(event.pointerId);
  setPlayhead(scrubUs(event), { scrub: true });
});

timeline.addEventListener("pointermove", (event) => {
  if (!drag) return;
  if (drag.mode === "scrub") {
    setPlayhead(scrubUs(event), { scrub: true });
    return;
  }
  if (drag.mode === "slide" || drag.mode === "slide-cue") {
    slideTo(drag, event);
    return;
  }
  if (drag.mode === "clip") {
    if (Math.abs(event.clientX - drag.originX) > 6) drag.moved = true;
    if (drag.moved) {
      document.querySelectorAll(".clip.drop-target").forEach((el) => el.classList.remove("drop-target"));
      const index = dropIndex(drag.clipId, timelineUs(event));
      const found = findClip(drag.clipId);
      const track = activeEpisode()?.tracks.find((item) => item.kind === found?.kind);
      const ordered = [...(track?.clips || [])].filter((clip) => clip.id !== drag.clipId)
        .sort((a, b) => a.timeline_start_us - b.timeline_start_us);
      const target = ordered[Math.min(index, ordered.length - 1)];
      if (target) document.querySelector(`[data-clip-id="${target.id}"]`)?.classList.add("drop-target");
    }
    return;
  }
  if (drag.mode === "trim") {
    const body = snappedTrim(drag, event.clientX, event);
    const el = document.querySelector(`[data-clip-id="${drag.clipId}"]`);
    const start = body.timeline_start_us ?? drag.clip.timeline_start_us;
    if (el) {
      el.style.left = `${(start / 1e6) * pxPerSec}px`;
      el.style.width = `${Math.max(8, (body.timeline_duration_us / 1e6) * pxPerSec)}px`;
    }
    previewOverride = { assetId: drag.clip.asset_id, sourceUs: drag.edge === "in" ? body.source_in_us : Math.max(body.source_in_us, body.source_out_us - frameUs()) };
    const inn = document.querySelector("[data-change='clip-in']");
    const out = document.querySelector("[data-change='clip-out']");
    if (inn) inn.value = usToSec(body.source_in_us);
    if (out) out.value = usToSec(body.source_out_us);
    const edgeUs = drag.edge === "in" && drag.kind !== "picture" ? start : start + body.timeline_duration_us - frameUs();
    setPlayhead(Math.max(0, edgeUs), { scrub: true });
  }
});

timeline.addEventListener("pointerup", async (event) => {
  const state = drag;
  drag = null;
  previewOverride = null;
  showSnap(null);
  if (!state) return;
  try {
    if (state.mode === "scrub") {
      setPlayhead(playheadUs, { precise: true, force: true });
      return;
    }
    if (state.mode === "clip") {
      if (!state.moved) {
        setPlayhead(state.originUs, { precise: true, force: true });
        renderTimeline();
        return;
      }
      const moved = await postFollow("/api/clips/move", { clip_id: state.clipId, to_index: dropIndex(state.clipId, timelineUs(event)) });
      if (!moved) render();
      return;
    }
    if (state.mode === "slide") {
      if (!state.moved) {
        setPlayhead(state.originUs, { precise: true, force: true });
        renderTimeline();
        return;
      }
      const moved = await postFollow("/api/clips/update", { clip_id: state.clipId, timeline_start_us: Math.round(state.start) });
      if (!moved) render();
      return;
    }
    if (state.mode === "slide-cue") {
      if (!state.moved) {
        selectedCue = state.cueId;
        focusRestore = { change: "cue-text", id: state.cueId };
        setPlayhead(state.originUs, { precise: true, force: true });
        render();
        document.querySelector(`[data-change="cue-text"][data-id="${state.cueId}"]`)?.scrollIntoView({ block: "nearest" });
        return;
      }
      await post("/api/subtitles/update", {
        cue_id: state.cueId,
        start_us: Math.round(state.start),
        end_us: Math.round(state.start + state.duration),
      });
      return;
    }
    if (state.mode === "trim") {
      const trimmed = await postFollow("/api/clips/update", snappedTrim(state, event.clientX, event));
      showSnap(null);
      if (!trimmed) render();
    }
  } catch (err) {
    toast(err.message, true);
    render();
  }
});

for (const video of deck()) video.addEventListener("error", () => {
  const clip = pictureAt(playheadUs);
  const assetId = previewOverride?.assetId || compare && findShot(compare.shotId)?.slots?.[compare.slot]?.versions?.find((item) => item.id === compare.versionId)?.asset_id || clip?.asset_id;
  if (!assetId) return;
  if ((video.dataset.srcUrl || "").includes("/proxy")) frameFallback.add(assetId);
  else nativeFallback.add(assetId);
  syncPreview(playheadUs, { precise: true, forceFrame: true });
});

function setShuttle(rate) {
  shuttle = rate;
  const button = document.getElementById("play-button");
  if (!rate) {
    playing = false;
    if (button) button.textContent = "播放";
    cancelAnimationFrame(playTimer);
    for (const video of deck()) video.playbackRate = 1;
    pauseVideos();
    for (const el of audioEls.values()) {
      el.playbackRate = 1;
      el.pause();
    }
    return;
  }
  playing = true;
  const forward = rate > 0;
  if (button) button.textContent = rate === 1 ? "暂停" : (forward ? `${rate}×` : `倒放 ${Math.abs(rate)}×`);
  const speed = Math.abs(rate);
  for (const video of deck()) video.playbackRate = speed;
  for (const el of audioEls.values()) el.playbackRate = speed;
  if (!forward) {
    pauseVideos();
    for (const el of audioEls.values()) el.pause();
  }
  if (forward && playheadUs >= timelineEnd()) playheadUs = 0;
  lastTick = performance.now();
  cancelAnimationFrame(playTimer);
  if (forward) syncPreview(playheadUs, { force: true });
  playTimer = requestAnimationFrame(tick);
}

function pausePlayback() {
  setShuttle(0);
}

function mediaOutUs(clip) {
  const asset = project().assets.find((item) => item.id === clip.asset_id);
  if (!asset) return clip.source_out_us;
  if (asset.kind === "image") return clip.source_in_us + 30 * 60 * 1e6;
  return asset.probe?.duration_us ?? clip.source_out_us;
}

function clipForTrim() {
  const selected = findClip(selectedClip);
  if (selected && insideClip(selected.clip)) return selected;
  const picture = pictureAt(playheadUs);
  if (picture && insideClip(picture)) return findClip(picture.id);
  const episode = activeEpisode();
  for (const track of episode?.tracks || []) {
    for (const clip of track.clips) {
      if (insideClip(clip)) return { kind: track.kind, clip };
    }
  }
  return null;
}

function clipForNudge() {
  const selected = findClip(selectedClip);
  if (selected) return selected;
  const picture = pictureAt(playheadUs);
  if (picture) return findClip(picture.id);
  return null;
}

async function applyTrim(found, inn, out, timeline, start) {
  const frame = frameUs();
  inn = Math.round(inn);
  out = Math.round(out);
  timeline = Math.round(timeline);
  if (out - inn < frame || timeline < frame) {
    toast("至少留一帧", true);
    return null;
  }
  const body = {
    clip_id: found.clip.id,
    source_in_us: inn,
    source_out_us: out,
    timeline_duration_us: timeline,
  };
  if (found.kind !== "picture" && start != null) body.timeline_start_us = Math.round(Math.max(0, start));
  selectedClip = found.clip.id;
  return postFollow("/api/clips/update", body);
}

async function trimToPlayhead(edge) {
  if (!project()) return;
  pausePlayback();
  const found = clipForTrim();
  if (!found) {
    toast("先把播放头放进片段，离两端至少一帧", true);
    return;
  }
  const clip = found.clip;
  const frame = frameUs();
  const start = clip.timeline_start_us;
  const sourceSpan = clip.source_out_us - clip.source_in_us;
  const extra = clip.hold_last_frame ? Math.max(0, clip.timeline_duration_us - sourceSpan) : 0;
  if (edge === "in") {
    const delta = playheadUs - start;
    if (delta < frame || clip.timeline_duration_us - delta < frame) {
      toast("至少留一帧", true);
      return;
    }
    if (playheadUs > start + sourceSpan - frame) {
      toast("播放头在末帧停住的部分，用 W 改结束", true);
      return;
    }
    const inn = clip.source_in_us + delta;
    if (inn < 0 || inn > clip.source_out_us - frame) {
      toast("素材到这里为止", true);
      return;
    }
    const data = await applyTrim(found, inn, clip.source_out_us, (clip.source_out_us - inn) + extra, found.kind === "picture" ? null : start + delta);
    if (data && found.kind === "picture") setPlayhead(start, { precise: true, force: true });
    return;
  }
  const desired = playheadUs - start + frame;
  if (desired < frame || desired > clip.timeline_duration_us) {
    toast("至少留一帧", true);
    return;
  }
  let out = clip.source_out_us;
  let timeline = desired;
  if (desired <= sourceSpan) {
    out = clip.source_in_us + desired;
    timeline = desired;
  } else if (clip.hold_last_frame && desired <= clip.timeline_duration_us) {
    timeline = desired;
  } else {
    toast("素材到这里为止", true);
    return;
  }
  if (Math.abs(timeline - clip.timeline_duration_us) < 1000 && Math.abs(out - clip.source_out_us) < 1000) {
    toast("这一帧已经是结尾");
    return;
  }
  await applyTrim(found, clip.source_in_us, out, timeline, found.kind === "picture" ? null : start);
}

async function nudgeEdge(edge, dir) {
  if (!project()) return;
  pausePlayback();
  const found = clipForNudge();
  if (!found) {
    toast("先选中片段，或把播放头放进片段", true);
    return;
  }
  const clip = found.clip;
  const frame = frameUs();
  const sourceSpan = clip.source_out_us - clip.source_in_us;
  const extra = clip.hold_last_frame ? Math.max(0, clip.timeline_duration_us - sourceSpan) : 0;
  if (edge === "in") {
    const inn = clip.source_in_us + dir * frame;
    if (inn < 0 || inn > clip.source_out_us - frame) {
      toast("素材到这里为止", true);
      return;
    }
    const start = found.kind === "picture" ? null : clip.timeline_start_us + dir * frame;
    await applyTrim(found, inn, clip.source_out_us, (clip.source_out_us - inn) + extra, start);
    return;
  }
  if (dir < 0 && extra >= frame) {
    await applyTrim(found, clip.source_in_us, clip.source_out_us, clip.timeline_duration_us - frame, found.kind === "picture" ? null : clip.timeline_start_us);
    return;
  }
  const out = clip.source_out_us + dir * frame;
  if (out > mediaOutUs(clip) || out < clip.source_in_us + frame) {
    toast("素材到这里为止", true);
    return;
  }
  await applyTrim(found, clip.source_in_us, out, (out - clip.source_in_us) + extra, found.kind === "picture" ? null : clip.timeline_start_us);
}

function nudgePlayhead(us) {
  if (!project()) return;
  pausePlayback();
  setPlayhead(Math.min(timelineEnd(), Math.max(0, us)), { precise: true, force: true });
}

function jumpCut(dir) {
  const cuts = new Set([0, timelineEnd()]);
  for (const clip of sortedPictures()) {
    cuts.add(clip.timeline_start_us);
    cuts.add(clip.timeline_start_us + clip.timeline_duration_us);
  }
  const ordered = [...cuts].sort((a, b) => a - b);
  const eps = 500;
  const target = dir > 0
    ? ordered.find((cut) => cut > playheadUs + eps)
    : [...ordered].reverse().find((cut) => cut < playheadUs - eps);
  if (target != null) nudgePlayhead(target);
}

window.addEventListener("keydown", async (event) => {
  const typing = event.target.closest && event.target.closest("input, textarea, select");
  if (choiceOpen) return;
  if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && project()) {
    if (event.code === "KeyJ" || event.code === "KeyK" || event.code === "KeyL") {
      event.preventDefault();
      if (event.code === "KeyK") setShuttle(0);
      else if (event.code === "KeyL") {
        const next = shuttle >= 1 ? Math.min(4, shuttle * 2) : 1;
        setShuttle(next);
      } else {
        const next = shuttle <= -1 ? Math.max(-4, shuttle * 2) : -1;
        setShuttle(next);
      }
      return;
    }
    if (event.code === "KeyQ" || event.code === "KeyW") {
      event.preventDefault();
      try { await trimToPlayhead(event.code === "KeyQ" ? "in" : "out"); }
      catch (err) { toast(err.message, true); }
      return;
    }
    if (event.code === "BracketLeft" || event.code === "BracketRight") {
      event.preventDefault();
      const dir = event.code === "BracketLeft" ? (event.shiftKey ? -1 : 1) : (event.shiftKey ? 1 : -1);
      try { await nudgeEdge(event.code === "BracketLeft" ? "in" : "out", dir); }
      catch (err) { toast(err.message, true); }
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const frames = event.shiftKey ? 10 : 1;
      const sign = event.key === "ArrowLeft" ? -1 : 1;
      nudgePlayhead(playheadUs + sign * frames * frameUs());
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      jumpCut(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      nudgePlayhead(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      nudgePlayhead(timelineEnd());
      return;
    }
  }
  if (event.code === "Space" && !typing) {
    event.preventDefault();
    if (project()) togglePlay();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !typing) {
    event.preventDefault();
    try { await post(event.shiftKey ? "/api/redo" : "/api/undo"); } catch (err) { toast(err.message, true); }
  }
  if (event.key === "Delete" && selectedClip && !typing) {
    try { await post("/api/clips/delete", { clip_id: selectedClip }); } catch (err) { toast(err.message, true); }
  }
  if (event.key.toLowerCase() === "s" && !typing && !event.ctrlKey && !event.metaKey && project()) {
    event.preventDefault();
    try { await splitAtPlayhead(); }
    catch (err) { toast(err.message, true); }
  }
});

window.addEventListener("resize", () => { if (project()) render(); });
loadSession().catch((err) => toast(err.message, true));
