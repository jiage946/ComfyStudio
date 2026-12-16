/* ============ Comfy Studio 前端 ============ */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NO_PROMPT = ['upscale', 'bgcut', 'tagger', 'describe', 'seedvr2', 'vsr', 'compare'];
/* 功能体检结果：false = 缺模型/节点（未体检时全部放行） */
const featOk = (f) => !state.avail || !state.avail[f.id] || state.avail[f.id].ok !== false;
/* 生成前显存切换：若显存被大模型（Strata）占着，先让它让位给 ComfyUI */
async function vramForGen() {
  if (!state.vramAssist) return true;
  try {
    const c = await api('/api/vram', { method: 'POST', body: JSON.stringify({ action: 'check' }) });
    if (c.ok && c.strata && c.need_switch) {
      toast('🧠 显存被大模型占用，正在切换到 ComfyUI…', 'ok');
      const f = await api('/api/vram', { method: 'POST', body: JSON.stringify({ action: 'free' }) });
      if (f.ok) { toast(f.unloaded ? '✅ 已完全卸载大模型，ComfyUI 独占显存，开始生成' : '✅ 已释放显存' + (f.free_mib ? '（现在空闲 ' + (f.free_mib / 1024).toFixed(1) + ' GB）' : '') + '，开始生成', 'ok'); vramChipRefresh(); return true; }
      toast('显存切换失败：' + (f.error || f.code || '未知') + '，仍尝试生成', 'err');
      return true;
    }
  } catch { /* 切换服务不可达：照常生成 */ }
  return true;
}
const NEED_PROMPT = ['sd', 'flux', 'qwen', 'zimage', 'wanT2V', 'controlnet', 'qwenEdit', 'fluxFill', 'h3T2V'];

const state = {
  features: null, cats: null, samplers: [], schedulers: [],
  feature: null, form: {}, uploads: {},
  job: null, pollTimer: null, catFilter: 'all', galFilter: 'all', health: null,
};

/* ---------------- 工具 ---------------- */
const api = async (path, opts) => {
  const do1 = () => fetch(path, opts ? { headers: { 'Content-Type': 'application/json' }, ...opts } : undefined);
  let r;
  try { r = await do1(); }
  catch (e) {
    if (e && e.name === 'AbortError') throw e;
    await new Promise(res => setTimeout(res, 2500)); r = await do1();
  }
  const j = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
  if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
};
const fileUrl = (r, dl) => r.url || `/api/file?name=${encodeURIComponent(r.name)}&subfolder=${encodeURIComponent(r.subfolder || '')}&type=output${dl ? '&download=1' : ''}`;
/* 下载：手机先走系统分享面板（iOS →「存储视频」进相册；Android → 存到相册/文件），桌面直接存文件 */
async function dlResult(r) {
  const url = fileUrl(r, true);
  const name = (r.name || 'studio').split('/').pop();
  try {
    const blob = await (await fetch(url)).blob();
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } catch { window.open(url, '_blank'); }
}
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const ratioLabel = (w, h) => { const g = gcd(w, h); const rw = w / g, rh = h / g; return (rw <= 32 && rh <= 32) ? `${rw}:${rh}` : `${(w / h).toFixed(2)}:1`; };
const fmtTime = (iso) => { const d = new Date(iso); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const toast = (msg, type = '') => {
  const el = document.createElement('div');
  el.className = 'toast ' + type; el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.4s'; setTimeout(() => el.remove(), 450); }, type === 'err' ? 6000 : 3200);
};
const dataUrlB64 = (du) => du.split(',')[1];
const thumbOf = (e) => {
  const r = (e.results || []).find(x => x.kind === 'image') || (e.results || []).find(x => x.kind === 'video') || (e.results || []).find(x => x.kind === 'model');
  return r || null;
};

async function shrinkToDataUrl(file, maxSide = 1536) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    let { naturalWidth: w, naturalHeight: h } = img;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    w = Math.round(w * scale / 2) * 2; h = Math.round(h * scale / 2) * 2;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(img, 0, 0, w, h);
    const isPng = /png$|webp$/i.test(file.name) && file.size < 8e6;
    return { dataUrl: cv.toDataURL(isPng ? 'image/png' : 'image/jpeg', 0.92), w, h, name: file.name.replace(/\.\w+$/, isPng ? '.png' : '.jpg') };
  } finally { URL.revokeObjectURL(url); }
}

/* ---------------- 路由 ---------------- */
const parts0Canvas = (h) => (h.split('/').filter(Boolean)[0] || '') === 'canvas';
function navigate() {
  const h = location.hash.replace(/^#/, '') || '/';
  stopPoll();
  if (typeof CV !== 'undefined') CV.alive = false;
  if (window._agentRoute) { try { window._agentRoute(parts0Canvas(h)); } catch { } }
  const parts = h.split('/').filter(Boolean);
  $$('.nav a').forEach(a => a.classList.remove('on'));
  if (parts[0] === 'f' && parts[1]) {
    const f = state.features.find(x => x.id === parts[1]);
    if (f) { state.feature = f; renderStudio(); $('[data-nav=home]')?.classList.add('on'); return; }
  }
  if (parts[0] === 'canvas' && typeof renderCanvas === 'function') { renderCanvas(); $('[data-nav=canvas]')?.classList.add('on'); return; }
  if (parts[0] === 'gallery') { renderGallery(); $('[data-nav=gallery]')?.classList.add('on'); return; }
  if (parts[0] === 'skills') { renderSkills(); $('[data-nav=skills]')?.classList.add('on'); return; }
  if (parts[0] === 'presets') { renderPresets(); $('[data-nav=presets]')?.classList.add('on'); return; }
  renderHome(); $('[data-nav=home]')?.classList.add('on');
}
window.addEventListener('hashchange', navigate);

/* ---------------- 首页 ---------------- */
function renderHome() {
  state.feature = null;
  const favs = state.favorites || [];
  let hid = []; try { hid = JSON.parse(localStorage.getItem('studioHidden') || '[]'); } catch { }
  const visible = state.features.filter(f => !f.canvasOnly && featOk(f));
  let feats = state.catFilter === 'hidden' ? visible.filter(f => hid.includes(f.id))
    : state.catFilter === 'all' ? visible.filter(f => !hid.includes(f.id))
    : state.catFilter === 'fav' ? visible.filter(f => favs.includes(f.id) && !hid.includes(f.id))
    : visible.filter(f => f.cat === state.catFilter && !hid.includes(f.id));
  feats.sort((a, b) => (favs.includes(b.id) ? 1 : 0) - (favs.includes(a.id) ? 1 : 0));
  const catName = id => state.cats.find(c => c.id === id)?.name || id;
  $('#main').innerHTML = `
    <section class="hero">
      <h1>你的 ComfyUI，<em>一面工作台</em></h1>
      <p>基于本机 4090 + ComfyUI 模型库搭建的创作工坊：${visible.length} 个功能、${state.features.reduce((n, f) => n + (f.models?.length || 0), 0)} 个模型开箱即用，覆盖文生图 / 图像编辑 / 超分 / 视频 / 识别 / 3D。点卡片右上角 ⭐ 收藏常用功能，收藏的自动排前面。</p>
    </section>
    <div class="chips">
      <button class="chip ${state.catFilter === 'all' ? 'on' : ''}" data-cat="all">✨ 全部功能</button>
      <button class="chip ${state.catFilter === 'fav' ? 'on' : ''}" data-cat="fav">⭐ 我的收藏${favs.length ? ` (${favs.length})` : ''}</button>
      ${hid.length ? `<button class="chip ${state.catFilter === 'hidden' ? 'on' : ''}" data-cat="hidden">🙈 已隐藏 (${hid.length})</button>` : ''}
      ${state.cats.map(c => `<button class="chip ${state.catFilter === c.id ? 'on' : ''}" data-cat="${c.id}">${c.icon} ${c.name}</button>`).join('')}
    </div>
    <div class="grid">
      ${feats.length === 0 ? '<div class="empty-tip" style="grid-column:1/-1"><span class="big">⭐</span>还没有收藏，去卡片右上角点一颗星吧</div>' : ''}
      ${feats.map(f => `
        <div class="card cat-${f.cat}" data-goto="${f.id}">
          <button class="fav ${favs.includes(f.id) ? 'on' : ''}" data-fav="${f.id}" title="${favs.includes(f.id) ? '取消收藏' : '收藏'}">${favs.includes(f.id) ? '★' : '☆'}</button>
          <button class="fav hided ${hid.includes(f.id) ? 'on' : ''}" data-hide="${f.id}" title="${hid.includes(f.id) ? '取消隐藏' : '隐藏（只在“已隐藏”分类可见）'}">${hid.includes(f.id) ? '🙈' : '🚫'}</button>
          <div class="icon">${f.icon}</div>
          <h3>${esc(f.title)}</h3>
          <div class="sub">${esc(f.sub)}</div>
          <div class="desc">${esc(f.desc)}</div>
          <div class="tags">${(f.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}<span class="tag">${catName(f.cat)}</span></div>
          <div class="go">开始创作 →</div>
        </div>`).join('')}
    </div>`;
  $$('#main .chip').forEach(ch => ch.onclick = () => { state.catFilter = ch.dataset.cat; renderHome(); });
  $$('#main .card').forEach(cd => cd.onclick = () => location.hash = '/f/' + cd.dataset.goto);
  $$('#main .hided').forEach(btn => btn.onclick = (e) => {
    e.stopPropagation();
    const id = btn.dataset.hide;
    let h = []; try { h = JSON.parse(localStorage.getItem('studioHidden') || '[]'); } catch { }
    const on = !h.includes(id);
    h = on ? [...h, id] : h.filter(x => x !== id);
    localStorage.setItem('studioHidden', JSON.stringify(h));
    if (!on) state.catFilter = 'all';
    renderHome();
    toast(on ? '已隐藏，可在「🙈 已隐藏」里找回' : '已取消隐藏', 'ok');
  });
  $$('#main .fav:not(.hided)').forEach(btn => btn.onclick = async (e) => {
    e.stopPropagation();
    const id = btn.dataset.fav;
    const on = !(state.favorites || []).includes(id);
    try {
      const r = await api('/api/favorites', { method: 'POST', body: JSON.stringify({ feature: id, on }) });
      state.favorites = r.favorites;
      renderHome();
      toast(on ? '已收藏，将排在最前面 ⭐' : '已取消收藏', 'ok');
    } catch (err) { toast('操作失败：' + err.message, 'err'); }
  });
}

/* ---------------- 工作室 ---------------- */
function defaultForm(f) {
  const d = f.defaults || {};
  const r0 = f.ratios ? f.ratios[0] : null;
  return {
    model: f.models?.[0]?.v || '', lora: d.lora || '', loraStrength: d.loraStrength ?? 0.85,
    prompt: '', negative: d.negative ?? '',
    w: r0 ? r0[1] : 1024, h: r0 ? r0[2] : 1024,
    mp: d.mp ?? null,
    steps: d.steps ?? 20, cfg: d.cfg ?? 7, guidance: d.guidance ?? 3.5, shift: d.shift ?? 3.1,
    sampler: d.sampler || 'euler', scheduler: d.scheduler || 'simple',
    batch: 1, seed: null, seedFixed: false,
    frames: d.frames ?? 49, fps: d.fps ?? 16, scale: d.scale ?? 2, quick: false,
    expand: f.expand ? f.expand[1] ?? 50 : 50,
    task: d.task || 'zh_vision',
    faceCount: d.faceCount ?? 300000, pbr: d.pbr !== false,
    videoFrames: d.videoFrames ?? 20, motionBucket: d.motionBucket ?? 100, threshold: d.threshold ?? 0.35,
    seconds: d.seconds ?? 5, turbo: d.turbo !== false, accel: 'turbo', duration: d.duration ?? 60, lyrics: '', voice: '', sizePct: 100, refSize: 'match',
    shot: f.pControls ? f.pControls.shots[0] : '', gender: '女性', age: d.age ?? 25, expr: '-',
    light: f.pControls ? f.pControls.lights[0] : '', hair: f.pControls ? f.pControls.hairs[0] : '', hairColor: f.pControls ? f.pControls.hairColors[0] : '',
    controlType: f.controls ? f.controls[0].v : 'openpose', strength: d.strength ?? 0.8, ctrlEnd: d.ctrlEnd ?? 0.6,
  };
}

function uploadZoneHtml(f, key, idx, label, video = false, audio = false) {
  return `
  <div class="field"><label>${esc(label)}</label>
    <div class="drop" data-slot="${key}" data-video="${video ? 1 : 0}" data-audio="${audio ? 1 : 0}"><span class="big">${video ? '🎬' : audio ? '🎵' : '🖼️'}</span>点击或拖拽${video ? '视频（MP4/WebM，≤40MB）' : audio ? '音频（MP3/WAV/FLAC 或视频文件，≤40MB）' : '图片'}到此处${video || audio ? '' : '<br><small style="color:var(--tx3)">自动压缩至 1536px 以内</small>'}</div>
    <input type="file" class="fileInput" data-slot="${key}" accept="${video ? 'video/*' : audio ? 'audio/*,video/*' : 'image/*'}" hidden>
    ${key === 'image' && f.inputs?.mask ? `<div id="maskRow" hidden style="margin-top:8px">
      <button class="mini-btn" id="editMask">✏️ 涂抹要重绘的区域</button>
      <span class="mask-badge" id="maskBadge" hidden>✓ 已添加蒙版</span></div>` : ''}
  </div>`;
}

function renderStudio() {
  const f = state.feature;
  if (!state.form[f.id]) state.form[f.id] = defaultForm(f);
  const F = state.form[f.id];
  state.uploads = {};

  const imgCount = f.inputs?.image ? (typeof f.inputs.image === 'number' ? f.inputs.image : 1) : 0;
  const audCount = f.inputs?.audio || 0;
  const vidCount = f.inputs?.video ? (typeof f.inputs.video === 'number' ? f.inputs.video : 1) : 0;
  const showPrompt = !NO_PROMPT.includes(f.kind);
  const showSteps = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'fluxFill', 'outpaint', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'controlnet', 'h3Image', 'portrait'].includes(f.kind);
  const showCfg = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'h3Image', 'portrait'].includes(f.kind);
  const showBatch = ['sd', 'flux', 'qwen', 'zimage', 'h3Image'].includes(f.kind);
  const showSampler = ['sd', 'flux', 'qwen', 'zimage', 'h3Image'].includes(f.kind);
  const showGuidance = f.hasGuidance || ['fluxFill', 'outpaint', 'controlnet'].includes(f.kind);
  const isTextOut = ['describe', 'tagger'].includes(f.kind);

  $('#main').innerHTML = `
    <button class="hist-tab" id="histTab">🗂 生成历史</button>
    <aside class="hist-side" id="histSide">
      <div class="hs-head"><b>🗂 生成历史</b><button class="mini-btn" id="histClose">✕ 收起</button></div>
      <div class="hs-tip">拖图片/视频/音频到上传槽即可作为输入</div>
      <div class="hist-list" id="histList"><span style="color:var(--tx3);font-size:11px">加载中…</span></div>
    </aside>
    <div class="studio">
      <aside class="panel form-panel cat-${f.cat}">
        <div class="back" id="backHome">← 返回功能广场</div>
        <h2><span class="icon">${f.icon}</span>${esc(f.title)}</h2>
        <div class="psub">${esc(f.sub)}</div>

        ${Array.from({ length: imgCount }, (_, i) => {
          const key = i === 0 ? 'image' : 'image' + (i + 1);
          const label = f.inputLabels?.[i] || (i === 0 ? '上传图片' : `上传图片 ${i + 1}`);
          return uploadZoneHtml(f, key, i, label);
        }).join('')}
        ${Array.from({ length: vidCount }, (_, i) => uploadZoneHtml(f, i === 0 ? 'video' : 'video' + (i + 1), i, f.videoLabels?.[i] || `上传视频 ${i + 1}`, true)).join('')}
        ${Array.from({ length: audCount }, (_, i) => {
          const key = i === 0 ? 'audio' : 'audio' + (i + 1);
          return uploadZoneHtml(f, key, i, f.audioLabels?.[i] || `参考音频 ${i + 1}`, false, true);
        }).join('')}

        ${showPrompt ? `
        <div class="field"><label>${f.kind === 'svd' ? '提示词（SVD 不读文本，可留空）' : esc(f.promptLabel || '提示词')} <button class="opt-mini" id="promptOpt" title="用 AI 优化提示词（中英可选）">✨ 优化</button></label>
          <textarea id="prompt" placeholder="${esc(f.promptPlaceholder || '用文字描述你想生成的画面，中英文皆可…')}">${esc(F.prompt)}</textarea>
        </div>` : ''}

        ${f.lyrics ? `
        <div class="field"><label>${f.lyricsLabel || '歌词 <small style="color:var(--tx3)">[verse] [chorus] [bridge] 标记段落 · 留空 = 纯音乐</small>'}</label>
          <textarea id="lyrics" rows="6" placeholder="${esc(f.lyricsPlaceholder || '[verse]&#10;……&#10;[chorus]&#10;……')}">${esc(F.lyrics)}</textarea></div>` : ''}
        ${f.voices ? `
        <div class="field"><label>${esc(f.voiceLabel || '音色')} <small style="color:var(--tx3)">来自本机音色库 · 用「音色生成」可造新音色</small></label>
          <select id="voice"><option>加载中…</option></select></div>` : ''}

        ${f.pControls ? `
        <div class="row2">
          <div class="field"><label>镜头</label><select id="shot">${f.pControls.shots.map(o => `<option ${o === F.shot ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
          <div class="field"><label>性别</label><select id="gender">${['女性', '男性'].map(o => `<option ${o === F.gender ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label>年龄 <span class="val" id="ageVal">${F.age}</span></label>
          <input type="range" id="age" min="18" max="90" value="${F.age}"></div>
        <div class="row2">
          <div class="field"><label>表情</label><select id="expr">${f.pControls.exprs.map(o => `<option ${o === F.expr ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
          <div class="field"><label>灯光</label><select id="light">${f.pControls.lights.map(o => `<option ${o === F.light ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
        </div>
        <div class="row2">
          <div class="field"><label>发型</label><select id="hair">${f.pControls.hairs.map(o => `<option ${o === F.hair ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
          <div class="field"><label>发色</label><select id="hairColor">${f.pControls.hairColors.map(o => `<option ${o === F.hairColor ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
        </div>` : ''}

        ${['sd', 'flux', 'qwen'].includes(f.kind) ? `
        <div class="field"><details ${F.negative && F.negative !== f.defaults.negative ? 'open' : ''}>
          <summary style="font-size:12.5px;color:var(--tx2);cursor:pointer;margin-bottom:6px">负向提示词</summary>
          <textarea id="negative" style="min-height:60px" placeholder="不想出现的内容">${esc(F.negative)}</textarea>
        </details></div>` : ''}

        ${f.models && f.models.length > 1 ? `
        <div class="field"><label>模型</label><select id="model">
          ${f.models.map(m => `<option value="${esc(m.v)}" ${m.v === F.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
        </select></div>` : ''}

        ${f.kind === 'describe' ? `
        <div class="field"><label>识别模式</label><select id="task">
          <option value="zh_vision" ${F.task === 'zh_vision' ? 'selected' : ''}>中文详述 · Qwen 视觉大模型</option>
          <option value="more_detailed_caption" ${F.task === 'more_detailed_caption' ? 'selected' : ''}>超详细英文（Florence2 快）</option>
          <option value="detailed_caption" ${F.task === 'detailed_caption' ? 'selected' : ''}>详细英文（Florence2）</option>
          <option value="caption" ${F.task === 'caption' ? 'selected' : ''}>一句话英文（Florence2）</option>
          <option value="dense_region_caption" ${F.task === 'dense_region_caption' ? 'selected' : ''}>区域密集描述（英文）</option>
        </select></div>` : ''}

        ${f.kind === 'tagger' ? `
        <div class="field"><label>标签阈值 <span class="val" id="thresholdVal">${F.threshold}</span></label>
          <input type="range" id="threshold" min="0.05" max="0.9" step="0.05" value="${F.threshold}"></div>` : ''}

        ${f.controls ? `
        <div class="field"><label>控制类型</label><select id="controlType">
          ${f.controls.map(c => `<option value="${c.v}" ${c.v === F.controlType ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select></div>
        <div class="row2">
          <div class="field"><label>控制强度 <span class="val" id="strengthVal">${F.strength}</span></label>
            <input type="range" id="strength" min="0.2" max="1.5" step="0.05" value="${F.strength}"></div>
          <div class="field"><label>作用终点 <span class="val" id="ctrlEndVal">${F.ctrlEnd}</span></label>
            <input type="range" id="ctrlEnd" min="0.2" max="1" step="0.05" value="${F.ctrlEnd}"></div>
        </div>` : ''}

        ${f.expand ? `
        <div class="field"><label>扩展幅度（四周各向外扩）</label><div class="ratio-grid" id="expandGrid">
          ${f.expand.map(e => `<button class="ratio-btn ${e === F.expand ? 'on' : ''}" data-e="${e}">+${e}%<small>画布</small></button>`).join('')}
        </div></div>` : ''}

        ${f.loras ? `
        <div class="field"><label>风格 LoRA</label><select id="lora">
          ${f.kind === 'tryon' ? '' : '<option value="">不加载</option>'}
          ${f.loras.map(l => `<option value="${esc(l.v)}" ${l.v === F.lora ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}
        </select></div>
        <div class="field" id="loraStrRow" ${F.lora ? '' : 'hidden'}>
          <label>LoRA 强度 <span class="val" id="loraStrengthVal">${F.loraStrength}</span></label>
          <input type="range" id="loraStrength" min="0" max="1.5" step="0.05" value="${F.loraStrength}">
        </div>` : ''}

        ${f.quickLora ? `
        <div class="field"><label class="switch"><input type="checkbox" id="quick" ${F.quick ? 'checked' : ''}><span class="track"></span>${f.quickNote || '4 步极速模式（Lightning）'}</label></div>` : ''}

        ${f.ratios ? `
        <div class="field"><label>画面比例${f.mp ? ' · 分辨率按官方百万像素档位' : ''}</label><div class="ratio-grid" id="ratioGrid">
          ${f.ratios.map(([label, w, h]) => `<button class="ratio-btn ${(w && h) ? (F.w > 0 && F.h > 0 && Math.abs(F.w * h - F.h * w) < Math.max(1, F.h * w) * 0.03 ? 'on' : '') : (!F.w && !F.h ? 'on' : '')}" data-w="${w}" data-h="${h}">${label}${f.mp ? '' : `<small>${w ? `${w}×${h}` : '跟随原图'}</small>`}</button>`).join('')}
        </div>
        ${f.mp ? `
        <label style="margin-top:10px">分辨率（百万像素）<span class="val" id="mpSizeVal">${F.w}×${F.h}</span></label>
        <div class="ratio-grid" id="mpGrid">
          ${f.mp.map(m => `<button class="ratio-btn ${F.mp === m ? 'on' : ''}" data-mp="${m}">${m}<small>MP</small></button>`).join('')}
        </div>` : ''}
        ${f.mp ? '' : `
        <div class="row2" style="margin-top:10px">
          <div class="field" style="margin:0"><label>自定义宽 <span class="val">8 的倍数</span></label><input type="number" id="custW" min="256" max="4096" step="8" value="${F.w}"></div>
          <div class="field" style="margin:0"><label>自定义高 <span class="val">8 的倍数</span></label><input type="number" id="custH" min="256" max="4096" step="8" value="${F.h}"></div>
        </div>
        <label style="margin-top:10px">快捷分辨率 <span class="val">按当前比例等比缩放到长边</span></label>
        <div class="ratio-grid" id="kGrid">
          ${[1, 2, 3, 4].map(k => `<button class="ratio-btn" data-long="${k * 1024}">${k}k<small>${k * 1024}px</small></button>`).join('')}
        </div>
        <div class="field" style="margin-top:10px"><label>尺寸滑杆（等比缩放） <span class="val" id="sizeVal">${F.sizePct ?? 100}%</span></label>
          <input type="range" id="sizeScale" min="50" max="200" step="5" value="${F.sizePct ?? 100}"></div>`}
        </div>` : ''}

        ${f.durations ? `
        <div class="field"><label>最长时长</label><select id="duration">
          ${f.durations.map(s => `<option value="${s}" ${s === F.duration ? 'selected' : ''}>${s >= 60 ? Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '') : s + ' 秒'}</option>`).join('')}</select></div>` : ''}

        ${f.seconds ? `
        <div class="row2">
          <div class="field"><label>视频时长</label><select id="seconds">
            ${f.seconds.map(s => `<option value="${s}" ${s === F.seconds ? 'selected' : ''}>${s} 秒</option>`).join('')}</select></div>
          <div class="field"><label>加速方式</label><div class="ratio-grid" id="accelGrid">
            <button class="ratio-btn ${F.accel === 'pika' || F.accel === 'off' ? '' : 'on'}" data-a="turbo">⚡ 官方 Turbo<small>${f.kind === 'h3RefV' ? '4' : '8'} 步</small></button>
            <button class="ratio-btn ${F.accel === 'pika' ? 'on' : ''}" data-a="pika">🟣 Pika Flex<small>INT8 注意力</small></button>
            <button class="ratio-btn ${F.accel === 'off' ? 'on' : ''}" data-a="off">🐢 原速<small>20 步</small></button>
          </div></div>
        </div>
        <div style="font-size:11px;color:var(--tx3);margin-top:-6px">关闭 Turbo = 20 步高质量模式</div>` : ''}

        ${f.refModes ? `
        <div class="field"><label>参考图清晰度</label><select id="refSize">
          <option value="match" ${F.refSize === 'match' ? 'selected' : ''}>match · 参考图缩到与输出同面积（快）</option>
          <option value="max" ${F.refSize === 'max' ? 'selected' : ''}>max · 保留 2048px 细节（角色最像，慢数倍）</option>
        </select></div>` : ''}

        ${f.scales ? `
        <div class="field"><label>放大倍率</label><div class="ratio-grid" id="scaleGrid">
          ${f.scales.map(s => `<button class="ratio-btn ${s === F.scale ? 'on' : ''}" data-s="${s}">${s}x<small>超分辨率</small></button>`).join('')}
        </div></div>` : ''}

        ${f.frames ? `
        <div class="row2">
          <div class="field"><label>时长</label><select id="frames">
            ${f.frames.map(fr => `<option value="${fr}" ${fr === F.frames ? 'selected' : ''}>${fr} 帧 ≈ ${(fr / F.fps).toFixed(1)} 秒</option>`).join('')}
          </select></div>
          <div class="field"><label>帧率</label><select id="fps">
            ${f.fpsOptions.map(fp => `<option value="${fp}" ${fp === F.fps ? 'selected' : ''}>${fp} fps</option>`).join('')}
          </select></div>
        </div>` : ''}

        ${f.motion ? `
        <div class="row2">
          <div class="field"><label>帧数 <span class="val" id="videoFramesVal">${F.videoFrames}</span></label>
            <input type="range" id="videoFrames" min="14" max="25" value="${F.videoFrames}"></div>
          <div class="field"><label>运动幅度 <span class="val" id="motionBucketVal">${F.motionBucket}</span></label>
            <input type="range" id="motionBucket" min="20" max="200" value="${F.motionBucket}"></div>
        </div>` : ''}

        ${f.kind === 'hunyuan3d' ? `
        <div class="field"><label>模型面数 <span class="val" id="faceCountVal">${(F.faceCount / 10000).toFixed(1)} 万</span></label>
          <input type="range" id="faceCount" min="30000" max="1500000" step="10000" value="${F.faceCount}"></div>
        <div class="field"><label class="switch"><input type="checkbox" id="pbr" ${F.pbr ? 'checked' : ''}><span class="track"></span>PBR 材质贴图（更真实，稍慢）</label></div>` : ''}

        ${showSteps ? `
        <div class="field"><label>采样步数 <span class="val" id="stepsVal">${F.steps}</span></label>
          <input type="range" id="steps" min="1" max="60" value="${F.steps}"></div>` : ''}

        ${showCfg ? `
        <div class="field"><label>CFG 提示词引导 <span class="val" id="cfgVal">${F.cfg}</span></label>
          <input type="range" id="cfg" min="0.5" max="16" step="0.5" value="${F.cfg}"></div>` : ''}

        ${(f.hasGuidance || showGuidance) ? `
        <div class="field"><label>Guidance <span class="val" id="guidanceVal">${F.guidance}</span></label>
          <input type="range" id="guidance" min="${f.kind === 'fluxFill' || f.kind === 'outpaint' ? 10 : 1}" max="40" step="0.5" value="${F.guidance}"></div>` : ''}

        ${f.hasShift ? `
        <div class="field"><label>Flow Shift <span class="val" id="shiftVal">${F.shift}</span></label>
          <input type="range" id="shift" min="1" max="6" step="0.1" value="${F.shift}"></div>` : ''}

        ${showSampler ? `
        <div class="row2">
          <div class="field"><label>采样器</label><select id="sampler">
            ${state.samplers.map(s => `<option ${s === F.sampler ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="field"><label>调度器</label><select id="scheduler">
            ${state.schedulers.map(s => `<option ${s === F.scheduler ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        </div>` : ''}

        ${showBatch ? `
        <div class="row2">
          <div class="field"><label>出图张数</label><select id="batch">${[1, 2, 3, 4].map(n => `<option ${n === F.batch ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
          <div class="field"><label>种子</label>
            <div style="display:flex;gap:6px">
              <input type="number" id="seed" placeholder="随机" value="${F.seed ?? ''}" ${F.seedFixed ? '' : 'disabled'} style="flex:1">
              <button class="mini-btn" id="dice" title="随机种子">🎲</button>
            </div>
            <label class="switch" style="margin-top:6px"><input type="checkbox" id="seedFixed" ${F.seedFixed ? 'checked' : ''}><span class="track"></span>固定种子</label>
          </div>
        </div>` : ''}

        <div class="gen-bar">
          <button class="btn primary" id="genBtn" style="flex:1;justify-content:center">🚀 ${isTextOut ? '开始识别' : f.kind === 'hunyuan3d' ? '生成 3D 模型' : f.kind === 'music' ? '生成音乐' : ['h3Video', 'h3T2V', 'h3RefV'].includes(f.kind) ? '生成视频' : '开始生成'}</button>
        </div>
        <div class="hint" style="margin-top:8px;font-size:11.5px;color:var(--tx3)">Ctrl / ⌘ + Enter 快速执行 · 首次加载大模型需 1-3 分钟</div>
      </aside>
      <div class="splitter" id="splitter" title="拖动调整左右比例"></div>

      <section class="stage panel cat-${f.cat}" id="stage">
        <div class="stage-empty"><span><span class="big">${f.icon}</span>${isTextOut ? '上传图片，点击「开始识别」' : f.kind === 'hunyuan3d' ? '上传一张图，获得可下载的 GLB 3D 模型' : '配置好左侧参数，点击「开始生成」'}<br>结果会出现在这里</span></div>
      </section>
    </div>
    <div class="panel" style="margin-top:22px">
      <h2 style="font-size:15px;margin-bottom:12px">🕘 本功能历史</h2>
      <div class="hist-strip" id="histStrip"><span style="color:var(--tx3);font-size:12px">加载中…</span></div>
    </div>`;

  wireForm(f);
  wireSplitter();
  wireStageResize();
  /* 抽屉提升到 body：main 的 z-index 堆叠上下文会让 topbar 盖住抽屉头部的收起按钮 */
  document.querySelectorAll('body > .hist-side, body > .hist-tab').forEach(e => e.remove());
  const hs = $('#histSide'), ht = $('#histTab');
  if (hs) document.body.appendChild(hs);
  if (ht) document.body.appendChild(ht);
  wireHistDrawer();
  loadHistStrip(f);
  loadHistSide();
}

let drawerGlobalWired = false;
function closeDrawer() {
  const side = document.getElementById('histSide'), tab = document.getElementById('histTab');
  if (!side || !side.classList.contains('open')) return;
  side.classList.remove('open');
  if (tab) { tab.style.opacity = '1'; tab.style.pointerEvents = ''; }
}
function wireHistDrawer() {
  const side = $('#histSide'), tab = $('#histTab'), close = $('#histClose');
  if (!side || !tab) return;
  const set = (on) => { side.classList.toggle('open', on); tab.style.opacity = on ? '0' : '1'; tab.style.pointerEvents = on ? 'none' : ''; };
  tab.onclick = () => set(true);
  close.onclick = () => set(false);
  if (!drawerGlobalWired) {
    drawerGlobalWired = true;
    /* 点抽屉外任意处收起（pointerdown 捕获：拖拽/文本选择不会误触发） */
    document.addEventListener('pointerdown', e => {
      const s = document.getElementById('histSide');
      if (s && s.classList.contains('open') && !s.contains(e.target) && !(e.target.closest && e.target.closest('.hist-tab'))) closeDrawer();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  }
}

/* ---------------- 左侧全局历史栏（可拖图到上传槽） ---------------- */
async function loadHistSide() {
  const box = $('#histList'); if (!box) return;
  try {
    const r = await api('/api/history?limit=60');
    const items = r.history.filter(e => e.status !== 'deleted' && e.results?.length);
    if (!items.length) { box.innerHTML = '<span style="color:var(--tx3);font-size:11px">还没有历史作品</span>'; return; }
    box.innerHTML = items.map(e => {
      const img = e.results.find(x => x.kind === 'image');
      const vid = e.results.find(x => x.kind === 'video');
      const th = img || vid;
      return `<div class="hitem" data-id="${e.id}" ${th || e.results.find(x => x.kind === 'audio') ? 'draggable="true"' : ''}>
        ${img ? `<img src="${fileUrl(img)}" loading="lazy">` : vid ? `<video src="${fileUrl(vid)}" muted preload="metadata"></video>` : `<div class="hicon">${{ model: '🧊', audio: '🎵' }[e.results[0].kind] || '📝'}</div>`}
        <div class="cap">${esc(e.featureTitle || e.feature)} · ${fmtTime(e.createdAt)}</div>
      </div>`;
    }).join('');
    $$('.hitem', box).forEach(el => {
      const e = items.find(x => x.id === el.dataset.id);
      const img = e.results.find(x => x.kind === 'image');
      const vid = e.results.find(x => x.kind === 'video');
      const aud = e.results.find(x => x.kind === 'audio');
      const res = img || vid || aud;
      el.addEventListener('dragstart', ev => {
        if (!res) { ev.preventDefault(); return; }
        ev.dataTransfer.setData('text/studio-ref', JSON.stringify({ name: res.name, subfolder: res.subfolder, kind: res.kind }));
        if (img) ev.dataTransfer.setData('text/studio-img', JSON.stringify({ name: img.name, subfolder: img.subfolder }));
        ev.dataTransfer.effectAllowed = 'copy';
        el.classList.add('drag');
      });
      el.addEventListener('dragend', () => el.classList.remove('drag'));
      el.addEventListener('click', () => openLightbox({ results: e.results, idx: 0, feature: state.features.find(x => x.id === e.feature) || { title: e.featureTitle }, params: e.params, entry: e }));
    });
  } catch { box.innerHTML = '<span style="color:var(--tx3);font-size:11px">加载失败</span>'; }
}

function updateZonePreview(slot) {
  const r = state.uploads[slot]; if (!r) return;
  const zone = $(`.drop[data-slot="${slot}"]`); if (!zone) return;
  zone.innerHTML = `<img class="prev" src="${r.dataUrl}"><div>${esc(r.name)} · ${r.w}×${r.h}</div>
    <div class="chrow"><button class="mini-btn reup">重新上传</button></div>`;
  $('.reup', zone).onclick = (e) => { e.stopPropagation(); $(`.fileInput[data-slot="${slot}"]`).click(); };
  if (slot === 'image') {
    const mr = $('#maskRow'); if (mr) mr.hidden = false;
    const mb = $('#maskBadge'); if (mb) mb.hidden = true;
  }
}

async function applyHistoryToSlot(slot, ref, isVid = false, isAud = false) {
  try {
    const ext = (ref.name.match(/\.(\w+)$/) || [, ''])[1].toLowerCase();
    const kind = ref.kind || (['mp4', 'webm', 'mov', 'mkv'].includes(ext) ? 'video' : ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'].includes(ext) ? 'audio' : 'image');
    if (isVid && kind !== 'video') return toast('这个槽需要视频素材 🎬', 'err');
    if (isAud && kind !== 'audio' && kind !== 'video') return toast('这个槽需要音频素材 🎵', 'err');
    if (!isVid && !isAud && kind !== 'image') return toast('视频/音频请拖到对应的上传槽', 'err');
    const blob = await (await fetch(fileUrl(ref))).blob();
    if (kind !== 'image') return handleFile(new File([blob], ref.name, { type: blob.type || kind + '/' + ext }), slot, isVid, isAud);
    const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
    const dims = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = rej; im.src = dataUrl; });
    state.uploads[slot] = { dataUrl, w: dims.w, h: dims.h, name: ref.name.replace(/\.\w+$/, '.png') };
    if (slot === 'image') state.uploads.mask = null;
    updateZonePreview(slot);
    toast('已载入历史图到上传槽 🖼️', 'ok');
  } catch (e) { toast('载入失败：' + e.message, 'err'); }
}

/* 结果区宽高拖拽记忆（原生 resize 握把 + ResizeObserver） */
function wireStageResize() {
  const st = $('#stage');
  if (!st) return;
  if (state.stageH) st.style.height = state.stageH + 'px';
  if (state.stageW) st.style.width = state.stageW + 'px';
  if (window.ResizeObserver) {
    const cs = getComputedStyle(st);
    const px = (v) => parseFloat(v) || 0;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.target !== st) continue;
        const h = Math.round(e.contentRect.height + px(cs.paddingTop) + px(cs.paddingBottom));
        const w = Math.round(e.contentRect.width + px(cs.paddingLeft) + px(cs.paddingRight));
        let changed = false;
        if (Math.abs((state.stageH || 0) - h) > 2) { state.stageH = h; changed = true; }
        if (Math.abs((state.stageW || 0) - w) > 2) { state.stageW = w; changed = true; }
        if (changed) { try { localStorage.setItem('studioStageH', String(state.stageH)); localStorage.setItem('studioStageW', String(state.stageW)); } catch { } }
      }
    });
    ro.observe(st);
    window._stageRO = ro;
  }
}

/* 左右面板拖拽分隔条（宽度记忆在 localStorage） */
function wireSplitter() {
  const sp = $('#splitter'), studio = $('.studio');
  if (!sp || !studio) return;
  if (state.formW) studio.style.setProperty('--fw', state.formW + 'px');
  sp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sp.classList.add('drag');
    const startX = e.clientX, startW = studio.querySelector('.form-panel').getBoundingClientRect().width;
    const move = (ev) => {
      const w = Math.min(Math.max(300, startW + ev.clientX - startX), Math.min(860, window.innerWidth - 480));
      state.formW = w;
      studio.style.setProperty('--fw', w + 'px');
    };
    const up = () => {
      sp.classList.remove('drag');
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      try { localStorage.setItem('studioFormW', String(state.formW)); } catch { }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
}

function wireForm(f) {
  const F = state.form[f.id];
  const on = (id, ev, fn) => { const el = $('#' + id); if (el) el.addEventListener(ev, fn); };
  const set = (k, v) => { F[k] = v; };

  $('#backHome').onclick = () => location.hash = '/';
  on('prompt', 'input', e => set('prompt', e.target.value));
  { const po = $('#promptOpt'); if (po) po.onclick = () => openPromptOptimize(() => $('#prompt').value, (t) => { const ta = $('#prompt'); ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); }); }
  on('negative', 'input', e => set('negative', e.target.value));
  on('model', 'change', e => set('model', e.target.value));
  on('frames', 'change', e => set('frames', +e.target.value));
  on('fps', 'change', e => set('fps', +e.target.value));
  on('batch', 'change', e => set('batch', +e.target.value));
  on('task', 'change', e => set('task', e.target.value));
  on('pbr', 'change', e => set('pbr', e.target.checked));
  on('quick', 'change', e => { set('quick', e.target.checked); if (e.target.checked) toast('极速模式：4 步 / CFG 1', 'ok'); });
  on('lyrics', 'input', e => set('lyrics', e.target.value));
  if (f.voices) {
    const vs = document.getElementById('voice');
    if (vs) {
      const fill = list => {
        if (!vs.isConnected) return;
        vs.innerHTML = list.map(v => `<option ${v === F.voice ? 'selected' : ''}>${esc(v.replace(/\.wav$/i, ''))}</option>`).join('');
        if (!F.voice && list.length) { set('voice', list[0]); vs.value = list[0].replace(/\.wav$/i, ''); }
      };
      if (window._voiceList && window._voiceList.length) fill(window._voiceList);
      else fetch('/api/voices').then(r => r.json()).then(d => {
        window._voiceList = (d && d.voices) || [];
        fill(window._voiceList);
        if (!window._voiceList.length) vs.innerHTML = '<option value="">（音色库为空，先用「音色生成」）</option>';
      }).catch(() => { if (vs.isConnected) vs.innerHTML = '<option value="">（音色库加载失败）</option>'; });
      vs.onchange = () => set('voice', vs.value + (/\.wav$/i.test(vs.value) ? '' : '.wav'));
    }
  }
  on('duration', 'change', e => set('duration', +e.target.value));
  on('seconds', 'change', e => set('seconds', +e.target.value));
  $$('#accelGrid .ratio-btn').forEach(b => b.onclick = () => {
    $$('#accelGrid .ratio-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
    F.accel = b.dataset.a; F.turbo = F.accel !== 'off';
  });
  on('refSize', 'change', e => set('refSize', e.target.value));
  ['shot', 'gender', 'expr', 'light', 'hair', 'hairColor'].forEach(id => on(id, 'change', e => set(id, e.target.value)));

  const bindRange = (id, key, fmt) => on(id, 'input', e => {
    set(key, +e.target.value);
    const vEl = $('#' + id + 'Val'); if (vEl) vEl.textContent = fmt ? fmt(+e.target.value) : e.target.value;
  });
  bindRange('steps', 'steps'); bindRange('cfg', 'cfg'); bindRange('guidance', 'guidance');
  bindRange('shift', 'shift'); bindRange('loraStrength', 'loraStrength');
  bindRange('threshold', 'threshold'); bindRange('videoFrames', 'videoFrames'); bindRange('motionBucket', 'motionBucket');
  bindRange('strength', 'strength'); bindRange('ctrlEnd', 'ctrlEnd');
  bindRange('faceCount', 'faceCount', v => (v / 10000).toFixed(1) + ' 万');
  bindRange('age', 'age');
  on('controlType', 'change', e => set('controlType', e.target.value));

  on('sampler', 'change', e => set('sampler', e.target.value));
  on('scheduler', 'change', e => set('scheduler', e.target.value));
  on('lora', 'change', e => {
    set('lora', e.target.value);
    const row = $('#loraStrRow'); if (row) row.hidden = !e.target.value;
  });
  on('seedFixed', 'change', e => {
    set('seedFixed', e.target.checked);
    const inp = $('#seed'); inp.disabled = !e.target.checked;
    if (e.target.checked && !inp.value) { const v = Math.floor(Math.random() * 1e15); inp.value = v; set('seed', v); }
  });
  on('seed', 'input', e => set('seed', e.target.value === '' ? null : +e.target.value));
  on('dice', 'click', () => { const v = Math.floor(Math.random() * 1e15); set('seed', v); const inp = $('#seed'); if (inp) inp.value = v; });

  /* MiniMax 官方档位：w=ceil(√(MP·ar)/32)·32，h=取整到 32 */
  const mpWH = (arW, arH, mp) => { const ar = arW / arH; const w = Math.ceil(Math.sqrt(mp * 1e6 * ar) / 32) * 32; const h = Math.max(32, Math.round(w / ar / 32) * 32); return [w, h]; };
  $$('#ratioGrid .ratio-btn').forEach(b => b.onclick = () => {
    $$('#ratioGrid .ratio-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
    let w = +b.dataset.w, h = +b.dataset.h;
    if (f.mp && F.mp) { const d = mpWH(w, h, F.mp); w = d[0]; h = d[1]; }
    {
      /* 切换比例时保留当前分辨率级别：按新比例等比缩放（含 mp 档位卡片），而不是回到默认值 */
      const cur = Math.max(F.w || 0, F.h || 0), defLong = Math.max(w, h);
      if (cur > 0 && defLong > 0 && Math.abs(cur - defLong) > 32) { const s = cur / defLong, r8 = v => Math.max(256, Math.min(4096, Math.round(v / 8) * 8)); w = r8(w * s); h = r8(h * s); }
      if (f.mp && F.mp) { const mv = $('#mpSizeVal'); if (mv) mv.textContent = `${w}×${h}`; }
    }
    set('w', w); set('h', h);
    F.ratioBase = [F.w, F.h]; F.sizePct = 100;
    const ss = $('#sizeScale'); if (ss) ss.value = 100;
    const sv = $('#sizeVal'); if (sv) sv.textContent = '100%';
    const cw = $('#custW'), ch = $('#custH'); if (cw) cw.value = F.w; if (ch) ch.value = F.h;
  });
  $$('#mpGrid .ratio-btn').forEach(b => b.onclick = () => {
    $$('#mpGrid .ratio-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
    F.mp = +b.dataset.mp;
    const rb = $('#ratioGrid .ratio-btn.on') || $('#ratioGrid .ratio-btn');
    let w = F.w, h = F.h;
    if (rb) { [w, h] = mpWH(+rb.dataset.w, +rb.dataset.h, F.mp); }
    set('w', w); set('h', h);
    F.ratioBase = [w, h];
    const mv = $('#mpSizeVal'); if (mv) mv.textContent = `${w}×${h}`;
  });
  const syncCustom = () => {
    const cw = $('#custW'), ch = $('#custH'); if (!cw || !ch) return;
    let w = Math.round(+cw.value / 8) * 8, h = Math.round(+ch.value / 8) * 8;
    w = Math.min(4096, Math.max(256, w || 1024)); h = Math.min(4096, Math.max(256, h || 1024));
    set('w', w); set('h', h);
    F.ratioBase = [w, h]; F.sizePct = 100;
    const ss = $('#sizeScale'); if (ss) ss.value = 100;
    const sv = $('#sizeVal'); if (sv) sv.textContent = '100%';
    $$('#ratioGrid .ratio-btn').forEach(x => { const ow = +x.dataset.w, oh = +x.dataset.h; x.classList.toggle('on', (ow && oh) ? Math.abs(w * oh - h * ow) < Math.max(1, h * ow) * 0.03 : (!w && !h)); });
  };
  /* 尺寸滑杆：按当前比例等比缩放宽高（50%~200%） */
  on('sizeScale', 'input', e => {
    const pct = +e.target.value; F.sizePct = pct;
    let base = F.ratioBase || [F.w, F.h];
    if (!(base[0] > 0 && base[1] > 0)) { const u = state.uploads.image; if (u && u.w > 0 && u.h > 0) base = [u.w, u.h]; else base = [1024, 1024]; }
    const r8 = v => Math.max(256, Math.min(4096, Math.round(v * pct / 100 / 8) * 8));
    set('w', r8(base[0])); set('h', r8(base[1]));
    const sv = $('#sizeVal'); if (sv) sv.textContent = pct + '%';
    const cw = $('#custW'), ch = $('#custH'); if (cw) cw.value = F.w; if (ch) ch.value = F.h;
  });
  on('custW', 'change', syncCustom);
  on('custH', 'change', syncCustom);
  $$('#kGrid .ratio-btn').forEach(b => b.onclick = async () => {
    const long = +b.dataset.long;
    let w0 = F.ratioBase ? F.ratioBase[0] : F.w, h0 = F.ratioBase ? F.ratioBase[1] : F.h;
    if (!(w0 > 0 && h0 > 0)) {
      /* 「原图」比例：以输入图真实比例为基准 */
      const u = state.uploads.image;
      if (u && u.w > 0 && u.h > 0) { w0 = u.w; h0 = u.h; }
      else if (u && u.dataUrl) { const d = await new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(null); im.src = u.dataUrl; }); if (d) { w0 = d.w; h0 = d.h; } }
    }
    w0 = w0 > 0 ? w0 : 1024; h0 = h0 > 0 ? h0 : 1024;
    const r8 = v => Math.max(256, Math.min(4096, Math.round(v / 8) * 8));
    const s = long / Math.max(w0, h0);
    let nw = r8(w0 * s), nh = r8(h0 * s);
    if (nw >= nh) nw = r8(long); else nh = r8(long);
    set('w', nw); set('h', nh);
    F.ratioBase = [nw, nh]; F.sizePct = 100;
    const ss = $('#sizeScale'); if (ss) ss.value = 100;
    const sv = $('#sizeVal'); if (sv) sv.textContent = '100%';
    const cw = $('#custW'), ch2 = $('#custH'); if (cw) cw.value = nw; if (ch2) ch2.value = nh;
    $$('#ratioGrid .ratio-btn').forEach(x => x.classList.remove('on'));
    $$('#kGrid .ratio-btn').forEach(x => x.classList.toggle('on', x === b));
  });
  $$('#scaleGrid .ratio-btn').forEach(b => b.onclick = () => {
    $$('#scaleGrid .ratio-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
    set('scale', +b.dataset.s);
  });
  $$('#expandGrid .ratio-btn').forEach(b => b.onclick = () => {
    $$('#expandGrid .ratio-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
    set('expand', +b.dataset.e);
  });

  /* 上传槽位（文件 + 历史图拖入） */
  $$('.drop').forEach(zone => {
    const slot = zone.dataset.slot;
    const isVid = zone.dataset.video === '1';
    const isAud = zone.dataset.audio === '1';
    const fin = $(`.fileInput[data-slot="${slot}"]`);
    zone.onclick = () => fin.click();
    zone.ondragover = e => { e.preventDefault(); zone.classList.add('dropover'); };
    zone.ondragleave = () => zone.classList.remove('dropover');
    zone.ondrop = e => {
      e.preventDefault(); zone.classList.remove('dropover');
      const hist = e.dataTransfer.getData('text/studio-ref') || e.dataTransfer.getData('text/studio-img');
      if (hist) { try { applyHistoryToSlot(slot, JSON.parse(hist), isVid, isAud); } catch { } return; }
      if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0], slot, isVid, isAud);
    };
    fin.onchange = () => fin.files[0] && handleFile(fin.files[0], slot, isVid, isAud);
  });
  $('#editMask')?.addEventListener('click', openMaskEditor);

  $('#genBtn').addEventListener('click', generate);
  document.addEventListener('keydown', ctrlEnter);
  function ctrlEnter(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.feature === f) generate();
  }
}

async function handleFile(file, slot = 'image', isVideo = false, isAudio = false) {
  try {
    if (isVideo || isAudio) {
      if (file.size > 40 * 1024 * 1024) return toast('文件请控制在 40MB 以内', 'err');
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      const keepExt = isAudio ? /\.(mp3|wav|m4a|aac|ogg|flac|opus|mp4|webm|mov)$/i.test(file.name) : true;
      state.uploads[slot] = { dataUrl, name: keepExt ? file.name : file.name.replace(/\.\w+$/, isAudio ? '.mp3' : '.png'), w: 0, h: 0 };
      const zone = $(`.drop[data-slot="${slot}"]`);
      zone.innerHTML = `<div style="font-size:34px;margin-bottom:6px">${isAudio ? '🎵' : '🎬'}</div><b>${esc(file.name)}</b><br><small style="color:var(--tx3)">${(file.size / 1024 / 1024).toFixed(1)} MB · 点击重新选择</small>`;
      return;
    }
    const r = await shrinkToDataUrl(file, 1536);
    state.uploads[slot] = r;
    if (slot === 'image') state.uploads.mask = null;
    const zone = $(`.drop[data-slot="${slot}"]`);
    zone.innerHTML = `<img class="prev" src="${r.dataUrl}"><div>${esc(file.name)} · ${r.w}×${r.h}</div>
      <div class="chrow"><button class="mini-btn reup">重新上传</button></div>`;
    $('.reup', zone).onclick = (e) => { e.stopPropagation(); $(`.fileInput[data-slot="${slot}"]`).click(); };
    if (slot === 'image') {
      const mr = $('#maskRow'); if (mr) mr.hidden = false;
      const mb = $('#maskBadge'); if (mb) mb.hidden = true;
    }
  } catch (e) { toast('文件读取失败: ' + e.message, 'err'); }
}

/* ---------------- 蒙版编辑器 ---------------- */
let maskCtx = null, maskTrueCtx = null, maskDrawing = false, maskMode = 'brush', maskSize = 42;
function openMaskEditor() {
  const up = state.uploads.image;
  if (!up) return toast('请先上传图片', 'err');
  const modal = $('#maskModal'); modal.hidden = false;
  const cv = $('#maskCanvas');
  const maxW = Math.min(880, window.innerWidth - 80), maxH = window.innerHeight - 200;
  const sc = Math.min(maxW / up.w, maxH / up.h, 1);
  cv.width = Math.round(up.w * sc); cv.height = Math.round(up.h * sc);
  cv._true = document.createElement('canvas'); cv._true.width = up.w; cv._true.height = up.h;
  maskCtx = cv.getContext('2d'); maskTrueCtx = cv._true.getContext('2d');
  const img = new Image();
  img.onload = () => { maskCtx.drawImage(img, 0, 0, cv.width, cv.height); maskCtx.globalAlpha = 1; };
  img.src = up.dataUrl;

  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height];
  };
  const stroke = (e) => {
    if (!maskDrawing) return;
    const [x, y] = pos(e);
    maskCtx.globalCompositeOperation = maskMode === 'brush' ? 'source-over' : 'destination-out';
    maskCtx.fillStyle = 'rgba(255,70,110,.85)';
    maskCtx.beginPath(); maskCtx.arc(x, y, maskSize * (cv.width / up.w) / 2, 0, 7); maskCtx.fill();
    maskTrueCtx.globalCompositeOperation = maskMode === 'brush' ? 'source-over' : 'destination-out';
    maskTrueCtx.fillStyle = '#fff';
    maskTrueCtx.beginPath(); maskTrueCtx.arc(x, y, maskSize / 2, 0, 7); maskTrueCtx.fill();
    cv._dirty = true;
  };
  cv.onpointerdown = e => { maskDrawing = true; cv.setPointerCapture(e.pointerId); stroke(e); };
  cv.onpointermove = stroke;
  cv.onpointerup = () => maskDrawing = false;

  $('#mBrush').onclick = () => { maskMode = 'brush'; $('#mBrush').classList.add('on'); $('#mEraser').classList.remove('on'); };
  $('#mEraser').onclick = () => { maskMode = 'eraser'; $('#mEraser').classList.add('on'); $('#mBrush').classList.remove('on'); };
  $('#mClear').onclick = () => {
    maskCtx.clearRect(0, 0, cv.width, cv.height);
    const i = new Image(); i.onload = () => maskCtx.drawImage(i, 0, 0, cv.width, cv.height); i.src = up.dataUrl;
    maskTrueCtx.clearRect(0, 0, up.w, up.h);
  };
  $('#mSize').oninput = e => maskSize = +e.target.value;
  $('#mDone').onclick = () => {
    if (!cv._dirty) return toast('还没有涂抹任何区域', 'err');
    state.uploads.mask = { dataUrl: cv._true.toDataURL('image/png'), name: 'mask.png' };
    modal.hidden = true;
    const mb = $('#maskBadge'); if (mb) mb.hidden = false;
    toast('蒙版已就绪 🎭', 'ok');
  };
  $$('[data-mclose]').forEach(b => b.onclick = () => modal.hidden = true);
}

/* ---------------- 生成 + 轮询 ---------------- */
function collectParams(f) {
  const F = state.form[f.id];
  const p = {
    model: F.model, prompt: F.prompt, negative: F.negative,
    steps: F.steps, cfg: F.cfg, sampler: F.sampler, scheduler: F.scheduler,
    batch: F.batch, seed: F.seed, seedFixed: F.seedFixed,
  };
  if (f.ratios) { p.w = F.w; p.h = F.h; }
  if (f.frames) { p.frames = F.frames; p.fps = F.fps; }
  if (f.motion) { p.videoFrames = F.videoFrames; p.motionBucket = F.motionBucket; }
  if (f.scales) {
    p.scale = F.scale;
    if (state.uploads.image) { p.srcW = state.uploads.image.w; p.srcH = state.uploads.image.h; }
  }
  if (f.expand) {
    p.expand = F.expand;
    if (state.uploads.image) { p.srcW = state.uploads.image.w; p.srcH = state.uploads.image.h; }
  }
  if (F.lora) { p.lora = F.lora; p.loraStrength = F.loraStrength; }
  if (f.hasGuidance || f.kind === 'fluxFill' || f.kind === 'outpaint') p.guidance = F.guidance;
  if (f.hasShift) p.shift = F.shift;
  if (f.quickLora) p.quick = F.quick;
  if (f.kind === 'describe') p.task = F.task;
  if (f.lyrics) p.lyrics = F.lyrics;
  if (f.voices) p.voice = F.voice;
  if (f.durations) p.duration = F.duration;
  if (f.seconds) p.seconds = F.seconds;
  if (f.turbo) { p.turbo = F.turbo; p.accel = F.accel || 'turbo'; }
  if (f.refModes) p.refSize = F.refSize;
  if (f.pControls) { p.shot = F.shot; p.gender = F.gender; p.age = F.age; p.expr = F.expr; p.light = F.light; p.hair = F.hair; p.hairColor = F.hairColor; }
  if (f.kind === 'tagger') p.threshold = F.threshold;
  if (f.kind === 'hunyuan3d') { p.faceCount = F.faceCount; p.pbr = F.pbr; }
  if (f.controls) { p.controlType = F.controlType; p.strength = F.strength; p.ctrlEnd = F.ctrlEnd; }
  if (f.kind === 'fluxFill') { p.cfg = 1; }
  if (['music', 'h3Video', 'h3T2V', 'h3RefV'].includes(f.kind)) { p.steps = null; p.cfg = null; }
  return p;
}

async function generate() {
  const f = state.feature; if (!f) return;
  const btn = $('#genBtn'); if (btn?.disabled) return;
  if (NEED_PROMPT.includes(f.kind) && !state.form[f.id].prompt.trim()) return toast('请先输入提示词', 'err');
  const imgCount = f.inputs?.image ? (typeof f.inputs.image === 'number' ? f.inputs.image : 1) : 0;
  const optImgs = !!f.optionalImages;
  if (imgCount >= 1 && !state.uploads.image) return toast('请先上传图片', 'err');
  if (imgCount >= 2 && !state.uploads.image2 && !optImgs) return toast(f.inputLabels?.[1] ? '请上传' + f.inputLabels[1] : '请上传第二张图片', 'err');
  if (f.inputs?.video && !state.uploads.video) return toast('请先上传视频', 'err');
  if (f.inputs?.mask && !state.uploads.mask) return toast('请先涂抹蒙版（点「涂抹要重绘的区域」）', 'err');

  const uploads = {};
  for (const key of ['image', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9', 'mask', 'video', 'audio', 'audio2', 'audio3']) {
    if (state.uploads[key]) uploads[key] = { name: state.uploads[key].name, b64: dataUrlB64(state.uploads[key].dataUrl) };
  }

  const body = { feature: f.id, params: collectParams(f), uploads: Object.keys(uploads).length ? uploads : undefined };
  state.job = { id: null, feature: f };
  renderRunning('正在提交任务…');
  try {
    await vramForGen();
    const r = await api('/api/generate', { method: 'POST', body: JSON.stringify(body) });
    state.job.id = r.id;
    startPoll(r.id);
  } catch (e) {
    renderError(e.message);
    toast('提交失败：' + e.message, 'err');
  }
}

function startPoll(id) {
  stopPoll();
  const tick = async () => {
    try {
      const s = await api('/api/status/' + id);
      if (s.status === 'done') { stopPoll(); renderResults(s.results || []); toast('完成 🎉', 'ok'); loadHistStrip(state.feature); loadHistSide(); }
      else if (s.status === 'error') { stopPoll(); renderError(s.error || '执行失败'); toast('执行失败', 'err'); loadHistStrip(state.feature); }
      else { updateRunning(s); state.pollTimer = setTimeout(tick, 1300); }
    } catch (e) {
      updateRunning({ status: 'queued', note: e.message });
      state.pollTimer = setTimeout(tick, 2500);
    }
  };
  tick();
}
function stopPoll() { if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; } }

const STAGE_HINTS = ['排队中，前面的任务快好了…', '大模型正在装载进显存（首次较慢）…', '扩散推理进行中…', '解码收尾，马上就好…', 'GPU 全速运转中 🔥'];
function renderRunning(title, sub) {
  const st = $('#stage'); if (!st) return;
  st.innerHTML = `<div class="panel run-card" style="width:100%;background:transparent;border:none">
    <div class="run-title"><div class="spinner"></div><b id="runTitle">${esc(title)}</b><span class="run-time" id="runTime"></span></div>
    <div class="progress indet" id="runProg"><div class="bar" id="runBar"></div></div>
    <div class="run-sub" id="runSub">${esc(sub || STAGE_HINTS[0])}</div>
    <div style="margin-top:16px;display:flex;gap:10px">
      <button class="btn ghost sm" id="stopBtn" style="color:var(--err);border-color:rgba(255,93,122,.4)">⏹ 停止</button>
      <button class="btn ghost sm" id="cancelWatch">后台运行</button>
    </div>
  </div>`;
  window._runStart = Date.now();
  clearInterval(window._runTimer);
  window._runTimer = setInterval(() => {
    const el = $('#runTime'); if (!el) return;
    el.textContent = '已用时 ' + Math.round((Date.now() - window._runStart) / 1000) + 's';
  }, 1000);
  $('#stopBtn').onclick = () => { if (state.job?.id) cancelJob(state.job.id); };
  $('#cancelWatch').onclick = () => { stopPoll(); clearInterval(window._runTimer); renderIdle(); toast('任务继续在后台执行，可到作品画廊查看', 'ok'); };
}
async function cancelJob(id) {
  const btn = $('#stopBtn'); if (btn) { btn.disabled = true; btn.textContent = '停止中…'; }
  try {
    await api('/api/cancel/' + id, { method: 'POST' });
    stopPoll(); clearInterval(window._runTimer);
    renderError('已手动取消（ComfyUI 中断需要几秒生效）');
    toast('任务已取消', 'ok');
    loadHistStrip(state.feature); loadHistSide();
  } catch (e) { toast('取消失败：' + e.message, 'err'); if (btn) { btn.disabled = false; btn.textContent = '⏹ 停止'; } }
}
function updateRunning(s) {
  const bar = $('#runBar'), title = $('#runTitle'), sub = $('#runSub');
  if (!bar) return;
  if (s.status === 'running') {
    if (title) title.textContent = s.progress ? `执行中 ${s.progress}%` : '执行中…';
    bar.style.width = (s.progress || 5) + '%';
    $('#runProg')?.classList.toggle('indet', !s.progress);
    if (sub) sub.textContent = (s.progress ? `已完成 ${s.progress}% · ` : '') + STAGE_HINTS[2 + ((Date.now() / 4000 | 0) % 3)];
  } else {
    if (title) title.textContent = s.pos ? `排队中 · 前面还有 ${s.pos} 个任务` : '排队中…';
    if (sub) sub.textContent = STAGE_HINTS[0];
  }
}
function renderIdle() {
  const st = $('#stage'), f = state.feature; if (!st) return;
  st.innerHTML = `<div class="stage-empty"><span><span class="big">${f.icon}</span>等待执行</span></div>`;
}
window.renderIdle = renderIdle;
function renderError(msg) {
  const st = $('#stage'); if (!st) return;
  st.innerHTML = `<div class="panel run-card err-card" style="width:100%;background:transparent">
    <div class="run-title">❌ <b>执行失败</b></div>
    <div class="msg">${esc(msg)}</div>
    <button class="btn primary sm" onclick="generate()">重试</button>
    <button class="btn ghost sm" onclick="renderIdle()" style="margin-left:8px">关闭</button>
  </div>`;
}

/* ---------------- 结果渲染 ---------------- */
function renderResults(results) {
  const st = $('#stage'), f = state.feature; if (!st) return;
  const media = results.filter(r => r.kind !== 'text');
  const texts = results.filter(r => r.kind === 'text');
  const single = media.length === 1;
  st.innerHTML = `
    ${texts.map(t => `
      <div class="panel text-out">
        <div class="to-head">📝 识别结果 <button class="mini-btn cp" style="margin-left:auto">📋 复制</button></div>
        <div class="to-body">${esc(t.content)}</div>
      </div>`).join('')}
    <div class="results ${single ? 'single' : ''}">
      ${media.map((r, i) => `<div class="result-item">
        ${r.kind === 'video' ? `<video src="${fileUrl(r)}" controls loop autoplay muted playsinline></video>`
          : r.kind === 'model' ? `<div class="model-card"><span class="big">🧊</span><b>${esc(r.name.split('/').pop())}</b><span class="dim">3D 模型文件 · 支持 Blender / three.js / Windows 3D 查看器</span></div>`
          : r.kind === 'audio' ? `<div class="audio-card"><span class="big">🎵</span><audio src="${fileUrl(r)}" controls preload="metadata"></audio></div>`
          : `<img src="${fileUrl(r)}" loading="lazy" data-zoom="${i}">`}
        <div class="ops">
          ${r.kind === 'image' ? `<button title="查看大图" data-zoom="${i}">🔍</button>` : ''}
          <button title="下载" data-dl="${i}">⬇️</button>
        </div>
        <div class="done-tag">${r.kind === 'model' ? 'GLB' : r.kind === 'video' ? '视频' : r.kind === 'audio' ? '音频' : '图片'}</div>
      </div>`).join('')}
    </div>
    <div class="panel params-echo">
      ${results.length} 个产出 · 功能 <code>${esc(f.title)}</code>
      ${state.form[f.id].model ? ` · 模型 <code>${esc(String(state.form[f.id].model).split('/').pop())}</code>` : ''}
      ${state.form[f.id].lora ? ` · LoRA <code>${esc(state.form[f.id].lora.split('/').pop())}</code>` : ''}
      ${state.form[f.id].w && f.ratios ? ` · 尺寸 <code>${state.form[f.id].w}×${state.form[f.id].h}</code>` : ''}
      ${state.form[f.id].steps ? ` · 步数 <code>${state.form[f.id].steps}</code>` : ''}
      <button class="btn ghost sm" style="margin-left:12px" id="reroll">🎲 换种子再抽</button>
    </div>`;
  $$('#stage [data-dl]').forEach(b => b.onclick = () => dlResult(media[+b.dataset.dl]));
  $$('#stage [data-zoom]').forEach(b => b.onclick = () => openLightbox({ results: media, idx: +b.dataset.zoom, feature: f, params: state.form[f.id] }));
  const cp = $('.cp'); if (cp) cp.onclick = () => { navigator.clipboard.writeText(texts.map(t => t.content).join('\n\n')); toast('已复制到剪贴板', 'ok'); };
  const rr = $('#reroll'); if (rr) rr.onclick = generate;
}

/* ---------------- 历史条 / 画廊 ---------------- */
async function loadHistStrip(f) {
  const box = $('#histStrip'); if (!box) return;
  try {
    const r = await api('/api/history?feature=' + f.id + '&limit=10');
    const items = r.history.filter(e => e.status !== 'deleted');
    if (!items.length) { box.innerHTML = '<span style="color:var(--tx3);font-size:12px">还没有作品，生成第一个吧</span>'; return; }
    box.innerHTML = items.map(e => {
      const th = thumbOf(e);
      return `<div class="hist-thumb" data-id="${e.id}">
        ${th ? (th.kind === 'video' ? `<video src="${fileUrl(th)}" muted></video>` : th.kind === 'model' ? `<div class="st">🧊</div>` : `<img src="${fileUrl(th)}" loading="lazy">`)
          : `<div class="st ${e.status === 'error' ? 'err' : ''}">${e.status === 'error' ? '✕ 失败' : e.status === 'running' ? '生成中…' : { text: '📝 文本', audio: '🎵 音频' }[e.results?.[0]?.kind] || ''}</div>`}
      </div>`;
    }).join('');
    $$('.hist-thumb', box).forEach(t => t.onclick = () => {
      const e = items.find(x => x.id === t.dataset.id);
      if (e?.results?.length) openLightbox({ results: e.results, idx: 0, feature: f, params: e.params, entry: e });
      else if (e?.status === 'error') toast('该任务失败：' + (e.error || ''), 'err');
      else { toast('任务进行中，稍后到画廊查看…'); api('/api/status/' + e.id).catch(() => { }); }
    });
  } catch (e) { box.innerHTML = '<span style="color:var(--tx3);font-size:12px">历史加载失败</span>'; }
}

/* ---------------- 技能页：给 Agent 的经验指令库 ---------------- */
async function renderPresets() {
  state.feature = null;
  $('#main').innerHTML = `
    <section class="hero" style="padding-top:10px"><h1>📚 提示词<em>预设</em></h1>
    <p>常用提示词模板（含负面提示词）。在画布节点提示词框点 📚 可一键填入；作品详情里点「📌 预设」也能快速保存。</p></section>
    <div style="margin-bottom:16px"><button class="btn primary sm" id="prNew">＋ 新建预设</button></div>
    <div class="sk-grid" id="prGrid"><div class="empty-tip"><span class="big">⏳</span>加载中…</div></div>`;
  $('#prNew').onclick = () => prEdit(null);
  await drawPresets();
}
async function drawPresets() {
  const grid = $('#prGrid'); if (!grid) return;
  try {
    const r = await api('/api/presets');
    const list = r.presets || [];
    if (!list.length) { grid.innerHTML = '<div class="empty-tip"><span class="big">📚</span>还没有预设<br>用上方按钮新建，或在作品详情里点「📌 预设」保存一条</div>'; return; }
    grid.innerHTML = list.map(x => `<div class="sk-item">
      <div class="sk-top"><b>📚 ${esc(x.name)}</b><span class="sk-acts"><button class="mini-btn pr-edit" data-id="${x.id}" title="编辑">✏️</button><button class="mini-btn warn pr-del" data-id="${x.id}" title="删除">🗑</button></span></div>
      ${x.negative ? '<p class="sk-desc" style="color:#e0a0a0">负面：' + esc(String(x.negative).slice(0, 80)) + (String(x.negative).length > 80 ? '…' : '') + '</p>' : ''}
      <details><summary>查看提示词</summary><pre>${esc(x.prompt)}</pre></details>
    </div>`).join('');
    const byId = id => list.find(x => x.id === id);
    $$('.pr-edit', grid).forEach(b => b.onclick = () => prEdit(byId(b.dataset.id)));
    $$('.pr-del', grid).forEach(b => b.onclick = async () => {
      const x = byId(b.dataset.id); if (!x) return;
      if (!window.confirm(`删除预设「${x.name}」？`)) return;
      await api('/api/presets?id=' + encodeURIComponent(x.id), { method: 'DELETE' });
      toast('预设已删除', 'ok'); drawPresets();
    });
  } catch { grid.innerHTML = '<div class="empty-tip">加载失败</div>'; }
}
function prEdit(x) {
  const ov = document.createElement('div'); ov.className = 'sk-modal';
  ov.innerHTML = `<div class="sk-card"><b>${x ? '编辑预设' : '新建预设'}</b>
    <label>预设名称</label><input id="prName" maxlength="40" placeholder="如：衣帽间场景 / 角色三视图" value="${esc(x?.name || '')}">
    <label>提示词（正面）</label><textarea id="prPrompt" rows="7" placeholder="填入画布节点时会追加到已有内容之后"></textarea>
    <label>负面提示词（可留空）</label><textarea id="prNeg" rows="3" placeholder="如：模糊，多余肢体，文字水印"></textarea>
    <div class="sk-btns"><button class="btn ghost sm" id="prCancel">取消</button><button class="btn primary sm" id="prOk">保存</button></div></div>`;
  document.body.appendChild(ov);
  if (x) { ov.querySelector('#prPrompt').value = x.prompt || ''; ov.querySelector('#prNeg').value = x.negative || ''; }
  const close = () => ov.remove();
  ov.querySelector('#prCancel').onclick = close;
  ov.querySelector('#prOk').onclick = async () => {
    const body = { id: x?.id, name: ov.querySelector('#prName').value, prompt: ov.querySelector('#prPrompt').value, negative: ov.querySelector('#prNeg').value };
    if (!body.name.trim() || !body.prompt.trim()) return toast('名称和提示词不能为空', 'err');
    const r = await api('/api/presets', { method: 'POST', body: JSON.stringify(body) });
    if (r.ok) { toast('预设已保存 📚', 'ok'); close(); drawPresets(); } else toast(r.error || '保存失败', 'err');
  };
}

async function renderSkills() {
  state.feature = null;
  $('#main').innerHTML = `
    <section class="hero" style="padding-top:10px"><h1>⚡ Agent <em>技能库</em></h1>
    <p>技能是给智能体的经验指令：会自动带入右侧 🤖 助手的对话里。也可以直接对助手说「把这个做法存为技能」。</p></section>
    <div style="margin-bottom:16px"><button class="btn primary sm" id="skNew">＋ 新建技能</button></div>
    <div class="sk-grid" id="skGrid"><div class="empty-tip"><span class="big">⏳</span>加载中…</div></div>`;
  $('#skNew').onclick = () => skEdit(null);
  await drawSkills();
}
async function drawSkills() {
  const grid = $('#skGrid'); if (!grid) return;
  try {
    const r = await api('/api/skills');
    const list = r.skills || [];
    if (!list.length) { grid.innerHTML = '<div class="empty-tip"><span class="big">⚡</span>还没有技能<br>用上方按钮新建，或在 🤖 助手对话里让它帮你总结一个</div>'; return; }
    grid.innerHTML = list.map(s => `<div class="sk-item">
      <div class="sk-top"><b>⚡ ${esc(s.name)}</b><span class="sk-acts"><button class="mini-btn sk-edit" data-id="${s.id}" title="编辑">✏️</button><button class="mini-btn warn sk-del" data-id="${s.id}" title="删除">🗑</button></span></div>
      ${s.desc ? `<p class="sk-desc">${esc(s.desc)}</p>` : ''}
      <details><summary>查看技能内容</summary><pre>${esc(s.content || '')}</pre></details>
    </div>`).join('');
    const byId = id => list.find(s => s.id === id);
    $$('.sk-edit', grid).forEach(b => b.onclick = () => skEdit(byId(b.dataset.id)));
    $$('.sk-del', grid).forEach(b => b.onclick = async () => { if (!confirm('删除这个技能？')) return; await api('/api/skills/delete', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) }); toast('已删除', 'ok'); drawSkills(); });
  } catch (e) { grid.innerHTML = `<div class="empty-tip">加载失败：${esc(e.message)}</div>`; }
}
function skEdit(sk) {
  const ov = document.createElement('div'); ov.className = 'sk-modal';
  ov.innerHTML = `<div class="sk-card"><b>${sk ? '编辑技能' : '新建技能'}</b>
    <label>技能名</label><input id="skName" maxlength="40" placeholder="如：水墨风提示词写法" value="${esc(sk?.name || '')}">
    <label>一句话说明</label><input id="skDesc" maxlength="200" placeholder="什么时候该用这个技能" value="${esc(sk?.desc || '')}">
    <label>技能内容（做法 / 提示词模板 / 参数建议，将注入 Agent 对话）</label><textarea id="skContent" rows="9" placeholder="把具体做法写清楚，智能体会照着做…"></textarea>
    <div class="sk-btns"><button class="btn ghost sm" id="skCancel">取消</button><button class="btn primary sm" id="skOk">保存</button></div></div>`;
  document.body.appendChild(ov);
  if (sk) ov.querySelector('#skContent').value = sk.content || '';
  const close = () => ov.remove();
  ov.querySelector('#skCancel').onclick = close;
  ov.querySelector('#skOk').onclick = async () => {
    const body = { id: sk?.id, name: ov.querySelector('#skName').value, desc: ov.querySelector('#skDesc').value, content: ov.querySelector('#skContent').value };
    if (!body.name.trim()) return toast('技能名不能为空', 'err');
    const r = await api('/api/skills', { method: 'POST', body: JSON.stringify(body) });
    if (r.ok) { toast('技能已保存 ⚡', 'ok'); close(); drawSkills(); } else toast(r.error || '保存失败', 'err');
  };
}

async function renderGallery() {
  $('#main').innerHTML = `
    <section class="hero" style="padding-top:10px"><h1>作品<em>画廊</em></h1>
    <p>所有通过 Comfy Studio 生成的作品，点击查看大图与参数，支持一键回填。</p></section>
    <div class="chips" id="galChips">
      <button class="chip on" data-g="all">全部</button>
      ${state.cats.map(c => `<button class="chip" data-g="${c.id}">${c.icon} ${c.name}</button>`).join('')}
    </div>
    <div class="gal-grid" id="galGrid"><div class="empty-tip"><span class="big">⏳</span>加载中…</div></div>`;
  $$('#galChips .chip').forEach(ch => ch.onclick = () => {
    state.galFilter = ch.dataset.g;
    $$('#galChips .chip').forEach(x => x.classList.toggle('on', x === ch));
    drawGallery();
  });
  await drawGallery();
}
let galCache = [];
async function drawGallery() {
  const grid = $('#galGrid'); if (!grid) return;
  try {
    const r = await api('/api/history?limit=200');
    galCache = r.history.filter(e => e.status !== 'deleted');
    galCache.filter(e => e.status === 'running').slice(0, 5).forEach(e => api('/api/status/' + e.id).catch(() => { }));
    const items = state.galFilter === 'all' ? galCache : galCache.filter(e => e.cat === state.galFilter);
    if (!items.length) { grid.innerHTML = '<div class="empty-tip"><span class="big">🖼️</span>还没有作品<br>去功能广场创作第一个吧</div>'; return; }
    grid.innerHTML = items.map(e => {
      const th = thumbOf(e);
      const f = state.features.find(x => x.id === e.feature);
      const txt = e.results?.find(x => x.kind === 'text');
      return `<div class="gal-item" data-id="${e.id}">
        <div class="media">${th
          ? (th.kind === 'video' ? `<video src="${fileUrl(th)}" muted preload="metadata"></video><div class="vidicon">▶ 视频</div>`
            : th.kind === 'model' ? `<div class="m3d">🧊</div><div class="vidicon">3D</div>`
            : `<img src="${fileUrl(th)}" loading="lazy">`)
          : txt ? `<div class="mtext">📝</div>` : `<span style="color:var(--tx3);font-size:12px">${e.status === 'error' ? '✕ 生成失败' : e.status === 'running' ? '⏳ 生成中…' : '—'}</span>`}</div>
        <div class="cap"><span class="ftag">${esc(f?.title || e.featureTitle || e.feature)}</span><p>${esc(e.params?.prompt || txt?.content?.slice(0, 60) || '(无提示词)')}</p></div>
      </div>`;
    }).join('');
    $$('.gal-item', grid).forEach(el => el.onclick = () => {
      const e = galCache.find(x => x.id === el.dataset.id);
      if (e?.results?.length) {
        const f = state.features.find(x => x.id === e.feature);
        openLightbox({ results: e.results, idx: 0, feature: f || { title: e.featureTitle }, params: e.params, entry: e });
      } else if (e?.status === 'error') toast('该任务失败：' + (e.error || ''), 'err');
      else toast('任务还在生成中…');
    });
  } catch (e) { grid.innerHTML = `<div class="empty-tip">加载失败：${esc(e.message)}</div>`; }
}

/* ---------------- Lightbox ---------------- */
function openLightbox({ results, idx, feature, params, entry }) {
  const lb = $('#lightbox'); lb.hidden = false;
  const render = (i) => {
    const r = results[i];
    $('#lbMedia').classList.remove('cmpmode');
    $('#lbMedia').innerHTML = r.kind === 'text' ? `<div class="lb-text">${esc(r.content)}</div>`
      : r.kind === 'video' ? `<video src="${fileUrl(r)}" controls autoplay loop playsinline></video>`
      : r.kind === 'audio' ? `<div class="lb-audio"><span>🎵</span><audio src="${fileUrl(r)}" controls autoplay></audio></div>`
      : r.kind === 'model' ? `<div class="lb-text" style="text-align:center">🧊<br><br>3D 模型文件<br><small>请下载后用查看器打开</small></div>`
      : `<img src="${fileUrl(r)}">${r.name ? '<button class="lb-zoom" title="查看大图：滚轮缩放看细节 · 拖动平移 · 双击复位">⛶ 大图</button>' : ''}`;
    const p = params || {};
    $('#lbMeta').innerHTML = `
      <h4>${esc(feature?.title || '')}</h4>
      ${p.prompt ? `<div class="kv"><b>提示词<button class="lb-ppcopy" title="复制提示词">📋 复制</button><button class="lb-ppsave" title="把这条提示词（含负面）存为预设，画布提示词框点 📚 快速填入">📌 预设</button></b>${esc(p.prompt)}</div>` : ''}
      ${p.model ? `<div class="kv"><b>模型</b>${esc(String(p.model).split('/').pop())}</div>` : ''}
      ${p.lora ? `<div class="kv"><b>LoRA</b>${esc(String(p.lora).split('/').pop())}</div>` : ''}
      ${p.size ? `<div class="kv"><b>尺寸</b>${esc(p.size)}</div>` : (p.w ? `<div class="kv"><b>尺寸</b>${p.w}×${p.h}</div>` : '')}
      ${p.steps ? `<div class="kv"><b>步数</b>${p.steps}</div>` : ''}
      ${p.frames ? `<div class="kv"><b>帧数</b>${p.frames}</div>` : ''}
      ${p.duration ? `<div class="kv"><b>最长时长</b>${p.duration} 秒</div>` : ''}
      ${p.seconds ? `<div class="kv"><b>视频时长</b>${p.seconds} 秒</div>` : ''}
      ${p.scale ? `<div class="kv"><b>放大</b>${p.scale}x</div>` : ''}
      ${p.expand ? `<div class="kv"><b>扩图</b>+${p.expand}%</div>` : ''}
      ${p.faceCount ? `<div class="kv"><b>面数</b>${(p.faceCount / 10000).toFixed(1)} 万</div>` : ''}
      ${entry ? `<div class="kv"><b>时间</b>${fmtTime(entry.createdAt)} · ${entry.status === 'done' ? '✓ 完成' : entry.status}</div>` : ''}
      <div class="kv"><b>文件</b>${esc(r.name || r.kind)}</div>
      ${r.kind === 'image' || r.kind === 'video' ? '<div class="kv"><b>分辨率</b><span id="lbRes">读取中…</span></div>' : ''}
      <div class="acts">
        ${r.kind === 'text' ? `<button class="btn primary sm" id="lbCopy">📋 复制文本</button>` : ''}
        ${r.name ? `<button class="btn ${r.kind === 'text' ? 'ghost' : 'primary'} sm" id="lbDl">⬇️ 下载</button>` : ''}
        ${results.length > 1 ? `<button class="btn ghost sm" id="lbPrev">← 上一项</button><button class="btn ghost sm" id="lbNext">下一项 →</button>` : ''}
        ${entry && feature?.id ? `<button class="btn ghost sm" id="lbBackfill">📋 回填参数到工作室</button>` : ''}
      </div>`;
    const resEl = $('#lbRes');
    if (resEl) {
      const media = $('#lbMedia img') || $('#lbMedia video');
      if (media) {
        const fill = () => { const w = media.naturalWidth || media.videoWidth, h = media.naturalHeight || media.videoHeight; if (w) { resEl.textContent = w + ' × ' + h + (r.kind === 'video' ? '' : ' px'); } };
        if ((media.complete && media.naturalWidth) || (media.readyState >= 1)) fill();
        media.addEventListener('load', fill); media.addEventListener('loadedmetadata', fill);
      } else resEl.textContent = '—';
    }
    const pv = $('#lbPrev'), nx = $('#lbNext');
    if (pv) pv.onclick = (e) => { e.stopPropagation(); render((i - 1 + results.length) % results.length); };
    if (nx) nx.onclick = (e) => { e.stopPropagation(); render((i + 1) % results.length); };
    const cp = $('#lbCopy');
    if (cp) cp.onclick = () => { navigator.clipboard.writeText(r.content); toast('已复制', 'ok'); };
    const dl = $('#lbDl');
    if (dl) dl.onclick = () => dlResult(r);
    const bf = $('#lbBackfill');
    if (bf) bf.onclick = () => {
      const F = defaultForm(feature);
      Object.assign(F, {
        prompt: p.prompt || '', model: p.model || F.model, lora: p.lora || '',
        steps: p.steps || F.steps, negative: p.negative ?? F.negative,
      });
      state.form[feature.id] = F;
      closeLb();
      location.hash = '/f/' + feature.id;
      toast('参数已回填（图片需重新上传）', 'ok');
    };
    /* 存为提示词预设 */
    const pps = $('#lbMeta .lb-ppsave');
    if (pps) pps.onclick = () => {
      const name = window.prompt('预设名称', String(p.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 18));
      if (!name) return;
      api('/api/presets', { method: 'POST', body: JSON.stringify({ name: name.trim(), prompt: p.prompt, negative: p.negative || '' }) }).then((r) => {
        if (r.ok) toast(r.dup ? '相同的预设已存在' : `已保存预设「${name.trim()}」${p.negative ? '（含负面提示词）' : ''}——画布提示词框点 📚 填入`, 'ok');
        else toast(r.error || '保存失败', 'err');
      });
    };
    /* 复制提示词 */
    const ppc = $('#lbMeta .lb-ppcopy');
    if (ppc) ppc.onclick = () => {
      const done = () => { const t0 = ppc.textContent; ppc.textContent = '✓ 已复制'; setTimeout(() => { ppc.textContent = t0; }, 1200); };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(p.prompt).then(done, () => { const t = document.createElement('textarea'); t.value = p.prompt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); done(); });
      else { const t = document.createElement('textarea'); t.value = p.prompt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); done(); }
    };
    /* 「大图」：单独弹出纯图片全屏查看（滚轮缩放） */
    const zbtn = $('#lbMedia .lb-zoom');
    if (zbtn) zbtn.onclick = (e) => { e.stopPropagation(); openZoomer({ srcs: [fileUrl(r)], labels: [r.name] }); };
  };
  render(idx);
  const closeLb = () => { $$('video,audio', lb).forEach(v => { try { v.pause(); } catch { } }); lb.hidden = true; };
  $$('[data-close]', lb).forEach(el => el.onclick = closeLb);
  document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { closeLb(); document.removeEventListener('keydown', k); } });
}
/* 全屏图片查看器：单图 = 滚轮缩放/拖动平移/双击复位；两张 = A/B 滑动对比（缩放平移同步） */
function openZoomer({ srcs, labels }) {
  const z = $('#zoomer'); const body = $('#zoBody');
  const cmp = srcs.length === 2;
  z.hidden = false; z.classList.toggle('cmp', cmp);
  body.innerHTML = cmp
    ? `<div class="zo-half l"><div class="zo-in"><img src="${srcs[0]}" draggable="false"></div></div>
       <div class="zo-half r"><div class="zo-in"><img src="${srcs[1]}" draggable="false"></div></div>
       <div class="zo-line"><i></i></div>
       <span class="zo-tag l">${esc(labels[0] || 'A')}</span><span class="zo-tag r">${esc(labels[1] || 'B')}</span>`
    : `<div class="zo-in"><img src="${srcs[0]}" draggable="false"></div>`;
  const inners = $$('.zo-in', body);
  const halfL = body.querySelector('.zo-half.l');
  const halfR = body.querySelector('.zo-half.r');
  const line = body.querySelector('.zo-line');
  let s = 1, tx = 0, ty = 0, pos = 50, pan = null;
  const apply = () => {
    inners.forEach(el => { el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`; });
    if (cmp) { halfL.style.clipPath = `inset(0 ${100 - pos}% 0 0)`; halfR.style.clipPath = `inset(0 0 0 ${pos}%)`; line.style.left = pos + '%'; }
  };
  apply();
  const close = () => { z.hidden = true; document.removeEventListener('keydown', onk); };
  function onk(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onk);
  z.querySelector('.zo-x').onclick = close;
  body.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = body.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
    const s2 = Math.min(24, Math.max(0.15, s * Math.pow(1.0016, -e.deltaY)));
    tx = mx - (mx - tx) * (s2 / s); ty = my - (my - ty) * (s2 / s); s = s2;
    apply();
  }, { passive: false });
  body.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.zo-x')) return;
    if (cmp && (e.target.closest('.zo-line') || e.shiftKey)) {
      const mv = (ev) => { const rc = body.getBoundingClientRect(); pos = Math.max(0, Math.min(100, (ev.clientX - rc.left) / rc.width * 100)); apply(); };
      mv(e);
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      return;
    }
    pan = { x: e.clientX, y: e.clientY, tx, ty };
  });
  body.addEventListener('pointermove', (e) => { if (!pan) return; tx = pan.tx + e.clientX - pan.x; ty = pan.ty + e.clientY - pan.y; apply(); });
  body.addEventListener('pointerup', () => { pan = null; });
  body.addEventListener('dblclick', () => { s = 1; tx = ty = 0; pos = 50; apply(); });
}

/* ---------------- 健康状态 ---------------- */
async function pollHealth() {
  const pill = $('#statusPill');
  try {
    const h = await api('/api/health');
    state.health = h;
    const busy = h.queue && (h.queue.running > 0 || h.queue.pending > 0);
    pill.className = 'status ' + (h.comfy ? (busy ? 'busy' : 'on') : 'off');
    const qtxt = busy ? ` · 队列 ${h.queue.running + h.queue.pending}` : '';
    $('.txt', pill).textContent = h.comfy ? (busy ? 'GPU 忙碌' + qtxt : 'GPU 就绪') : 'ComfyUI 离线';
  } catch {
    pill.className = 'status off'; $('.txt', pill).textContent = '服务不可达';
  }
}

/* ---------------- 清显存 ---------------- */
async function freeVram() {
  const btn = $('#freeBtn'); if (btn.disabled) return;
  btn.disabled = true; btn.textContent = '🧹 清理中…';
  try { await api('/api/free', { method: 'POST' }); toast('显存已释放 🧹', 'ok'); }
  catch (e) { toast('清理失败：' + e.message, 'err'); }
  finally { btn.disabled = false; btn.textContent = '🧹 清显存'; }
}

/* ---------------- 显存收回（大模型让位后） ---------------- */
async function vramChipRefresh() {
  const el = $('#vramChip'); if (!el) return;
  if (!state.vramAssist) { el.hidden = true; return; }
  try {
    const c = await api('/api/vram', { method: 'POST', body: JSON.stringify({ action: 'check' }) });
    el.hidden = !(c.ok && c.strata && (c.need_switch || c.loaded === false));
  } catch { el.hidden = true; }
}
async function vramTake() {
  const el = $('#vramChip'); if (!el || el.disabled) return;
  el.disabled = true; el.textContent = '🧠 收回中…';
  try {
    const t = await api('/api/vram', { method: 'POST', body: JSON.stringify({ action: 'take' }) });
    toast(t.ok ? '✅ 大模型已收回显存' : '收回失败：' + (t.error || t.code || ''), t.ok ? 'ok' : 'err');
  } catch (e) { toast('收回失败：' + e.message, 'err'); }
  finally { el.disabled = false; el.textContent = '🧠 收回显存'; vramChipRefresh(); }
}

/* ---------------- 设置（ComfyUI 地址 + 功能体检） ---------------- */
function setAuditHtml(audit) {
  if (!audit) return '';
  if (!audit.ok) return `<div class="set-bad">⚠ 体检未完成：${esc(audit.error || '未知错误')}</div>`;
  const ids = Object.keys(audit.features);
  const bad = ids.filter(id => audit.features[id].ok === false);
  let html = `<div class="set-good">✅ 体检完成：${ids.length - bad.length} 个功能可用${bad.length ? `，<b>${bad.length}</b> 个因缺少模型/节点已隐藏` : ''}</div>`;
  if (bad.length) html += `<div class="set-badlist">${bad.map(id => {
    const f = state.features.find(x => x.id === id);
    const m = audit.features[id].missing || {};
    const parts = [...(m.nodes || []).map(n => '节点 ' + n), ...(m.models || []).map(x => '模型 ' + x)];
    return `<div>「${esc(f ? f.title : id)}」缺：${esc(parts.join('、')) || '未知'}</div>`;
  }).join('')}</div>`;
  return html;
}
/* ---------------- Agent 供应商管理（设置弹窗内） ---------------- */
let pvCache = [];
function renderProviders(list) {
  if (Array.isArray(list)) pvCache = list;
  const box = $('#pvList'); if (!box) return;
  if (!pvCache.length) { box.innerHTML = '<div class="pv-empty">还没有供应商——点击下方「＋ 添加供应商」接入 OpenAI 兼容 API</div>'; return; }
  const pvSetActive = async (id) => {
    const r = await api('/api/providers/active', { method: 'POST', body: JSON.stringify({ id }) });
    pvCache = r.providers || []; renderProviders(); toast('已设为默认 ✓', 'ok');
  };
  box.innerHTML = pvCache.map(a => `<div class="pv-row ${a.active ? 'on' : ''}">
    <button class="pv-pick" data-id="${a.id}" title="${a.active ? '当前默认' : '点击设为默认'}">${a.active ? '●' : '○'}</button>
    <div class="pv-info"><b>${esc(a.name)}${a.active ? '<span class="pv-def">默认</span>' : ''}</b><span>${esc(a.url)}${a.model ? ' · ' + esc(a.model) : (a.models && a.models.length ? ' · ' + a.models.length + ' 个模型' : '')}${a.ctx ? ' · 上下文 ' + Number(a.ctx).toLocaleString() : ''}</span></div>
    ${a.active ? '' : '<button class="mini-btn pv-defbtn" data-id="' + a.id + '">设为默认</button>'}
    <button class="mini-btn pv-test" data-id="${a.id}">测试</button>
    <button class="mini-btn pv-edit" data-id="${a.id}">编辑</button>
    <button class="mini-btn warn pv-del" data-id="${a.id}">删除</button>
  </div>`).join('');
  $$('.pv-defbtn', box).forEach(b => b.onclick = () => pvSetActive(b.dataset.id));
  $$('.pv-pick', box).forEach(b => b.onclick = () => {
    if (b.closest('.pv-row').classList.contains('on')) return;
    pvSetActive(b.dataset.id);
  });
  $$('.pv-test', box).forEach(b => b.onclick = async () => {
    const a = pvCache.find(x => x.id === b.dataset.id); if (!a) return;
    b.disabled = true; b.textContent = '…';
    const r = await api('/api/providers/test', { method: 'POST', body: JSON.stringify({ url: a.url, key: a.key }) });
    b.disabled = false; b.textContent = '测试';
    if (r.ok) toast(r.models.length ? `✓ 连接成功，${r.models.length} 个模型` : '✓ 连接成功（无模型列表，仍可使用）', 'ok');
    else toast('✗ ' + r.error, 'err');
  });
  $$('.pv-edit', box).forEach(b => b.onclick = () => pvForm(pvCache.find(x => x.id === b.dataset.id)));
  $$('.pv-del', box).forEach(b => b.onclick = async () => {
    if (!confirm('删除这个供应商？')) return;
    const r = await api('/api/providers/delete', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) });
    pvCache = r.providers || []; renderProviders();
  });
}
function pvForm(a) {
  const ov = document.createElement('div'); ov.className = 'sk-modal';
  ov.innerHTML = `<div class="sk-card"><b>${a ? '编辑供应商' : '添加供应商'}</b>
    <label>名称</label><input id="pvName" maxlength="30" placeholder="如 strata / DeepSeek" value="${esc(a?.name || '')}">
    <label>API 地址</label><input id="pvUrl" placeholder="https://api.deepseek.com 或 http://127.0.0.1:11434/v1" spellcheck="false" value="${esc(a?.url || '')}">
    <label>API Key（仅存本机）</label><input id="pvKey" type="password" placeholder="sk-…（本地服务可不填）" spellcheck="false" value="${esc(a?.key || '')}">
    <label>模型名 <small style="color:var(--tx3)">可留空自动选择；可先「测试连接」从列表点选</small></label><input id="pvModel" placeholder="auto" spellcheck="false" value="${esc(a?.model || '')}">
    <label>最大上下文（tokens）<small style="color:var(--tx3)">测试连接自动获取；聊天达到 90% 自动压缩，未知留空按 12000</small></label><input id="pvCtx" type="number" min="2048" step="1024" placeholder="自动探测，如 32768" value="${a?.ctx ? esc(String(a.ctx)) : ''}">
    <div class="pv-models" id="pvModels"></div>
    <div class="sk-btns"><button class="btn ghost sm" id="pvTestBtn">🔌 测试连接</button><span style="flex:1"></span><button class="btn ghost sm" id="pvCancel">取消</button><button class="btn primary sm" id="pvOk">保存</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.onclick = (e) => { if (e.target === ov) close(); };
  ov.querySelector('#pvCancel').onclick = close;
  ov.querySelector('#pvTestBtn').onclick = async () => {
    const btn = ov.querySelector('#pvTestBtn'); btn.disabled = true; btn.textContent = '测试中…';
    const r = await api('/api/providers/test', { method: 'POST', body: JSON.stringify({ url: ov.querySelector('#pvUrl').value, key: ov.querySelector('#pvKey').value }) });
    btn.disabled = false; btn.textContent = '🔌 测试连接';
    const box = ov.querySelector('#pvModels');
    if (!r.ok) { box.innerHTML = `<span class="pv-bad">✗ ${esc(r.error)}</span>`; ov._models = null; return; }
    ov._models = r.models;
    if (r.ctx) { ov.querySelector('#pvCtx').value = r.ctx; }
    box.innerHTML = r.models.length
      ? `<span class="pv-good">✓ 可用 ${r.models.length} 个模型${r.ctx ? ' · 上下文 ' + Number(r.ctx).toLocaleString() : ''}，点击选择：</span>` + r.models.map(m => `<button class="pv-m-chip" data-m="${esc(m)}">${esc(m)}</button>`).join('')
      : `<span class="pv-good">✓ 连接成功${r.ctx ? ' · 上下文 ' + Number(r.ctx).toLocaleString() : ''}（无模型列表，可直接保存）</span>`;
    $$('.pv-m-chip', box).forEach(c => c.onclick = () => { ov.querySelector('#pvModel').value = c.dataset.m; });
  };
  ov.querySelector('#pvOk').onclick = async () => {
    const body = { id: a?.id, name: ov.querySelector('#pvName').value, url: ov.querySelector('#pvUrl').value, key: ov.querySelector('#pvKey').value, model: ov.querySelector('#pvModel').value, ctx: Number(ov.querySelector('#pvCtx').value) || 0, models: ov._models || a?.models || [] };
    const r = await api('/api/providers', { method: 'POST', body: JSON.stringify(body) });
    if (r.ok) { toast('供应商已保存 ✓', 'ok'); close(); pvCache = r.providers || []; renderProviders(); }
    else toast(r.error || '保存失败', 'err');
  };
}

function openSettings() {
  const m = $('#settingsModal'); m.hidden = false;
  const inp = $('#setUrl'), out = $('#setResult'), stEl = $('#setSaveState');
  let savedOnce = false;
  const setState = (t, bad) => { if (stEl) { stEl.textContent = t; stEl.classList.toggle('set-bad', !!bad); if (!bad) savedOnce = true; } };
  setState('修改即自动保存并生效');
  const seg = $('#setMode'), tip = $('#setModeTip');
  const assist = $('#setAssist'), vwrap = $('#setVramWrap');
  const stUrl = $('#setStrata'), stKey = $('#setStrataKey'), vfUrl = $('#setVramFree'), vtUrl = $('#setVramTake');
  const setAssist = (on) => { assist.checked = on; vwrap.style.display = on ? '' : 'none'; };
  setAssist(false);
  assist.onchange = () => { vwrap.style.display = assist.checked ? '' : 'none'; doSave(); };
  const MODE_TIP = { elastic: '收缩专家缓存、大模型保持在线：空闲约 14GB，生成期间聊天仍可用（稍慢）', unload: '整个卸载大模型：ComfyUI 独占几乎全部 24GB；生成期间聊天离线，生成完点顶栏「收回显存」重新加载（约 1 分钟）' };
  const setMode = (mo) => { seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === mo)); seg.dataset.mode = mo; tip.textContent = MODE_TIP[mo]; };
  setMode('elastic');
  $('#pvAdd').onclick = () => pvForm(null);
  const cliSel = $('#cliWhich'), cliBtn = $('#cliToggle'), cliState = $('#cliState'), cliModel = $('#cliModel'), cliHint = $('#cliHint');
  let cliCfg = { on: false, which: 'claude' };
  const CLI_LAB = { claude: 'Claude Code', codex: 'Codex', dsh: 'DSH' };
  const drawCli = () => {
    if (!cliSel) return;
    cliSel.value = cliCfg.which || 'claude';
    if (cliModel) { cliModel.value = cliCfg.model || ''; cliModel.style.display = cliSel.value === 'codex' ? '' : 'none'; }
    if (cliHint) cliHint.textContent = cliSel.value === 'codex' ? 'Codex 走上方 Strata 网关，模型 ID 必填（如 qwen3.8-flash-next-unsloth-ud-iq4_xs）' : (cliSel.value === 'dsh' ? 'DSH 需要容器内有 DEEPSEEK_API_KEY，未配置时会报缺凭据' : 'Claude Code 自动走 Strata 的 Anthropic 接口，无需额外配置');
    cliBtn.textContent = cliCfg.on ? '✓ 已启用（点此切回 API）' : '启用';
    cliBtn.classList.toggle('primary', !!cliCfg.on);
    const av = cliCfg.available || {};
    cliState.innerHTML = ['claude', 'codex', 'dsh'].map(k => `${av[k] ? '✅' : '⚪️'} ${CLI_LAB[k]}`).join(' · ') + (cliCfg.on ? ` —— 助手当前走 <b>${esc(CLI_LAB[cliCfg.which] || '')}</b>（画布自动操作仍建议用 API 模式）` : '');
  };
  if (cliSel) {
    api('/api/cliagent').then(r => { if (r && r.ok) { cliCfg = r; drawCli(); } }).catch(() => { if (cliState) cliState.textContent = 'CLI 状态获取失败'; });
    const saveCli = async (patch) => { cliCfg = await api('/api/cliagent', { method: 'POST', body: JSON.stringify(patch) }); drawCli(); };
    cliSel.onchange = () => saveCli({ which: cliSel.value, on: cliCfg.on });
    if (cliModel) cliModel.onchange = () => saveCli({ model: cliModel.value.trim(), which: cliCfg.which });
    cliBtn.onclick = async () => {
      cliBtn.disabled = true;
      try { cliCfg = await api('/api/cliagent', { method: 'POST', body: JSON.stringify({ on: !cliCfg.on, which: cliCfg.which }) }); drawCli(); toast(cliCfg.on ? `⌨️ 助手已切换为 ${CLI_LAB[cliCfg.which] || cliCfg.which}` : '已切回 API 供应商', 'ok'); } catch { }
      cliBtn.disabled = false;
    };
  }
  let initial = { comfyUrl: '' };
  api('/api/settings').then(s => { inp.value = s.comfyUrl || ''; stUrl.value = s.strataUrl || ''; stKey.value = s.strataKey || ''; vfUrl.value = s.vramFreeUrl || ''; vtUrl.value = s.vramTakeUrl || ''; setAssist(!!s.vramAssist); setMode(s.vramMode || 'elastic'); out.innerHTML = setAuditHtml(s.audit); initial.comfyUrl = s.comfyUrl || ''; renderProviders(s.providers || []); }).catch(() => { });
  [inp, stUrl, stKey, vfUrl, vtUrl].forEach(el => { el.onchange = () => doSave(); });
  seg.onclick = (e) => { const b = e.target.closest('button[data-m]'); if (b) { setMode(b.dataset.m); doSave(); } };
  $('#setTest').onclick = async () => {
    out.innerHTML = '<span class="set-dim">测试中…</span>';
    try {
      const r = await api('/api/settings/test', { method: 'POST', body: JSON.stringify({ comfyUrl: inp.value }) });
      if (r.ok) { out.innerHTML = `<span class="set-good">✓ 连接成功，ComfyUI ${esc(r.version)}。修改地址后会自动保存并体检全部功能</span>`; }
      else { out.innerHTML = `<span class="set-bad">✗ ${esc(r.error || '连接失败')}</span>`; }
    } catch (e) { out.innerHTML = `<span class="set-bad">✗ ${esc(e.message)}</span>`; }
  };
  let saving = false, pending = false;
  const doSave = async () => {
    if (saving) { pending = true; return; } saving = true;
    setState('保存中…');
    try {
      const r = await api('/api/settings', { method: 'POST', body: JSON.stringify({ comfyUrl: inp.value, vramMode: seg.dataset.mode || 'elastic', vramAssist: assist.checked, strataUrl: stUrl.value.trim(), strataKey: stKey.value.trim(), vramFreeUrl: vfUrl.value.trim(), vramTakeUrl: vtUrl.value.trim() }) });
      if (r.ok) {
        const d = new Date(); const hh = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
        if (r.audit) out.innerHTML = setAuditHtml(r.audit);
        if (inp.value.trim() !== initial.comfyUrl) { initial.comfyUrl = inp.value.trim(); setState('✓ 已保存，正在重新体检…'); toast('✅ 设置已保存，正在重新体检所有功能', 'ok'); setTimeout(() => location.reload(), 1400); }
        else setState('✓ 已保存 ' + hh);
      } else setState('✗ ' + (r.error || '保存失败'), true);
    } catch (e) { setState('✗ ' + e.message, true); }
    saving = false;
    if (pending) { pending = false; doSave(); }
  };
  $('#setX').onclick = () => { m.hidden = true; };
  m.onclick = (e) => { if (e.target === m) m.hidden = true; };
  document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { m.hidden = true; document.removeEventListener('keydown', k); } });
}

/* ---------------- 启动 ---------------- */
/* ---------------- 助手附件与 / 技能菜单 ---------------- */
let apFiles = [];
let apSkills = [];
let apMenuIdx = 0, apMenuList = [];
const AP_TEXT_RE = /\.(txt|md|markdown|json|jsonl|json5|csv|tsv|srt|vtt|log|ini|toml|ya?ml|xml|html?|css|scss|js|ts|jsx|tsx|py|java|c|h|cpp|hpp|cs|go|rs|rb|php|sh|bat|ps1|sql|code|prompt|workflow)$/i;
function apRenderPrev() {
  const box = $('#apPrev'); if (!box) return;
  const items = [
    ...apFiles.map((f, i) => {
      const rm = `<b data-k="f" data-i="${i}" title="移除">✕</b>`;
      const name = `<span class="ap-pv-n">${esc(f.name)}</span>`;
      if ((f.kind === 'image' || f.kind === 'video') && (f.dataUrl || f.thumb)) return `<div class="ap-pv">${rm}<img src="${f.thumb || f.dataUrl}" alt="">${name}</div>`;
      const ico = f.kind === 'video' ? '▶️' : f.kind === 'zip' ? '🗜️' : f.kind === 'text' ? '📄' : '📎';
      return `<div class="ap-pv">${rm}<div class="ap-pv-ico">${ico}</div>${name}</div>`;
    }),
    ...apSkills.map((s, i) => `<span class="ap-chip skill">⚡ ${esc(s.name)}<b data-k="s" data-i="${i}">✕</b></span>`),
  ];
  box.innerHTML = items.join('');
  box.hidden = !items.length;
  $$('b', box).forEach(b => b.onclick = () => { if (b.dataset.k === 's') apSkills.splice(+b.dataset.i, 1); else apFiles.splice(+b.dataset.i, 1); apRenderPrev(); });
}
async function apInflate(data) { const ds = new DecompressionStream('deflate-raw'); return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer()); }
async function apUnzip(u8) {
  try {
    const dv = new DataView(u8.buffer); let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const cnt = dv.getUint16(eocd + 10, true); let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder(); const out = [];
    for (let n = 0; n < cnt && off + 46 <= u8.length; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = dec.decode(u8.slice(off + 46, off + 46 + nlen));
      off += 46 + nlen + elen + clen;
      if (name.endsWith('/') || name.startsWith('__MACOSX') || csize === 0) continue;
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      try { out.push({ name, text: dec.decode(method === 0 ? u8.slice(start, start + csize) : await apInflate(u8.slice(start, start + csize))) }); } catch { }
    }
    return out;
  } catch { return null; }
}
async function apVideoThumb(f) {
  try {
    const url = URL.createObjectURL(f);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.src = url;
    await new Promise(r => { v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); setTimeout(r, 1200); }; v.onerror = r; setTimeout(r, 2500); });
    const c = document.createElement('canvas'); c.width = 112; c.height = 63;
    c.getContext('2d').drawImage(v, 0, 0, 112, 63);
    URL.revokeObjectURL(url);
    const t = c.toDataURL('image/jpeg', 0.6);
    return t.length > 200 ? t : null;
  } catch { return null; }
}
async function apReadFile(f) {
  if (/^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(f.name)) {
    if (/svg$/i.test(f.name)) { const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }); return { kind: 'image', name: f.name, dataUrl }; }
    /* 手机照片常见 3~8MB：压缩到长边 1280 再传，模型就能"看见"，不再退化成文件名 */
    try { const r = await shrinkToDataUrl(f, 1280); return { kind: 'image', name: r.name, dataUrl: r.dataUrl }; }
    catch { const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }); return { kind: 'image', name: f.name, dataUrl }; }
  }
  if (/^video\//.test(f.type) || /\.(mp4|webm|mov|mkv|avi)$/i.test(f.name)) {
    return { kind: 'video', name: f.name, thumb: await apVideoThumb(f), note: `（视频 ${Math.max(1, Math.round(f.size / 1024 / 1024))}MB，模型无法直接观看；可按文件名讨论或告诉我要怎么处理）` };
  }
  if (AP_TEXT_RE.test(f.name) || /^text\//.test(f.type)) {
    const t = await f.text();
    return { kind: 'text', name: f.name, lines: t.split('\n').length, text: t.length > 20000 ? t.slice(0, 20000) + '\n…（内容过长已截断）' : t };
  }
  if (/\.zip$/i.test(f.name) && f.size < 6 * 1024 * 1024) {
    const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
    return { kind: 'zip', name: f.name, b64, note: '（技能包：服务端将自动识别并安装为技能）' };
  }
  return { kind: 'file', name: f.name, note: `（${Math.max(1, Math.round(f.size / 1024))}KB ${f.type || '文件'}，模型无法直接读取内容；可作为素材按文件名讨论，如需处理请告诉我要做什么）` };
}
async function apOpenMenu(q = '') {
  if (!apOpenMenu.cache) { try { apOpenMenu.cache = (await api('/api/skills')).skills || []; } catch { apOpenMenu.cache = []; } }
  apMenuList = apOpenMenu.cache.filter(s => !q || ((s.name || '') + (s.desc || '')).toLowerCase().includes(q.toLowerCase()));
  apMenuIdx = 0;
  const m = $('#apMenu');
  if (!apMenuList.length) { m.hidden = true; return; }
  m.innerHTML = '<div class="ap-menu-t">⚡ 加载技能（↑↓ 选择 · Enter 添加 · Esc 关闭）</div>'
    + apMenuList.map((s, i) => `<div class="ap-menu-i ${i === 0 ? 'on' : ''}" data-i="${i}">⚡ ${esc(s.name)}${s.desc ? `<small>${esc(String(s.desc).slice(0, 46))}</small>` : ''}</div>`).join('');
  m.hidden = false;
  $$('.ap-menu-i', m).forEach(el => { el.onclick = () => apPickSkill(+el.dataset.i); el.onmouseenter = () => { apMenuIdx = +el.dataset.i; apMenuHi(); }; });
}
function apMenuHi() { $$('#apMenu .ap-menu-i').forEach((el, i) => el.classList.toggle('on', i === apMenuIdx)); }
function apPickSkill(i) {
  const s = apMenuList[i]; if (!s) return;
  if (!apSkills.some(x => x.id === s.id) && apSkills.length < 3) apSkills.push({ id: s.id, name: s.name });
  else if (apSkills.length >= 3) return toast('一次最多加载 3 个技能', 'err');
  const ta = $('#apTa');
  ta.value = ta.value.replace(/(^|\s)\/[^\s\/]*$/, '$1');
  $('#apMenu').hidden = true;
  apRenderPrev(); ta.focus();
}

/* ---------------- Agent 聊天面板（右侧常驻，模型走设置 → Agent 大模型） ---------------- */
const AP_STORE = 'studioAgentChat';
const apProjId = () => { try { return localStorage.getItem('cvProjId') || ''; } catch { return ''; } };
const apKey = () => 'apHist:' + (apProjId() || 'default');
let apMsgs = [];
function apLoad() { try { apMsgs = JSON.parse(localStorage.getItem(apKey()) || '[]').filter(m => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant' || m.role === 'sys')).slice(-60).map(m => { delete m.streaming; return m; }); } catch { apMsgs = []; }
  if (apMsgs.length && apMsgs[apMsgs.length - 1].role === 'user') apMsgs.push({ role: 'sys', content: '上一条回复因离开页面中断了（生成/回复只在进行中的页面上完成）——重新发送上一条消息即可继续' }); }
let apBusy = false;
let apQueue = []; /* 忙时排队：{t, files, skills}，本条回复完成后按序自动发送 */
const apSave = () => {
  /* 图片 base64 与拼接全文不入库（会撑爆配额导致整段历史静默丢失）；超限逐级减半重试 */
  const pack = (list) => JSON.stringify(list.map(m => ({ ...m, img: m.img ? 1 : undefined, imgs: m.imgs ? m.imgs.length : undefined, send: undefined })));
  let keep = apMsgs.slice(-60);
  for (;;) {
    try { localStorage.setItem(apKey(), pack(keep)); return; }
    catch { if (keep.length <= 4) return; keep = keep.slice(Math.floor(keep.length / 2)); }
  }
};
function apProjLabel() {
  const el = $('#apProj'); if (!el) return;
  api('/api/projects').then(d => { const p = (d.projects || []).find(x => x.id === apProjId()); el.textContent = p ? p.name : '默认项目'; el.title = '每个项目独立对话'; }).catch(() => { });
}
function apSwitchProj(id) {
  if (!id) return;
  if (id !== apProjId()) { apSave(); try { localStorage.setItem('cvProjId', id); } catch { } apLoad(); }
  apRender(true); apProjLabel();
}
apLoad();
try { if (localStorage.getItem(AP_STORE) && ![...Array(localStorage.length).keys()].some(i => (localStorage.key(i) || '').startsWith('apHist:'))) { localStorage.setItem('apHist:default', localStorage.getItem(AP_STORE)); localStorage.removeItem(AP_STORE); } } catch { }
function apCodeBlocks(raw) {
  const re = /```(text|prompt|提示词|正向|负向|negative|positive)?[^\n]*\n([\s\S]*?)```/g;
  let out = '', last = 0, m;
  while ((m = re.exec(raw))) {
    out += esc(raw.slice(last, m.index));
    const body = m[2].trim();
    const label = /负|neg/i.test(m[1] || '') ? '负向提示词' : '提示词';
    out += `<div class="ap-code"><div class="ap-code-h"><span>${label}</span><button class="ap-code-use" data-t="${encodeURIComponent(body)}">↓ 用作提示词</button></div><pre>${esc(body)}</pre></div>`;
    last = m.index + m[0].length;
  }
  return out + esc(raw.slice(last));
}
function apPlainHtml(raw) {
  const parts = String(raw).replace(/```(?:look|skillload)[\s\S]*?(?:```|$)/g, '').split(/<think>\s*([\s\S]*?)\s*<\/think>/g);
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) { out += `<details class="ap-think"${m.streaming ? ' open' : ''}><summary>🧠 思考过程</summary><div class="ap-think-b">${esc(parts[i])}</div></details>`; continue; }
    out += apCodeBlocks(parts[i]);
  }
  return out;
}
function jsonLenient(s) {
  let v; try { return JSON.parse(s); } catch { }
  try { v = JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); if (v) return v; } catch { }
  let out = '', st = [], inStr = false, bs = false;
  for (const ch of s) {
    if (inStr) { out += ch; if (bs) { bs = false; continue; } if (ch === '\\') { bs = true; continue; } if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '{' || ch === '[') { st.push(ch); out += ch; continue; }
    if (ch === '}' || ch === ']') {
      const want = st[st.length - 1] === '{' ? '}' : ']';
      if (ch === want) { st.pop(); out += ch; continue; }
      if (ch === '}' && st.includes('{')) { while (st.length && st[st.length - 1] !== '{') st.pop(); st.pop(); out += '}'; continue; }
      continue;
    }
    out += ch;
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*([}\]])/g, '$1');
  while (st.length) out += st.pop() === '{' ? '}' : ']';
  try { return JSON.parse(out); } catch { return null; }
}
window._apAutoBuilt = new Set();
try { window._apAutoBuilt = new Set(JSON.parse(localStorage.getItem('apAutoDone') || '[]')); } catch { }
const apMarkAuto = (key) => { window._apAutoBuilt.add(key); try { localStorage.setItem('apAutoDone', JSON.stringify([...window._apAutoBuilt].slice(-300))); } catch { } };
function apCanvasHasWork(spec) { return !!spec && ((Array.isArray(spec.nodes) && spec.nodes.length > 0) || (Array.isArray(spec.remove) && spec.remove.length > 0) || (Array.isArray(spec.keep) && spec.keep.length > 0) || (Array.isArray(spec.groups) && spec.groups.length > 0) || !!(spec.align && typeof spec.align === 'object')); }
const a_mode = (spec) => ({ row: '横排', col: '竖排', grid: '网格' })[String((spec.align || {}).mode)] || '网格';
function apCanvasCardHtml(spec) {
  const name = (f) => { const t = (typeof cvFeat === 'function' && cvFeat(String(f))) ? cvFeat(String(f)).title : null; return t || String(f); };
  const key = JSON.stringify(spec);
  const auto = window._apAutoBuilt && window._apAutoBuilt.has(key);
  const ns = (Array.isArray(spec.nodes) ? spec.nodes : []).filter(n => n && n.feat);
  const rn = (Array.isArray(spec.nodes) ? spec.nodes : []).filter(n => n && !n.feat && !n.id);
  const bits = [];
  if (ns.length) bits.push(`${ns.length} 个节点 · ${(spec.links || []).length} 条连线：${esc(ns.map(n => name(n.feat)).join('、'))}`);
  if (rn.length) bits.push(`重命名 ${rn.reduce((s, d) => s + Object.keys(d).length, 0)} 个节点`);
  if (Array.isArray(spec.keep) && spec.keep.length) bits.push(`只保留 ${spec.keep.length} 个节点（其余全部删除）`);
  if (Array.isArray(spec.remove) && spec.remove.length) bits.push(`删除 ${spec.remove.length} 个节点：${esc(spec.remove.join('、'))}`);
  if (Array.isArray(spec.groups) && spec.groups.length) bits.push(`整理分组：${esc(spec.groups.map(g => '「' + (g.label || '分组') + '」').join('、'))}`);
  if (spec.align && typeof spec.align === 'object') bits.push(`对${a_mode(spec)}排布节点`);
  const onlyOps = !ns.length;
  return `<div class="ap-canvas"><b>🕸 画布操作${auto ? ' · 已自动执行' : ''}</b><p>${bits.join('；')}</p><button class="ap-canvas-build" data-c="${encodeURIComponent(key)}">${auto ? '↻ 重新执行' : (onlyOps ? '▶ 应用画布操作' : (spec.autoRun ? '▶ 搭建并自动运行' : '🔧 搭建到画布'))}</button></div>`;
}
function apCanvasHtml(raw) {
  const re = /```canvas\s*\n?([\s\S]*?)```/g;
  let out = '', last = 0, m;
  while ((m = re.exec(raw))) {
    out += apPlainHtml(raw.slice(last, m.index));
    const spec = jsonLenient(m[1]);
    if (apCanvasHasWork(spec)) out += apCanvasCardHtml(spec);
    else out += esc(m[0]);
    last = m.index + m[0].length;
  }
  const tail = raw.slice(last);
  const open = tail.indexOf('```canvas');
  if (open !== -1 && tail.indexOf('```', open + 9) === -1) {
    const frag = tail.slice(open + 9);
    const spec = jsonLenient(frag);
    if (apCanvasHasWork(spec)) return out + apPlainHtml(tail.slice(0, open)) + apCanvasCardHtml(spec);
    if (frag.length > 80) return out + apPlainHtml(tail.slice(0, open)) + '<div class="ap-canvas"><b>🕸 画布操作</b><p>⚠️ 方案过长被截断，未能应用——回复「继续」让它补完，或把需求拆成两步</p></div>';
  }
  return out + apPlainHtml(tail);
}
async function apBuildCanvas(spec) {
  if (!CV.loaded) { CV.loaded = true; try { await cvFetch(); } catch { } }
  if (Array.isArray(spec.keep) && spec.keep.length) {
    const kp = new Set(spec.keep.map(String));
    { const lk = new Set(); CV.groups.forEach(g => { if (g.locked) (g.members || []).forEach(m => lk.add(m)); }); lk.forEach(id => kp.add(id)); }
    CV.nodes = CV.nodes.filter(n => kp.has(n.id));
    CV.links = CV.links.filter(l => kp.has(l.from) && kp.has(l.to));
    CV.groups.forEach(g => { g.members = (g.members || []).filter(m => kp.has(m)); });
    CV.groups = CV.groups.filter(g => g.members.length || g.locked);
    { const ls = CV.groups.filter(g => g.locked && !g.members.length); if (ls.length) toast(`已锁定的分组「${ls.map(g => g.label || '分组').join('、')}」已保留，如需删除请先在画布上解锁`, 'ok'); }
  }
  if (Array.isArray(spec.remove) && spec.remove.length) {
    const rm = new Set(spec.remove.map(String));
    { const lk = new Set(); CV.groups.forEach(g => { if (g.locked) (g.members || []).forEach(m => lk.add(m)); }); const hit = [...rm].filter(id => lk.has(id)); if (hit.length) { hit.forEach(id => rm.delete(id)); toast(`已锁定分组内的节点（${hit.join('、')}）已保留，如需删除请先解锁`, 'ok'); } }
    CV.nodes = CV.nodes.filter(n => !rm.has(n.id));
    CV.links = CV.links.filter(l => !rm.has(l.from) && !rm.has(l.to));
    CV.groups.forEach(g => { g.members = (g.members || []).filter(m => !rm.has(m)); });
    CV.groups = CV.groups.filter(g => g.members.length || g.locked);
    { const ls = CV.groups.filter(g => g.locked && !g.members.length); if (ls.length) toast(`已锁定的分组「${ls.map(g => g.label || '分组').join('、')}」已保留，如需删除请先在画布上解锁`, 'ok'); }
  }
  const cvRatioParams = (feat, params) => {
    const p = { ...(params && typeof params === 'object' ? params : {}) };
    const r = p.ratio || p.ar; delete p.ratio;
    const f = typeof cvFeat === 'function' ? cvFeat(String(feat)) : null;
    if (r && f && Array.isArray(f.ratios)) {
      const hit = f.ratios.find(x => x[0] === r);
      if (hit) { p.ar = r; p.w = hit[1]; p.h = hit[2]; }
    }
    return p;
  };
  const ups = (Array.isArray(spec.nodes) ? spec.nodes : []).filter(d => d && d.id && !d.feat && cvNode(String(d.id)) && ((d.params && typeof d.params === 'object') || typeof d.name === 'string' || (typeof d.content === 'string' && d.content.trim()) || Number.isFinite(+d.x) || Number.isFinite(+d.y)));
  const updatedIds = [];
  ups.forEach(d => { const n = cvNode(String(d.id)); if (d.params && typeof d.params === 'object') { n.params = { ...(n.params || {}), ...cvRatioParams(n.feat, d.params) }; updatedIds.push(String(d.id)); } if (typeof d.content === 'string' && d.content.trim()) { n.out = [{ kind: 'text', content: String(d.content) }]; n.params = { ...(n.params || {}), content: String(d.content) }; n.status = 'done'; updatedIds.push(String(d.id)); } if (typeof d.name === 'string') n.name = String(d.name).trim().slice(0, 24); if (Number.isFinite(+d.x)) n.x = Math.round(+d.x); if (Number.isFinite(+d.y)) n.y = Math.round(+d.y); });
  const renames = [];
  (Array.isArray(spec.nodes) ? spec.nodes : []).forEach(d => {
    if (!d || typeof d !== 'object' || d.id || d.feat) return;
    Object.keys(d).forEach(k => { if (typeof d[k] === 'string' && cvNode(String(k))) renames.push([String(k), String(d[k]).trim().slice(0, 24)]); });
  });
  renames.forEach(([id, nm]) => { cvNode(id).name = nm; });
  const defs = (Array.isArray(spec.nodes) ? spec.nodes : []).filter(n => n && n.id && typeof cvFeat === 'function' && cvFeat(String(n.feat)));
  if (!defs.length && !ups.length && !renames.length && !spec.align && !(Array.isArray(spec.remove) && spec.remove.length) && !(Array.isArray(spec.keep) && spec.keep.length)) return toast('方案里没有可用的节点', 'err');
  const lks = (Array.isArray(spec.links) ? spec.links : []).filter(l => l && l.from && l.to && l.from !== l.to);
  const dep = {}; defs.forEach(d => { dep[d.id] = 0; });
  for (let i = 0; i < defs.length; i++) { let ch = false; lks.forEach(l => { if (dep[l.from] !== undefined && dep[l.to] !== undefined && dep[l.to] < dep[l.from] + 1) { dep[l.to] = dep[l.from] + 1; ch = true; } }); if (!ch) break; }
  const cols = {};
  defs.forEach(d => { const c = dep[d.id] || 0; (cols[c] = cols[c] || []).push(d); });
  Object.values(cols).forEach(col => col.sort((a, b) => String(cvFeat(a.feat).cat || '').localeCompare(String(cvFeat(b.feat).cat || '')) || String(a.feat).localeCompare(String(b.feat))));
  const baseX = CV.nodes.length ? CV.nodes.reduce((m, n) => Math.max(m, n.x + 300), -1e4) + 40 : 400;
  const mkNode = (d, x, y) => {
    const id = 'n' + (CV.seq++);
    const node = { id, feat: String(d.feat), x, y, params: cvRatioParams(d.feat, d.params), uploads: {}, out: [], status: 'idle' };
    if (d.name) node.name = String(d.name).trim().slice(0, 24);
    if (d.content && cvFeat(node.feat).kind === 'agent_text') { node.out = [{ kind: 'text', content: String(d.content) }]; node.status = 'done'; }
    CV.nodes.push(node);
    return id;
  };
  const map = {};
  const order = [];
  /* 分组感知落位：属于某分组（spec.groups 点名，或连线源节点在组内）的新节点，放进该分组的空位而不是画布角落 */
  const defIds = new Set(defs.map(d => String(d.id)));
  const groupOf = {};
  (Array.isArray(spec.groups) ? spec.groups : []).forEach(g => { if (g && g.label) (g.members || []).forEach(m => { if (defIds.has(String(m))) groupOf[String(m)] = String(g.label); }); });
  lks.forEach(l => { const t = String(l.to); if (groupOf[t] || !defIds.has(t)) return; const f = cvNode(String(l.from)); if (!f) return; const g = (CV.groups || []).find(x => (x.members || []).includes(f.id)); if (g) groupOf[t] = g.label; });
  const occ = [];
  const placeInGroup = (tempId) => {
    const label = groupOf[String(tempId)];
    if (!label) return null;
    const g = (CV.groups || []).find(x => x.label === label);
    const ms = g ? (g.members || []).map(id => cvNode(id)).filter(Boolean) : [];
    const items = [...ms.map(n => ({ x: n.x, y: n.y, w: n._w || 300, h: n._h || 380 })), ...occ];
    if (!items.length) return null;
    const minX = Math.min(...items.map(i => i.x));
    const maxB = Math.max(...items.map(i => i.y + i.h));
    const bottom = items.filter(i => i.y + i.h > maxB - 140);
    const maxR = Math.max(...bottom.map(i => i.x + i.w));
    let x = maxR + 40, y = bottom[0].y;
    if (x > minX + 1900) { x = minX; y = maxB + 40; }
    occ.push({ x, y, w: 300, h: 380 });
    return { x: Math.round(x), y: Math.round(y) };
  };
  const posOf = (d, fx, fy) => placeInGroup(d.id) || { x: fx, y: fy };
  if (!lks.length) {
    defs.forEach((d, i) => { const p = posOf(d, baseX + i * 300, 200); map[d.id] = mkNode(d, p.x, p.y); order.push(map[d.id]); });
  } else {
    Object.keys(cols).map(Number).sort((a, b) => a - b).forEach((c, ci) => {
      cols[c].forEach((d, i) => { const p = posOf(d, baseX + ci * 300, 200 + i * 380); map[d.id] = mkNode(d, p.x, p.y); order.push(map[d.id]); });
    });
  }
  let linked = 0;
  const resolve = (rid) => map[rid] || (cvNode(String(rid)) ? String(rid) : null);
  lks.forEach(l => {
    const a = resolve(l.from), b = resolve(l.to); if (!a || !b) return;
    const srcN = cvNode(a);
    const kind = l.kind || (srcN && (cvPrimary(srcN) === 'text' || srcN.feat === '_agent_text' || ['describe', 'tagger'].includes(cvFeat(srcN.feat)?.kind)) ? 'text' : 'image');
    const tn = cvNode(b); if (!tn) return;
    const slot = l.slot || (kind === 'text' ? 'prompt' : (cvFirstFreeSlot(tn, kind) || {}).slot);
    if (!slot) return;
    if (cvAddLink({ node: a, kind }, { node: b, slot }, true)) linked++;
  });
  (Array.isArray(spec.groups) ? spec.groups : []).forEach(g => {
    if (!g || !g.label) return;
    const members = (g.members || []).map(resolve).filter(Boolean);
    if (!members.length) return;
    CV.groups.forEach(x => { if (x.label !== String(g.label)) x.members = (x.members || []).filter(m => !members.includes(m)); });
    const ex = (CV.groups = CV.groups || []).find(x => x.label === String(g.label));
    if (ex) ex.members = [...new Set([...ex.members, ...members])];
    else CV.groups.push({ id: 'g' + CV.seq++, label: String(g.label).slice(0, 40), members });
  });
  let alignedN = 0;
  if (spec.align && typeof spec.align === 'object') {
    const a = spec.align;
    let ids = Array.isArray(a.ids) ? a.ids.map(String) : [];
    if (a.group) { const g = (CV.groups || []).find(x => x.label === String(a.group)); if (g) ids = [...new Set([...ids, ...(g.members || [])])]; }
    const ns = ids.map(id => cvNode(id)).filter(Boolean);
    if (ns.length > 1) {
      const mode = ['row', 'col'].includes(a.mode) ? a.mode : 'grid';
      const gap = Math.max(20, Math.min(400, +a.gap || 70));
      const dim = (n) => { const el = document.querySelector('.cv-node[data-id="' + n.id + '"]'); return [el && el.offsetWidth ? el.offsetWidth : 320, el && el.offsetHeight ? el.offsetHeight : 420]; };
      ns.forEach(n => { const [w, h] = dim(n); n._aw = w; n._ah = h; });
      const x0 = Math.min(...ns.map(n => n.x)), y0 = Math.min(...ns.map(n => n.y));
      if (mode === 'row') { let cx = x0; [...ns].sort((p, q) => p.x - q.x || p.y - q.y).forEach(n => { n.x = Math.round(cx); n.y = Math.round(y0); cx += n._aw + gap; }); }
      else if (mode === 'col') { let cy = y0; [...ns].sort((p, q) => p.y - q.y || p.x - q.x).forEach(n => { n.x = Math.round(x0); n.y = Math.round(cy); cy += n._ah + gap; }); }
      else { const cols = Math.max(1, Math.ceil(Math.sqrt(ns.length))); const cellW = Math.max(...ns.map(n => n._aw)) + gap, cellH = Math.max(...ns.map(n => n._ah)) + gap; [...ns].sort((p, q) => (p.y - q.y) || (p.x - q.x)).forEach((n, i) => { n.x = Math.round(x0 + (i % cols) * cellW); n.y = Math.round(y0 + Math.floor(i / cols) * cellH); }); }
      alignedN = ns.length;
    }
  }
  clearTimeout(CV.saveTimer);
  try { await api('/api/canvas' + cvProjQ(), { method: 'POST', body: JSON.stringify({ nodes: CV.nodes, links: CV.links, groups: CV.groups, view: CV.view, seq: CV.seq }) }); } catch { }
  if (location.hash.startsWith('#/canvas')) { cvRenderNodes(); cvRenderDock(); }
  else location.hash = '#/canvas';
  toast(defs.length ? `已搭建 ${defs.length} 个节点 · ${linked} 条连线 ✓` : (alignedN ? `已对齐排布 ${alignedN} 个节点 ✓` : '画布已更新 ✓'), 'ok');
  setTimeout(() => { if (CV.alive) { cvRenderNodes(); cvRenderGroups(); cvFitView(order.length ? order : null); } }, 450);
  if (spec.autoRun) {
    await new Promise(r => setTimeout(r, 1200));
    toast('🏃 开始自动运行…', 'ok');
    for (const id of order) { const n = cvNode(id); if (n && CV.alive && n.status !== 'done') { try { await cvRun(n); } catch { } } }
    for (const id of updatedIds) { const n = cvNode(id); if (n && CV.alive) { try { await cvRun(n); } catch { } } }
    toast('自动运行完成 ✓', 'ok');
  }
}
function apSysNote(text, upd) {
  if (upd && apMsgs.length && apMsgs[apMsgs.length - 1].role === 'sys') apMsgs[apMsgs.length - 1].content = String(text).slice(0, 300);
  else apMsgs.push({ role: 'sys', content: String(text).slice(0, 300) });
  apRender();
}
async function apAutoCheck(targets, context) {
  apSysNote('🔍 质检：正在检查生成的图片…');
  let r = null;
  try {
    const imgs = {};
    for (const id of targets) { const n = typeof cvNode === 'function' ? cvNode(id) : null; const o = n && (n.out || []).find(x => x.kind === 'image' && typeof x.name === 'string'); if (o) imgs[id] = { name: o.name, subfolder: o.subfolder || '' }; }
    const resp = await fetch('/api/autocheck' + (typeof cvProjQ === 'function' ? cvProjQ() : ''), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targets, images: imgs, context: String(context).slice(0, 800) }) });
    r = await resp.json().catch(() => null);
  } catch { }
  if (!r) return apSysNote('🔍 质检已跳过（网络/模型繁忙）', true);
  if (!r.ok) return apSysNote('🔍 质检已跳过' + (r.skip ? '（' + esc(r.skip) + '）' : ''), true);
  const j = r.result || {};
  if (j.ok) return apSysNote('🔍 质检通过：图片无明显问题 ✓', true);
  if (j.fix && targets[0]) {
    const n = cvNode(targets[0]);
    if (n) {
      n.params.prompt = j.fix; cvSave();
      apSysNote(`🔍 质检发现：${j.issue || '图片有瑕疵'} → 已自动调整提示词并重跑`, true);
      try { await cvRun(n); } catch { }
      return apSysNote('🔍 重跑完成，结果已更新到节点', true);
    }
  }
  apSysNote(`🔍 质检发现：${j.issue || '图片有瑕疵'}，建议调整提示词后重试`, true);
}
function apWfHtml(raw) {
  const re = /```wf\s*\n?([\s\S]*?)```/g;
  let out = '', last = 0, m;
  while ((m = re.exec(raw))) {
    out += apCanvasHtml(raw.slice(last, m.index));
    let j = null; try { j = JSON.parse(m[1]); } catch { }
    if (j && j.cat && j.feat) {
      out += `<div class="ap-wfpref">✅ 已设为默认工作流，之后同类生成不再询问；说“换一个工作流”可随时更改</div>`;
    } else out += esc(m[0]);
    last = m.index + m[0].length;
  }
  return out + apCanvasHtml(raw.slice(last));
}
async function apSaveWfPref(j) {
  try {
    const r = await api('/api/wfpref' + cvProjQ(), { method: 'POST', body: JSON.stringify(j) });
    toast(r.ok ? '默认工作流已记住 ✓' : (r.error || '保存失败'), r.ok ? 'ok' : 'err');
  } catch { toast('保存失败', 'err'); }
}
function apWfAskHtml(raw) {
  let out = '', last = 0, m, any = false;
  const re = /```wfask\s*\n?([\s\S]*?)```/g;
  while ((m = re.exec(raw))) {
    any = true;
    out += apWfHtml(raw.slice(last, m.index));
    let j = null; try { j = JSON.parse(m[1]); } catch { }
    if (j && j.cat) out += `<div class="ap-wfask" data-cat="${encodeURIComponent(j.cat)}"><div class="ap-wfbtns"></div></div>`;
    else out += esc(m[0]);
    last = m.index + m[0].length;
  }
  out += apWfHtml(raw.slice(last));
  if (!any && /(请选择|先选|选一个|用哪个|哪一个|选你?喜欢|选个)/.test(raw) && /(工作流|出图|模型)/.test(raw)) {
    const cat = /视频|动画/.test(raw) ? 'video' : /(放大|超分|高清)/.test(raw) ? 'upscale' : /(编辑|改图|修图|穿上|换装|去背景)/.test(raw) ? 'edit' : 't2i';
    out += `<div class="ap-wfask" data-cat="${cat}"><div class="ap-wfbtns"></div></div>`;
  }
  return out;
}
function apMsgHtml(txt) {
  txt = String(txt).replace(/```look\s*\n?[\s\S]*?```/g, '');
  const parts = String(txt).split(/```skill\s*\n?([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) { html += apWfAskHtml(parts[i]); continue; }
    let s = null; try { s = JSON.parse(parts[i]); } catch { }
    html += (s && s.name)
      ? `<div class="ap-skill"><b>⚡ ${esc(String(s.name).slice(0, 40))}</b>${s.desc ? `<p>${esc(String(s.desc).slice(0, 120))}</p>` : ''}<div class="ap-sk-saved">✅ 已自动保存到技能库</div></div>`
      : esc('```skill' + parts[i] + '```');
  }
  return html;
}
function apRender(forceBottom) {
  const box = $('#apMsgs'); if (!box) return;
  /* 智能吸底：用户在往上翻历史时不打断；只有本来就在底部（或刚发/刚开）才跟随滚动 */
  const stick = forceBottom === true || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const att = (m) => (typeof m.imgs === 'number' ? `<div class="ap-att">🖼 已发送 ${m.imgs} 张图片（刷新后图片不再显示）</div>` : m.img === 1 ? `<div class="ap-att">🖼 ${esc(m.imgName || '附图')}（刷新后图片不再显示）</div>` : m.img ? `<img class="ap-thumb" src="${m.img}" data-nm="${esc(m.imgName || '附图')}">` : '') + ((m.files && m.files.filter(n => n !== m.imgName).length) ? `<div class="ap-att">📎 ${m.files.filter(n => n !== m.imgName).map(esc).join(' · ')}</div>` : '') + ((m.skills && m.skills.length) ? `<div class="ap-att">⚡ 已加载技能：${m.skills.map(esc).join(' · ')}</div>` : '');
  box.innerHTML = (apMsgs.length ? apMsgs.map((m, i) => (m.role === 'sys' ? `<div class="ap-sysnote">${esc(m.content)}</div>` : `<div class="ap-m ${m.role === 'user' ? 'me' : 'ai'}${m.meta ? ' ap-meta' : ''}">${m.meta ? '🗜 ' : ''}${att(m)}${m.think ? `<details class="ap-think"${m.streaming ? ' open' : ''}><summary>🧠 思考过程</summary><div class="ap-think-b">${esc(m.think)}</div></details>` : ''}${apMsgHtml(m.content || (m.streaming ? '…' : ''))}${m.meta || !String(m.content || '').trim() ? '' : `<button class="ap-copy" data-i="${i}" title="复制这条消息">📋</button>`}</div>`)).join('') : '<div class="ap-empty">你好，我是内置创作助手 🎨<br>写提示词、出主意、问功能都可以<br>📎 传文件 · 输入 / 加载技能</div>')
    + (apBusy ? '<div class="ap-m ai ap-typing">思考中…</div>' : '')
    + apQueue.map((q, i) => `<div class="ap-m me ap-queued"><span class="ap-qt">⏳ 排队中 · 第 ${i + 1} 条</span><br>${esc((q.t || '（附件）').slice(0, 300))}<button class="ap-qdel" data-q="${i}" title="取消这条">✕</button></div>`).join('');
  if (stick) box.scrollTop = box.scrollHeight;
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  setTimeout(() => { box.scrollTop = box.scrollHeight; }, 350);
  $$('.ap-qdel', box).forEach(b => b.onclick = () => { apQueue.splice(+b.dataset.q, 1); apRender(); });
  $$('.ap-copy', box).forEach(b => b.onclick = async () => {
    const t = String((apMsgs[+b.dataset.i] || {}).content || '');
    try { await navigator.clipboard.writeText(t); } catch { const ta2 = document.createElement('textarea'); ta2.value = t; document.body.appendChild(ta2); ta2.select(); document.execCommand('copy'); ta2.remove(); }
    b.textContent = '✓'; setTimeout(() => { b.textContent = '📋'; }, 900);
    toast('已复制 ✓', 'ok');
  });
  $$('.ap-code-use', box).forEach(b => b.onclick = () => { try { apApplyText(decodeURIComponent(b.dataset.t)); } catch { } });
  $$('.ap-canvas-build', box).forEach(b => b.onclick = () => { try { apBuildCanvas(JSON.parse(decodeURIComponent(b.dataset.c))).catch(() => toast('搭建失败', 'err')); } catch { toast('方案解析失败', 'err'); } });
  $$('.ap-thumb', box).forEach(el => el.onclick = () => openLightbox({ results: [{ kind: 'image', url: el.src, name: el.dataset.nm || '附图' }], idx: 0, feature: { title: el.dataset.nm || '附图' } }));
  $$('.ap-wfask', box).forEach(el => {
    if (el.dataset.done) return; el.dataset.done = '1';
    const cat = decodeURIComponent(el.dataset.cat);
    const opts = (state.features || []).filter(f => f.cat === cat && featOk(f));
    const wrap = el.querySelector('.ap-wfbtns');
    wrap.innerHTML = opts.map(o => `<button class="ap-wfbtn" data-id="${esc(o.id)}" data-t="${encodeURIComponent(o.title)}">${esc(o.icon || '')} ${esc(o.title)}</button>`).join('');
    $$('button', wrap).forEach(b => b.onclick = () => {
      $$('button', wrap).forEach(x => { x.disabled = true; });
      b.classList.add('picked');
      const ta = $('#apTa');
      ta.value = '我选择工作流：' + decodeURIComponent(b.dataset.t) + '（' + b.dataset.id + '）';
      $('#apSend').click();
    });
  });
  $$('.ap-skill-save', box).forEach(b => b.onclick = async () => {
    try {
      const s = JSON.parse(decodeURIComponent(b.dataset.s));
      const r = await api('/api/skills', { method: 'POST', body: JSON.stringify(s) });
      if (r.ok) { b.textContent = '✅ 已保存'; b.disabled = true; toast('技能已保存，新对话会自动带上 ⚡', 'ok'); }
      else toast(r.error || '保存失败', 'err');
    } catch { toast('技能数据格式有误', 'err'); }
  });
}
function apApplyText(t) {
  t = String(t || '').trim();
  if (!t) return;
  if (location.hash.startsWith('#/canvas') && typeof CV !== 'undefined' && CV && CV.sel) {
    const n = cvNode(CV.sel);
    if (n) { n.params.prompt = (n.params.prompt ? String(n.params.prompt).trim() + '\n' : '') + t; cvSave(); cvRenderDock(); return toast('已加入节点提示词 ✍️', 'ok'); }
  }
  const ta = $('#prompt');
  if (ta) { ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + t; ta.dispatchEvent(new Event('input', { bubbles: true })); return toast('已加入提示词 ✍️', 'ok'); }
  toast('当前页面没有提示词输入框', 'err');
}
function openPromptOptimize(getText, setText) {
  const srcT = (getText() || '').trim();
  if (!srcT) return toast('先写一点提示词，再点优化', 'err');
  let lang = 'en';
  const ov = document.createElement('div');
  ov.className = 'opt-overlay';
  ov.innerHTML = `<div class="opt-modal">
    <div class="opt-head"><b>✨ 提示词优化</b><button class="opt-x" title="关闭">✕</button></div>
    <div class="opt-src">${esc(srcT.slice(0, 600))}</div>
    <div class="opt-langs"><button class="chip on" data-l="en">英文版</button><button class="chip" data-l="zh">中文版</button></div>
    <textarea class="opt-out" rows="7" placeholder="点击「生成优化」，AI 会给出增强版提示词，可再手动修改"></textarea>
    <div class="opt-btns"><button class="btn ghost sm opt-run">🪄 生成优化</button><span style="flex:1"></span><button class="btn primary sm opt-use" disabled>使用这个</button></div>
  </div>`;
  document.body.appendChild(ov);
  const close = () => { if (ac) ac.abort(); ov.remove(); };
  $('.opt-x', ov).onclick = close;
  ov.onclick = (e) => { if (e.target === ov) close(); };
  $$('.opt-langs .chip', ov).forEach(b => b.onclick = () => { lang = b.dataset.l; $$('.opt-langs .chip', ov).forEach(x => x.classList.toggle('on', x === b)); });
  const out = $('.opt-out', ov), runBtn = $('.opt-run', ov), useBtn = $('.opt-use', ov);
  let ac = null, busy = false;
  runBtn.onclick = async () => {
    if (busy) { if (ac) ac.abort(); return; }
    busy = true; runBtn.textContent = '⏹ 停止';
    ac = new AbortController();
    try {
      const r = await api('/api/optimize', { method: 'POST', body: JSON.stringify({ prompt: srcT, lang }), signal: ac.signal });
      if (r.ok) { out.value = r.text; useBtn.disabled = false; }
      else toast(r.error || '优化失败', 'err');
    } catch (e) { if (e && e.name === 'AbortError') toast('已停止优化', 'ok'); else toast('优化失败：' + e.message, 'err'); }
    busy = false; runBtn.textContent = '🪄 生成优化';
  };
  useBtn.onclick = () => { if (out.value.trim()) { setText(out.value.trim()); toast('已替换提示词 ✨', 'ok'); } close(); };
}
async function apSend() {
  const ta = $('#apTa'); if (!ta) return;
  const t = (ta.value || '').trim();
  if (!t && !apFiles.length && !apSkills.length) return;
  if (apBusy) {
    apQueue.push({ t, files: apFiles, skills: apSkills });
    apFiles = []; apSkills = []; apRenderPrev(); ta.value = '';
    apRender(true); toast('⏳ 已排队，本条回复完成后自动发送', 'ok');
    return;
  }
  let sendText = t;
  for (const f of apFiles) sendText += `\n\n【文件 ${f.name}】\n` + (f.text || f.note || '（图片已附上）');
  const imgList = apFiles.filter(f => f.kind === 'image' && f.dataUrl).map(f => f.dataUrl).slice(0, 8); const img = imgList[0] || null;
  const skillIds = apSkills.map(s => s.id);
  const zipAt = apFiles.filter(f => f.kind === 'zip' && f.b64).map(f => ({ name: f.name, b64: f.b64 }));
  apMsgs.push({ role: 'user', content: t || '（见附件）', files: apFiles.map(f => f.name), imgName: (apFiles.find(f => f.dataUrl) || {}).name, skills: apSkills.map(s => s.name), send: sendText, img, imgs: imgList.length > 1 ? imgList : undefined, skillIds });
  apFiles = []; apSkills = []; apRenderPrev();
  ta.value = '';
  apSave();
  apBusy = true; apRender(true);
  const live = { role: 'assistant', content: '', think: '', streaming: true };
  const putAssistant = (content, think, err) => { if (live.streaming) { live.content = content; live.think = think || ''; live.streaming = false; if (err) live.error = true; } else apMsgs.push({ role: 'assistant', content, think: think || '', ...(err ? { error: true } : {}) }); };
  try {
    const resp = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stream: true, canvasId: (typeof cvProjQ === 'function' && localStorage.getItem('cvProjId')) || undefined, zips: zipAt.length ? zipAt : undefined, messages: apMsgs.filter(m => !m.error && m.role !== 'sys').map(m => ({ role: m.role, content: m.send || m.content, ...(m.imgs && m.imgs.length ? { imgs: m.imgs } : m.img ? { img: m.img } : {}), skillIds: m.skillIds || undefined })).slice(-40) }) });
    let r;
    const ctype = resp.headers.get('content-type') || '';
    if (ctype.includes('text/event-stream')) {
      apMsgs.push(live); apRender(true);
      const rd2 = resp.body.getReader(); const dec2 = new TextDecoder(); let s2 = '', fin = null, lastR = 0;
      for (;;) {
        const { done, value } = await rd2.read(); if (done) break;
        s2 += dec2.decode(value, { stream: true });
        let li;
        while ((li = s2.indexOf('\n')) !== -1) {
          const ln = s2.slice(0, li).trim(); s2 = s2.slice(li + 1);
          if (!ln.startsWith('data:')) continue;
          try { const j = JSON.parse(ln.slice(5));
            if (j.type === 'reason') live.think += j.t;
            else if (j.type === 'text') live.content += j.t;
            else if (j.type === 'done') fin = j;
          } catch { }
        }
        const tnow = Date.now(); if (tnow - lastR > 150) { apRender(); lastR = tnow; }
      }
      if (fin && fin.ok) { r = fin; live.content = fin.text || live.content; live.think = fin.think || live.think; }
      else { r = { ok: false, error: (fin && fin.error) || '连接中断，请重试' }; live.streaming = false; }
    } else r = await resp.json();
    if (r.ok && r.text) {
      const wfRe = /```wf\s*\n?([\s\S]*?)```/g; let wm; while ((wm = wfRe.exec(r.text))) { try { const j = JSON.parse(wm[1]); if (j && j.cat && j.feat) apSaveWfPref(j); } catch { } }
      const skRe = /```skill\s*\n?([\s\S]*?)```/g; let sm; while ((sm = skRe.exec(r.text))) { try { const j = JSON.parse(sm[1]); if (j && j.name) api('/api/skills', { method: 'POST', body: JSON.stringify({ name: String(j.name).slice(0, 40), desc: String(j.desc || ''), content: String(j.content || '') }) }).catch(() => { }); } catch { } }
      const cvHasWork = apCanvasHasWork;
      const cvRe = /```canvas\s*\n?([\s\S]*?)```/g; let cm; while ((cm = cvRe.exec(r.text))) { const spec = jsonLenient(cm[1]); if (cvHasWork(spec)) { apMarkAuto(JSON.stringify(spec)); apBuildCanvas(spec).catch(() => toast('自动搭建失败', 'err')); } }
      { const open = r.text.indexOf('```canvas'); if (open !== -1 && r.text.indexOf('```', open + 9) === -1) { const spec = jsonLenient(r.text.slice(open + 9)); if (cvHasWork(spec)) { apMarkAuto(JSON.stringify(spec)); apBuildCanvas(spec).catch(() => toast('自动搭建失败', 'err')); } } }
      if (r.loadedSkills && r.loadedSkills.length) toast('⚡ 已自动加载技能：' + r.loadedSkills.join('、'), 'ok');
      if (r.compacted && r.summary) { apMsgs = [{ role: 'assistant', content: r.summary, meta: true }, ...apMsgs.slice(-4)]; toast('🗜 上下文接近上限，已自动压缩早前对话', 'ok'); }
      if (r.truncated) toast('⚠️ 这条回复太长被截断了——发送「继续」让它接着说完', 'err');
      putAssistant(r.text, r.think || '');
    }
    else putAssistant('⚠️ ' + (r.error || '调用失败'), '', true);
  } catch (e) { putAssistant('⚠️ ' + e.message, '', true); }
  apBusy = false; apSave(); apRender();
  if (apQueue.length) { const q = apQueue.shift(); apFiles = q.files; apSkills = q.skills; apSend(); }
}
/* ---------------- 后台任务中心 ---------------- */
(function taskCenter() {
  const btn = $('#taskBtn'), panel = $('#taskPanel'), badge = $('#taskBadge');
  if (!btn || !panel) return;
  let data = { running: [], recent: [] }, open = false;
  const fmt = (ts) => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0'); };
  const ms = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : Date.now(); };
  const dur = (a, b) => { const s = Math.max(0, Math.round(((b ? ms(b) : Date.now()) - ms(a)) / 1000)); return s >= 60 ? Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒' : s + ' 秒'; };
  const goBtn = (t) => t.nodeRef && t.nodeRef.node ? `<button class="task-go" data-p="${esc(t.nodeRef.proj || '')}" data-n="${esc(t.nodeRef.node)}">定位</button>` : '';
  const render = () => {
    const run = data.running || [], rec = data.recent || [];
    badge.hidden = !run.length; badge.textContent = String(run.length);
    btn.classList.toggle('task-act', !!run.length);
    if (!open) return;
    panel.innerHTML = `<div class="task-h">后台任务${run.length ? ` <b class="task-rn">${run.length} 个进行中</b>` : ''}</div>`
      + (run.length ? run.map(t => `<div class="task-i"><span class="task-spin">⏳</span><div class="task-t"><b>${esc(t.title)}</b>${t.nodeRef && t.nodeRef.label ? `<span class="task-n">${esc(t.nodeRef.label)}</span>` : ''}<small>${fmt(t.createdAt)} 开始 · 已运行 ${dur(t.createdAt)}</small></div>${goBtn(t)}</div>`).join('') : '<div class="task-empty">当前没有运行中的任务</div>')
      + (rec.length ? `<div class="task-h2">最近完成（1 小时内）</div>` + rec.map(t => `<div class="task-i"><span>${t.status === 'done' ? '✅' : '❌'}</span><div class="task-t"><b>${esc(t.title)}</b>${t.error ? `<small class="task-e">${esc(t.error)}</small>` : ''}<small>${fmt(t.createdAt)} · 用时 ${dur(t.createdAt, t.doneAt)}</small></div>${goBtn(t)}</div>`).join('') : '');
    $$('.task-go', panel).forEach(b => b.onclick = () => {
      try { if (b.dataset.p) localStorage.setItem('cvProjId', b.dataset.p); } catch { }
      location.hash = '#/canvas'; setOpen(false);
      let tries = 0; const iv = setInterval(() => { if (window.cvLocate && (window.cvLocate(b.dataset.n) || ++tries > 8)) clearInterval(iv); }, 700);
    });
  };
  const pull = () => api('/api/tasks').then(r => { if (r && r.ok) { data = r; render(); } }).catch(() => { });
  const setOpen = (on) => { open = on; panel.hidden = !on; if (on) { render(); pull(); } };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(panel.hidden); });
  document.addEventListener('click', (e) => { if (open && !panel.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  setInterval(pull, 4000); pull();
})();
function wireAgentPanel() {
  const panel = $('#agentPanel');
  if (!panel) return;
  document.addEventListener('click', (e) => { if (e.target.closest('#chatBtn')) setOpen(panel.hidden); });
  const desktop = () => matchMedia('(min-width: 901px)').matches;
  const setOpen = (on) => {
    panel.hidden = !on;
    document.body.classList.toggle('agent-open', on);
    try { localStorage.setItem('studioAgentOpen', on ? '1' : '0'); } catch { }
    if (on) { apRender(); apProjLabel(); setTimeout(() => { const t = $('#apTa'); if (t && !panel.hidden) t.focus(); }, 60); }
  };
  document.body.classList.toggle('agent-open', !panel.hidden);
  const syncApTop = () => { const tb = $('.topbar'); if (tb) document.documentElement.style.setProperty('--ap-top', tb.offsetHeight + 'px'); };
  syncApTop(); window.addEventListener('resize', syncApTop);
  try { new MutationObserver(syncApTop).observe(document.querySelector('.topbar'), { childList: true, subtree: true, attributes: true }); } catch { }
  setInterval(syncApTop, 2000);
  window._agentRoute = (onCanvas) => {
    if (!onCanvas) setOpen(false);
  };
  /* 默认收起；点「🤖 助手」展开 */
  $('#apX').onclick = () => setOpen(false);
  $('#apClear').onclick = () => { apMsgs = []; apQueue = []; apSave(); apRender(); };
  $('#apSend').onclick = apSend;
  $('#apFile').onclick = () => $('#apFileIn').click();
  const apAddFiles = async (list) => {
    for (const f of list) {
      if (f.size > 15 * 1024 * 1024) { toast(`「${f.name}」超过 15MB，已跳过`, 'err'); continue; }
      try { apFiles.push(await apReadFile(f)); } catch { toast(`「${f.name}」读取失败`, 'err'); }
    }
    apRenderPrev();
  };
  panel.addEventListener('dragover', e => { e.preventDefault(); panel.classList.add('ap-drop'); });
  panel.addEventListener('dragleave', e => { if (!e.relatedTarget) panel.classList.remove('ap-drop'); });
  panel.addEventListener('drop', e => { e.preventDefault(); panel.classList.remove('ap-drop'); if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) apAddFiles([...e.dataTransfer.files]); });
  const taEl = $('#apTa');
  if (taEl) taEl.addEventListener('paste', e => { const fs = e.clipboardData && e.clipboardData.files ? [...e.clipboardData.files] : []; if (fs.length) { e.preventDefault(); apAddFiles(fs); } });
  $('#apFileIn').onchange = async () => {
    for (const f of [...$('#apFileIn').files]) {
      if (f.size > 15 * 1024 * 1024) { toast(`「${f.name}」超过 15MB，已跳过`, 'err'); continue; }
      try { apFiles.push(await apReadFile(f)); } catch { toast(`「${f.name}」读取失败`, 'err'); }
    }
    $('#apFileIn').value = '';
    apRenderPrev();
  };
  $('#apSkill').onclick = () => apOpenMenu('');
  $('#apOpt').onclick = () => openPromptOptimize(() => $('#apTa').value, (t) => { const ta = $('#apTa'); ta.value = t; ta.focus(); });
  $('#apPersona').onclick = async () => {
    const box = $('#apPersonaBox');
    box.hidden = !box.hidden;
    $('#apPersona').classList.toggle('on', !box.hidden);
    if (!box.hidden && !box._loaded) {
      try { const s = await api('/api/settings'); $('#apSysTa').value = s.agentSys || ''; box._loaded = true; } catch { }
    }
  };
  $('#apSysSave').onclick = async () => {
    const v = $('#apSysTa').value.trim();
    try {
      await api('/api/settings', { method: 'POST', body: JSON.stringify({ agentSys: v }) });
      toast(v ? '已保存助手设定 ✓' : '已清除助手设定', 'ok');
      $('#apPersona').classList.toggle('on', !!v);
      $('#apPersonaBox').hidden = true;
    } catch { toast('保存失败', 'err'); }
  };
  $('#apSysClear').onclick = async () => {
    $('#apSysTa').value = '';
    try { await api('/api/settings', { method: 'POST', body: JSON.stringify({ agentSys: '' }) }); $('#apPersona').classList.remove('on'); toast('已清除助手设定', 'ok'); } catch { }
  };
  api('/api/settings').then(s => { if (s.agentSys) $('#apPersona').classList.add('on'); }).catch(() => { });
  const ta = $('#apTa');
  ta.addEventListener('input', () => {
    const m = ta.value.match(/(^|\s)\/([^\s\/]*)$/);
    if (m) apOpenMenu(m[2]);
    else $('#apMenu').hidden = true;
  });
  ta.addEventListener('keydown', (e) => {
    const menu = $('#apMenu');
    if (!menu.hidden && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Escape') { menu.hidden = true; return; }
      if (e.key === 'Enter' || e.key === 'Tab') { apPickSkill(apMenuIdx); return; }
      apMenuIdx = (apMenuIdx + (e.key === 'ArrowDown' ? 1 : apMenuList.length - 1)) % apMenuList.length;
      apMenuHi();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); apSend(); }
  });
  api('/api/settings').then(s => {
    const el = $('#apModel');
    const act = (s.providers || []).find(p => p.active) || (s.providers || [])[0];
    if (el) { const src = act ? act.name + (act.model ? ' · ' + act.model : '') : '未配置供应商'; el.textContent = src; el.title = '当前使用：' + src + '（设置 → Agent 供应商 可切换）'; }
  }).catch(() => { });
  /* 默认收起：用户点「🤖 助手」展开 */
}

(async function boot() {
  try { state.formW = parseInt(localStorage.getItem('studioFormW')) || 0; } catch { }
  try { state.stageH = parseInt(localStorage.getItem('studioStageH')) || 0; } catch { }
  try { state.stageW = parseInt(localStorage.getItem('studioStageW')) || 0; } catch { }
  $('#freeBtn').addEventListener('click', freeVram);
  $('#gearBtn').addEventListener('click', openSettings);
  wireAgentPanel();
  try { if (!localStorage.getItem('cvProjId')) { const d = await api('/api/projects'); if (d.current) { localStorage.setItem('cvProjId', d.current); apLoad(); } } } catch { }
  apProjLabel();
  $('#vramChip').addEventListener('click', vramTake);
  try { const s = await api('/api/settings'); state.vramAssist = s.vramAssist === true; } catch { }
  const fb0 = $('#freeBtn'); if (fb0) fb0.hidden = !state.vramAssist;
  vramChipRefresh(); setInterval(vramChipRefresh, 15000);
  try {
    const r = await api('/api/features');
    state.features = r.features; state.cats = r.cats; state.samplers = r.samplers; state.schedulers = r.schedulers;
  } catch (e) {
    $('#main').innerHTML = '<div class="empty-tip"><span class="big">😵</span>加载功能失败：' + esc(e.message) + '</div>';
    return;
  }
  try { const a = await api('/api/audit'); if (a && a.ok) state.avail = a.features; } catch { /* 体检失败不隐藏任何功能 */ }
  try { const fv = await api('/api/favorites'); state.favorites = fv.favorites || []; } catch { state.favorites = []; }
  navigate();
  pollHealth();
  setInterval(pollHealth, 9000);
})();
