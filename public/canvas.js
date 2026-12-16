/* ============ Comfy Studio · 无限画布 v2（卡片 + 生成条 + 参数面板） ============ */
'use strict';

const CV = { nodes: [], links: [], groups: [], view: { x: 80, y: 60, z: 1 }, seq: 1, loaded: false, alive: false, saveTimer: null, fetching: false, sel: null, sels: [] };
/* 顶栏实际高度 → CSS 变量，画布高度 = 100dvh - 顶栏 */
{ const tb = document.querySelector('.topbar'); const setTb = () => tb && document.documentElement.style.setProperty('--tb-h', tb.offsetHeight + 'px'); setTb(); addEventListener('resize', setTb); }
const cvFeat = (id) => id === '_agent_text' ? AGENT_FEAT : (state.features || []).find(f => f.id === id);
/* 内置节点：Agent 生成文本（不走 ComfyUI，走设置里的默认供应商） */
const AGENT_FEAT = { id: '_agent_text', title: 'Agent 文本', desc: '用 Agent 大模型写提示词、文案、创意，输出可连线到任何节点的提示词', icon: '🤖', cat: 'text', kind: 'agent_text', inputs: {} };
const cvNode = (id) => CV.nodes.find(n => n.id === id);
const CV_COLORS = { image: '#7aa2ff', video: '#b78aff', audio: '#4ecdc4', text: '#ffd166' };
const CV_W = 270;

const cvProjQ = () => { const id = localStorage.getItem('cvProjId') || ''; return id ? '?id=' + encodeURIComponent(id) : ''; };
function cvSave() {
  /* 画布未加载（用户从未进入画布视图）时拒存：防止对空 CV.nodes 的脚本操作把服务端画布覆盖掉 */
  if (!CV.proj) return;
  clearTimeout(CV.saveTimer);
  CV.saveTimer = setTimeout(() => {
    CV.nodes.forEach(n => { const el = document.querySelector('.cv-node[data-id="' + n.id + '"]'); if (el && el.offsetWidth) { n._w = el.offsetWidth; n._h = el.offsetHeight; } });
    api('/api/canvas' + cvProjQ(), { method: 'POST', body: JSON.stringify({ nodes: CV.nodes, links: CV.links, groups: CV.groups, view: CV.view, seq: CV.seq }) }).catch(() => {});
  }, 800);
}
async function cvFetch() {
  if (CV.fetching) return; CV.fetching = true;
  try {
    const r = await api('/api/canvas' + cvProjQ());
    if (r.project) { CV.proj = r.project; try { if (window.apSwitchProj) apSwitchProj(r.project.id); } catch { } localStorage.setItem('cvProjId', r.project.id); const nm = $('#cvProjName'); if (nm) nm.textContent = r.project.name; }
    const c = r.canvas;
    if (c && Array.isArray(c.nodes)) {
      CV.nodes = c.nodes.filter(n => cvFeat(n.feat));
      CV.links = (c.links || []).filter(l => cvNode(l.from?.node) && cvNode(l.to?.node));
      CV.view = c.view || CV.view; CV.seq = c.seq || 1;
      CV.groups = Array.isArray(c.groups) ? c.groups.filter(g => g && Array.isArray(g.members)) : [];
      CV.nodes.forEach(n => {
        n.params = n.params || {}; n.uploads = n.uploads || {}; n.out = n.out || [];
        if (n.status === 'run') { if (n.jobId) cvPoll(n); else n.status = 'idle'; }
      });
    }
  } catch { /* 首次进入无存档 */ }
  CV.fetching = false;
  if (CV.alive) { cvRenderNodes(); cvApplyView(); if (CV.nodes.some(n => !n._w)) cvSave(); }
}

/* ---------------- 端口 / 参数 ---------------- */
function cvSlots(n) {
  const f = cvFeat(n.feat); const s = [];
  if (f.kind === 'agent_text') return [];
  if (f.kind === 'compare') return [
    { slot: 'image', type: 'image', label: '图 A（左）' },
    { slot: 'image2', type: 'image', label: '图 B（右）' },
  ];
  const ic = f.inputs?.image || 0;
  for (let i = 1; i <= ic; i++) s.push({ slot: i === 1 ? 'image' : 'image' + i, type: 'image', label: f.inputLabels?.[i - 1] || (ic === 1 ? '图像' : '图 ' + i) });
  const vc = f.inputs?.video || 0;
  for (let i = 1; i <= vc; i++) s.push({ slot: i === 1 ? 'video' : 'video' + i, type: 'video', label: f.videoLabels?.[i - 1] || '视频 ' + i });
  const ac = f.inputs?.audio || 0;
  for (let i = 1; i <= ac; i++) s.push({ slot: i === 1 ? 'audio' : 'audio' + i, type: 'audio', label: f.audioLabels?.[i - 1] || '音色 ' + i });
  s.push({ slot: 'prompt', type: 'text', label: '提示词' });
  return s;
}
const cvPrimary = (n) => ['video', 'image', 'audio', 'text'].find(k => (n.out || []).some(r => r.kind === k));
/* 空节点也给出输出端口：按功能推断将产出的类型 */
const cvOutKind = (n) => {
  const p = cvPrimary(n); if (p) return p;
  const f = cvFeat(n.feat); if (!f || f.kind === 'compare') return null;
  if (f.kind === 'agent_text' || ['describe', 'tagger'].includes(f.kind)) return 'text';
  if (f.cat === 'video') return 'video';
  if (f.cat === 'audio') return 'audio';
  return 'image';
};
function cvExpect(f) {
  if (f.kind === 'agent_text') return '文本';
  if (['describe', 'tagger'].includes(f.kind)) return '文本';
  if (f.cat === 'video') return '视频';
  if (f.cat === 'audio') return '音频';
  if (f.cat === '3d') return '模型';
  return '图片';
}
const cvLinked = (id, slot) => CV.links.find(l => l.to.node === id && l.to.slot === slot);
const inputUrl = (name) => `/api/file?name=${encodeURIComponent(name)}&subfolder=&type=input`;
const CV_STEP = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'fluxFill', 'outpaint', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'controlnet', 'h3Image', 'portrait'];
const CV_CFG = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'h3Image', 'portrait'];
const CV_LAB = { model: '模型', __ratio: '比例', mp: '分辨率', accel: '加速方式', seconds: '时长', frames: '帧数', duration: '时长', refSize: '参考图模式', shot: '构图', steps: '步数', cfg: 'CFG', task: '识别模式', threshold: '阈值', scale: '放大倍数', controlType: '控制类型', lyrics: '歌词', negative: '负面提示词', lora: '风格 LoRA', sampler: '采样器', scheduler: '调度器', guidance: 'Guidance', strength: '重绘幅度', seed: '种子（留空随机）', loraStrength: 'LoRA 强度', shift: 'Shift', fps: '帧率', videoFrames: '视频帧数', motionBucket: '运动强度', ctrlEnd: '控制结束', quick: '极速模式（LoRA 4 步）', pbr: 'PBR 材质贴图', faceCount: '面数', expand: '外扩比例 %', voice: '音色' };
/* MiniMax 官方档位：w=ceil(√(MP·ar)/32)·32，h 取整到 32（与工作室一致） */
const cvMpWH = (arW, arH, mp) => { const ar = arW / arH; const w = Math.ceil(Math.sqrt(mp * 1e6 * ar) / 32) * 32; const h = Math.max(32, Math.round(w / ar / 32) * 32); return [w, h]; };
function cvFields(f) {
  const F = [];
  if (f.lyrics) F.push({ k: 'lyrics', t: 'ta', ph: '歌词（留空自动生成）' });
  if (f.models && f.models.length > 1) F.push({ k: 'model', t: 'sel', opts: f.models.map(m => [m.v, m.label]) });
  if (f.ratios) F.push({ k: '__ratio', t: 'sel', opts: f.ratios.map(r => [r[1] + 'x' + r[2], r[0]]) });
  if (f.mp) F.push({ k: 'mp', t: 'sel', opts: f.mp.map(m => [m, m + 'MP']) });
  if (f.controls) F.push({ k: 'controlType', t: 'sel', opts: f.controls.map(c => [c.v, c.label]) });
  if (f.scales) F.push({ k: 'scale', t: 'sel', opts: f.scales.map(s => [s, s + '×']) });
  if (f.seconds) F.push({ k: 'seconds', t: 'sel', opts: f.seconds.map(s => [s, s + '秒']) });
  if (f.frames) F.push({ k: 'frames', t: 'sel', opts: f.frames.map(s => [s, s + '帧']) });
  if (f.durations) F.push({ k: 'duration', t: 'sel', opts: f.durations.map(s => [s, s + '秒']) });
  if (f.refModes) F.push({ k: 'refSize', t: 'sel', opts: [['match', 'match 快'], ['max', 'max 最像']] });
  if (f.pControls) F.push({ k: 'shot', t: 'sel', opts: f.pControls.shots.map(s => [s, s]) });
  if (f.loras) F.push({ k: 'lora', t: 'opt', opts: [['', '无 LoRA'], ...f.loras.map(l => [l.v, l.label])] });
  if (f.defaults && 'negative' in f.defaults) F.push({ k: 'negative', t: 'ta', ph: '不想要出现的元素，可留空（留空用该模型默认负面）' });
  if (CV_STEP.includes(f.kind)) F.push({ k: 'steps', t: 'num' });
  if (CV_CFG.includes(f.kind)) F.push({ k: 'cfg', t: 'num' });
  if (f.defaults && 'guidance' in f.defaults) F.push({ k: 'guidance', t: 'num' });
  if (f.defaults && 'strength' in f.defaults) F.push({ k: 'strength', t: 'num' });
  if (CV_STEP.includes(f.kind)) {
    const smps = (typeof state !== 'undefined' && state.samplers) || [];
    const schs = (typeof state !== 'undefined' && state.schedulers) || [];
    if (smps.length) F.push({ k: 'sampler', t: 'opt', opts: smps.map(s => [s, s]) });
    if (schs.length) F.push({ k: 'scheduler', t: 'opt', opts: schs.map(s => [s, s]) });
    F.push({ k: 'seed', t: 'num' });
  }
  if (f.loras) F.push({ k: 'loraStrength', t: 'num' });
  if (f.defaults && 'shift' in f.defaults) F.push({ k: 'shift', t: 'num' });
  if (f.defaults && 'fps' in f.defaults) F.push({ k: 'fps', t: 'num' });
  if (f.kind === 'svd') { F.push({ k: 'videoFrames', t: 'num' }); F.push({ k: 'motionBucket', t: 'num' }); }
  if (f.kind === 'controlnet') F.push({ k: 'ctrlEnd', t: 'num' });
  if (f.quickLora) F.push({ k: 'quick', t: 'chk' });
  if (f.kind === 'hunyuan3d') { F.push({ k: 'faceCount', t: 'num' }); F.push({ k: 'pbr', t: 'chk' }); }
  if (f.expand) F.push({ k: 'expand', t: 'num' });
  if (f.kind === 'tts') F.push({ k: 'voice', t: 'opt', opts: [] });
  if (f.kind === 'describe') F.push({ k: 'task', t: 'sel', opts: [['zh_vision', '中文详述'], ['more_detailed_caption', '超详英文'], ['detailed_caption', '详细英文'], ['caption', '一句话英文']] });
  if (f.kind === 'tagger') F.push({ k: 'threshold', t: 'num' });
  if (f.turbo) F.push({ k: 'accel', t: 'sel', opts: [['turbo', '⚡官方 Turbo'], ['pika', '🟣 Pika Flex'], ['off', '🐢 原速']] });
  return F;
}
function cvParam(n, k) { const f = cvFeat(n.feat); return n.params[k] !== undefined ? n.params[k] : defaultForm(f)[k]; }
function cvSummary(n) {
  const f = cvFeat(n.feat); const bits = [];
  if (f.ratios) bits.push(cvParam(n, 'w') + '×' + cvParam(n, 'h'));
  if (f.seconds) bits.push(cvParam(n, 'seconds') + '秒');
  if (f.frames) bits.push(cvParam(n, 'frames') + '帧');
  if (f.durations) bits.push(cvParam(n, 'duration') + '秒');
  if (f.scales) bits.push(cvParam(n, 'scale') + '×');
  if (CV_STEP.includes(f.kind)) bits.push(cvParam(n, 'steps') + '步');
  if (f.turbo) bits.push({ turbo: 'Turbo', pika: 'Pika', off: '原速' }[cvParam(n, 'accel')] || (cvParam(n, 'turbo') ? 'Turbo' : '高质量'));
  return bits.join(' · ') || '参数设置';
}

/* ---------------- 渲染 ---------------- */
function renderCanvas() {
  state.feature = null;
  CV.alive = true;
  $('#main').innerHTML = `
  <div class="cv-wrap">
    <div class="cv-toolbar">
      <button class="cv-projbtn" id="cvProj" title="画布项目">📁 <span id="cvProjName">画布</span> ▾</button>
      <button class="btn primary sm" id="cvAdd">＋ 添加节点</button>
      <button class="btn ghost sm" id="cvRunAll">▶ 全部运行</button>
      <button class="btn ghost sm" id="cvFit" title="适应内容">⛶</button>
      <button class="btn ghost sm" id="cvZoomOut">－</button>
      <button class="btn ghost sm" id="cvZoomIn">＋</button>
      <span class="cv-hint">右键空白加节点 · 左键选节点 · 左键拖框选 · 中键按住移动画布 · 滚轮缩放</span>
      <button class="btn ghost sm" id="chatBtn" title="Agent 创作助手">🤖 助手</button>
    </div>
    <div class="cv-viewport" id="cvViewport">
      <div class="cv-world" id="cvWorld"><svg class="cv-edges" id="cvEdges"></svg></div>
    </div>
    <div class="cv-dock" id="cvDock" hidden></div>
    <div class="cv-settings" id="cvSettings" hidden></div>
  </div>`;
  cvBind();
  if (!CV.loaded) { CV.loaded = true; cvFetch(); }
  else { cvRenderNodes(); cvRenderDock(); cvApplyView(); cvSettings(CV.sel ? cvNode(CV.sel) : null); }
}
const cvWorld = () => $('#cvWorld');
function cvApplyView() {
  const w = cvWorld(); if (!w) return;
  w.style.transform = `translate(${CV.view.x}px, ${CV.view.y}px) scale(${CV.view.z})`;
  const vp = $('#cvViewport');
  if (vp) { vp.style.backgroundPosition = `${CV.view.x}px ${CV.view.y}px`; vp.style.backgroundSize = `${26 * CV.view.z}px ${26 * CV.view.z}px`; }
}
/* 取节点输入图（上游连线输出或本节点上传）的真实像素尺寸，用于「原图」比例下快捷分辨率/滑杆基准 */
function cvInputDims(n, slot = 'image') {
  return new Promise(res => {
    let u = '';
    const l = cvLinked(n.id, slot);
    if (l) { const s = cvNode(l.from.node); const r = (s && s.out || []).find(x => x.kind === 'image'); if (r) u = fileUrl(r); }
    if (!u && n.uploads[slot] && n.uploads[slot].name) u = inputUrl(n.uploads[slot].name);
    if (!u) return res(null);
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => res(null);
    im.src = u;
  });
}
/* 对比节点：取 A/B 两张图的 url（上游连线或本节点上传） */
function cvCmpUrls(n) {
  const get = (slot) => {
    const l = cvLinked(n.id, slot);
    if (l) { const src = cvNode(l.from.node); const r = (src?.out || []).find(x => x.kind === 'image'); if (r) return fileUrl(r); }
    const u = n.uploads[slot]; if (u?.name) return inputUrl(u.name);
    return '';
  };
  return [get('image'), get('image2')];
}
function cvPreviewHtml(n) {
  const f = cvFeat(n.feat);
  if (f.kind === 'compare') {
    const [a, b] = cvCmpUrls(n);
    if (a && b) return `<div class="cv-cmp2" title="点击打开对比（可拖动分割线 / 滚轮缩放）"><img src="${a}" draggable="false"><img src="${b}" draggable="false"></div>`;
    return `<div class="cv-empty"><span>⇄</span><i>连入或上传两张图</i></div>`;
  }
  const prim = cvPrimary(n);
  const r = prim ? (n.out || []).find(x => x.kind === prim) : null;
  if (!r) {
    return `<div class="cv-empty"><span>${f.icon || '🖼️'}</span><i>空${cvExpect(f)}节点</i></div>`;
  }
  if (r.kind === 'image') return `<img class="cv-prev" src="${fileUrl(r)}" alt="" onload="cvFitCard(this)">`;
  if (r.kind === 'video') return `<video class="cv-prev" src="${fileUrl(r)}" muted preload="metadata" onloadedmetadata="cvFitCard(this)"></video>`;
  if (r.kind === 'audio') return `<div class="cv-audio"><span>🎵</span><audio controls preload="metadata" src="${fileUrl(r)}"></audio></div>`;
  if (r.kind === 'text') return `<div class="cv-textout">${esc((r.content || '').slice(0, 800))}</div>`;
}
function cvFitCard(el) {
  const card = el.closest('.cv-card'); if (!card) return;
  const nw = el.naturalWidth || el.videoWidth, nh = el.naturalHeight || el.videoHeight;
  if (!nw || !nh) return;
  const sc = Math.min(CV_W / nw, 470 / nh, 1.6);
  const fw = Math.round(nw * sc);
  card.style.width = fw + 'px';
  card.style.height = Math.round(nh * sc) + 'px';
  card.style.margin = fw < CV_W ? '0 auto' : '';
  cvRenderEdges();
}
function cvComposerHtml(n) {
  const f = cvFeat(n.feat);
  if (f.inputs?.mask) return `<div class="cv-masknote">🎭 该功能需要涂抹蒙版，请在「功能广场」卡片模式使用</div>`;
  const slots = cvSlots(n).filter(s => s.type !== 'text');
  const pl = cvLinked(n.id, 'prompt');
  const srcName = (l) => esc(cvFeat(cvNode(l.from.node)?.feat)?.title || '上游');
  const slotOne = (s, idx) => {
    const l = cvLinked(n.id, s.slot);
    if (l) return `<div class="cv-slot link" data-slot="${s.slot}" data-type="${s.type}" style="border-color:${CV_COLORS[s.type]}" title="${esc(s.label)} ← ${srcName(l)}">${cvSlotThumb(n, s, l)}<b class="cv-slot-n">${idx}</b></div>`;
    if (n.uploads[s.slot]?.name) return `<div class="cv-slot" data-slot="${s.slot}" data-type="${s.type}" title="${esc(s.label)}">${s.type === 'image' ? `<img src="${inputUrl(n.uploads[s.slot].name)}">` : s.type === 'audio' ? '🎵' : '🎬'}<button class="cv-slot-x" data-xslot="${s.slot}">✕</button></div>`;
    return `<div class="cv-slot add" data-slot="${s.slot}" data-type="${s.type}" title="点击上传${esc(s.label)}，或从上游 ● 拖线接入"><span>＋</span></div>`;
  };
  /* 多种参考类型（图/视频/音频）分组显示，序号按类型各自编号——与提示词里「图1」「视频1」的叫法一致 */
  const groups = [];
  for (const s of slots) { let g = groups.find(x => x.type === s.type); if (g) g.items.push(s); else groups.push({ type: s.type, items: [s] }); }
  const multiGrp = groups.length > 1;
  const TYPE_LAB = { image: '🖼 参考图', video: '🎬 参考视频', audio: '🎵 参考音频' };
  const slotHtml = multiGrp
    ? groups.map(g => `<div class="cv-cp-grp"><b>${TYPE_LAB[g.type] || g.type} ${g.items.length}</b><div class="cv-cp-slots">${g.items.map((s, i) => slotOne(s, i + 1)).join('')}</div></div>`).join('')
    : slots.map((s, i) => slotOne(s, i + 1)).join('');
  const promptChip = (NO_PROMPT.includes(f.kind) || f.kind === 'agent_text') ? ''
    : pl
    ? `<div class="cv-slot text link" data-slot="prompt" style="border-color:${CV_COLORS.text}" title="提示词来自上游">📝 ${srcName(pl)}</div>`
    : `<div class="cv-slot text" title="可从文本节点的 ● 拖线接入">📝 提示词</div>`;
  const ph = f.kind === 'agent_text' ? '让 Agent 写什么？如：写一段雨夜赛博朋克人像的绘图提示词…' : f.lyrics ? '描述音乐风格…' : NO_PROMPT.includes(f.kind) ? '（该功能无需提示词）' : '描述要生成的内容…';
  const promptTa = NO_PROMPT.includes(f.kind) ? '' : `<textarea class="cv-cp-ta" data-k="prompt" rows="3" placeholder="${esc(ph)}" ${pl ? 'disabled title="已由上游文本连线提供"' : ''}>${esc(pl ? '🔗 使用上游文本输出' : (cvParam(n, 'prompt') || ''))}</textarea>`;
  return `
  <div class="cv-composer">
    ${slots.length || pl ? `<div class="cv-cp-lab">参考内容</div>${multiGrp ? `<div class="cv-cp-grps">${slotHtml}</div><div class="cv-cp-slots">${promptChip}</div>` : `<div class="cv-cp-slots">${slotHtml}${promptChip}</div>`}` : ''}
    ${promptTa}
    <div class="cv-cp-bar">
      ${f.kind === 'compare' ? `<span class="cv-cmp-hint">⇄ 连两张图即可对比 · 点图打开滑块对比</span>` : `
      ${promptTa && !pl ? `<button class="cv-cp-opt" title="用 AI 优化提示词（中英可选）">✨</button><button class="cv-cp-preset" title="插入提示词预设（含负面）">📚</button>` : ''}
      <button class="cv-cp-cfg">⚙️ ${esc(cvSummary(n))}</button>
      ${n.status === 'run' ? `<button class="cv-cp-stop" title="停止">⏹</button>` : `<button class="cv-cp-run" title="运行">↑</button>`}`}
    </div>
  </div>`;
}
function cvSlotThumb(n, s, l) {
  const src = cvNode(l.from.node);
  const r = (src?.out || []).find(x => x.kind === s.type);
  if (!r) return s.type === 'image' ? '🖼️' : '·';
  if (r.kind === 'image') return `<img src="${fileUrl(r)}">`;
  if (r.kind === 'video') return `<video src="${fileUrl(r)}" muted preload="metadata"></video>`;
  if (r.kind === 'audio') return '🎵';
  return '📝';
}
function cvNodeHtml(n) {
  const f = cvFeat(n.feat);
  const sel = cvIsSel(n.id);
  const prim = cvPrimary(n);
  const r = prim ? (n.out || []).find(x => x.kind === prim) : null;
  const w = f.kind === 'agent_text' ? 520 : +cvParam(n, 'w') || 1024, h = f.kind === 'agent_text' ? 400 : +cvParam(n, 'h') || 1024;
  const sc = Math.min(CV_W / w, 470 / h, 1.6);
  const cardW = Math.round(w * sc), cardH = Math.round(h * sc);
  const st = n.status === 'run' ? '<span class="cv-ts run">运行中…</span>' : n.status === 'err' ? `<span class="cv-ts err" title="${esc(n.err || '')}">失败</span>` : n.status === 'done' ? '<span class="cv-ts ok">✓</span>' : '';
  return `
  ${CV.sel === n.id ? `<div class="cv-tools">${r && r.kind !== 'text' ? `<button data-t="dl" title="下载">⬇</button>` : ''}<button data-t="copy" title="复制节点（Ctrl+C）">📋</button><button data-t="del" title="删除">🗑</button></div>` : ''}
  <div class="cv-title"><b class="cv-tname" title="双击重命名">${esc(n.name ? n.name + ' · ' + f.title : f.title)}</b>${st}${(CV.groups || []).some(g => (g.members || []).includes(n.id)) ? '<button class="cv-ungroup" title="脱离分组">⏏ 脱离</button>' : ''}</div>
  <div class="cv-card${sel ? ' sel' : ''}" style="height:${cardH}px;width:${cardW}px${cardW < 270 ? ';margin:0 auto' : ''}">
    ${cvPreviewHtml(n)}
    ${(f.kind === 'compare' ? cvCmpUrls(n).every(Boolean) : r && (prim === 'image' || prim === 'video' || prim === 'text') && n.status !== 'run') ? `<button class="cv-zoom" title="${prim === 'text' ? '查看全文' : '放大查看'}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.8-4.8M10.5 7.8v5.4M7.8 10.5h5.4"/></svg></button>` : ''}
    ${n.status === 'run' ? `<div class="cv-runov"><div class="cv-spin"></div><i>${n.prog ? n.prog + '%' : '生成中…'}</i></div>` : ''}
    <i class="cv-dot in" data-dir="in" title="输入"></i>
    ${(() => { const ok = cvOutKind(n); return ok ? `<i class="cv-dot out" data-dir="out" data-kind="${ok}" style="border-color:${CV_COLORS[ok]}" title="${prim ? '拖我 → 引用生成' : '拖我 → 连线（运行后产出' + ({ text: '文本', image: '图片', video: '视频', audio: '音频' }[ok]) + '）'}"></i>` : ''; })()}
  </div>`;
}
function cvGroupRect(g, excludeId) {
  const w = cvWorld(); if (!w) return null;
  const own = (g.x !== undefined && g.w > 0) ? { x: g.x, y: g.y, w: g.w, h: g.h } : null;
  const els = (g.members || []).filter(id => id !== excludeId).map(id => ({ n: cvNode(id), el: w.querySelector(`.cv-node[data-id="${id}"]`) })).filter(x => x.n && x.el);
  if (!els.length) return own;
  let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
  els.forEach(({ n, el }) => { x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + el.offsetWidth); y2 = Math.max(y2, n.y + el.offsetHeight); });
  const pad = 30;
  const r = { x: x1 - pad, y: y1 - pad - 20, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 + 20 };
  if (!own) return r;
  const x = Math.min(own.x, r.x), y = Math.min(own.y, r.y);
  return { x, y, w: Math.max(own.x + own.w, r.x + r.w) - x, h: Math.max(own.y + own.h, r.y + r.h) - y };
}
function cvCreateGroup(x, y) {
  CV.groups = CV.groups || [];
  CV.groups.push({ label: '分组 ' + (CV.groups.length + 1), members: [], x: Math.round(x - 170), y: Math.round(y - 30), w: 340, h: 240 });
  cvSave(); cvRenderGroups();
}
function cvGroupAutoJoin(n, el) {
  const cx = n.x + (el ? el.offsetWidth : 260) / 2, cy = n.y + (el ? el.offsetHeight : 200) / 2;
  let hit = null;
  for (const g of CV.groups || []) {
    const r = cvGroupRect(g, n.id);
    if (r && cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) { hit = g; break; }
  }
  if (!hit || (hit.members || []).includes(n.id)) return false;
  for (const g of CV.groups || []) if (g !== hit) g.members = (g.members || []).filter(m => m !== n.id);
  hit.members.push(n.id);
  CV.groups = (CV.groups || []).filter(g => (g.members || []).length || g.x !== undefined);
  cvRenderNodes();
  return true;
}
function cvRenderGroups() {
  const w = cvWorld(); if (!w) return;
  w.querySelectorAll('.cv-group').forEach(g => g.remove());
  for (const g of CV.groups || []) {
    const r0 = cvGroupRect(g);
    if (!r0) continue;
    const d = document.createElement('div');
    d.className = 'cv-group' + (g.locked ? ' locked' : '');
    d.style.cssText = `left:${r0.x}px;top:${r0.y}px;width:${r0.w}px;height:${r0.h}px;`;
    d.innerHTML = `<span class="cv-gbar" title="拖动移动整组 · 双击重命名"><b>${esc(String(g.label || '分组')).slice(0, 40)}</b><i class="cv-gren" title="重命名分组">✏️</i><i class="cv-glock${g.locked ? ' on' : ''}" title="${g.locked ? '已锁定：点击解锁后才能删除' : '点击锁定：锁定后无法删除分组'}">${g.locked ? '🔒' : '🔓'}</i><i class="cv-gdel" title="删除分组框（不删节点）">✕</i></span>`;
    const sp = d.querySelector('.cv-gbar');
    const del = d.querySelector('.cv-gdel');
    del.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (g.locked) { toast('分组已锁定，请先点 🔓 解锁后再删除', 'err'); return; }
      const cnt = (g.members || []).filter(id => cvNode(id)).length;
      if (cnt && !window.confirm(`分组「${g.label || '分组'}」内还有 ${cnt} 个节点。\n删除分组框？（只删框，节点保留）`)) return;
      CV.groups = (CV.groups || []).filter(x => x !== g); cvSave(); cvRenderGroups();
    });
    const startRename = () => {
      const inp = document.createElement('input');
      inp.className = 'cv-gname'; inp.value = String(g.label || '分组');
      sp.replaceWith(inp); inp.focus(); inp.select();
      let done = false;
      const fin = (save) => { if (done) return; done = true; if (save) { const v = inp.value.trim(); if (v) g.label = v.slice(0, 40); cvSave(); } cvRenderGroups(); };
      inp.addEventListener('keydown', (e2) => { if (e2.key === 'Enter') fin(true); else if (e2.key === 'Escape') fin(false); });
      inp.addEventListener('blur', () => fin(true));
    };
    const ren = d.querySelector('.cv-gren'); const lock = d.querySelector('.cv-glock');
    ren.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    ren.addEventListener('click', (ev) => { ev.stopPropagation(); startRename(); });
    lock.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    lock.addEventListener('click', (ev) => { ev.stopPropagation(); g.locked = !g.locked; cvSave(); cvRenderGroups(); toast(g.locked ? '分组已锁定，锁定后无法删除' : '分组已解锁', 'ok'); });
    /* 原生 dblclick 重命名（不 preventDefault 才不会吞掉它）+ pointerdown 兜底自测双击 */
    sp.addEventListener('dblclick', (ev) => { ev.stopPropagation(); ev.preventDefault(); startRename(); });
    let lastTap = 0;
    sp.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      const now = Date.now();
      if (now - lastTap < 420) { lastTap = 0; startRename(); return; }
      lastTap = now;
      const z = CV.view.z || 1; let lx = ev.clientX, ly = ev.clientY; let moved = false;
      const mm = (g.members || []).map(id => cvNode(id)).filter(Boolean);
      const mv = (e2) => {
        if (!moved && Math.abs(e2.clientX - ev.clientX) + Math.abs(e2.clientY - ev.clientY) < 5) return;
        moved = true;
        const dx = (e2.clientX - lx) / z, dy = (e2.clientY - ly) / z;
        lx = e2.clientX; ly = e2.clientY;
        mm.forEach(n2 => { n2.x += dx; n2.y += dy; const nel = w.querySelector(`.cv-node[data-id="${n2.id}"]`); if (nel) { nel.style.left = n2.x + 'px'; nel.style.top = n2.y + 'px'; } });
        if (g.x !== undefined) { g.x += dx; g.y += dy; }
        cvRenderEdges(); cvRenderGroups();
      };
      const up = () => { document.removeEventListener('pointermove', mv); if (moved) cvSave(); };
      document.addEventListener('pointermove', mv);
      document.addEventListener('pointerup', up, { once: true });
    });
    for (const [dr, sty] of [['n', 'top:-5px;left:10px;right:10px;cursor:ns-resize'], ['s', 'bottom:-5px;left:10px;right:10px;cursor:ns-resize'], ['w', 'left:-5px;top:10px;bottom:10px;cursor:ew-resize'], ['e', 'right:-5px;top:10px;bottom:10px;cursor:ew-resize'], ['nw', 'top:-7px;left:-7px;width:14px;height:14px;cursor:nwse-resize'], ['ne', 'top:-7px;right:-7px;width:14px;height:14px;cursor:nesw-resize'], ['sw', 'bottom:-7px;left:-7px;width:14px;height:14px;cursor:nesw-resize'], ['se', 'bottom:-7px;right:-7px;width:14px;height:14px;cursor:nwse-resize']]) {
      const hd = document.createElement('i');
      hd.className = 'cv-gh'; hd.style.cssText = 'position:absolute;' + sty; hd.style.pointerEvents = 'auto';
      hd.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation(); ev.preventDefault();
        const z = CV.view.z || 1; let lx = ev.clientX, ly = ev.clientY;
        const mv = (e2) => {
          const dx = (e2.clientX - lx) / z, dy = (e2.clientY - ly) / z; lx = e2.clientX; ly = e2.clientY;
          if (g.x === undefined) { const cur = cvGroupRect(g); if (!cur) return; g.x = cur.x; g.y = cur.y; g.w = cur.w; g.h = cur.h; }
          if (dr.includes('e')) g.w = Math.max(140, g.w + dx);
          if (dr.includes('s')) g.h = Math.max(90, g.h + dy);
          if (dr.includes('w')) { const nw = Math.max(140, g.w - dx); g.x += g.w - nw; g.w = nw; }
          if (dr.includes('n')) { const nh = Math.max(90, g.h - dy); g.y += g.h - nh; g.h = nh; }
          d.style.cssText = `left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px;`;
        };
        const up = () => { document.removeEventListener('pointermove', mv); cvSave(); };
        document.addEventListener('pointermove', mv);
        document.addEventListener('pointerup', up, { once: true });
      });
      d.appendChild(hd);
    }
    w.insertBefore(d, w.firstChild);
  }
}
function cvRenderNodes() {
  const w = cvWorld(); if (!w) return;
  w.querySelectorAll('.cv-node').forEach(e => e.remove());
  for (const n of CV.nodes) {
    const el = document.createElement('div');
    el.className = 'cv-node';
    el.dataset.id = n.id;
    el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    el.innerHTML = cvNodeHtml(n);
    w.appendChild(el);
    cvBindNode(el, n);
  }
  cvRenderEdges();
  cvRenderGroups();
}
function cvRenderOne(n) {
  const old = cvWorld()?.querySelector(`.cv-node[data-id="${n.id}"]`);
  if (!old) return;
  const el = document.createElement('div');
  el.className = 'cv-node'; el.dataset.id = n.id;
  el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
  el.innerHTML = cvNodeHtml(n);
  old.replaceWith(el);
  cvBindNode(el, n);
  cvRenderEdges();
  if (CV.sel === n.id) { cvRenderDock(); cvSettings(n); }
}
function cvUpdateStatus(n) {
  const el = cvWorld()?.querySelector(`.cv-node[data-id="${n.id}"]`);
  if (!el) return;
  const t = el.querySelector('.cv-ts'); if (t) { t.className = 'cv-ts run'; t.textContent = '运行中…'; }
  const ov = el.querySelector('.cv-runov i'); if (ov) ov.textContent = n.prog ? n.prog + '%' : '生成中…';
  if (CV.sel === n.id) { const cs = $('#cvDock .cv-cp-st'); if (cs) cs.textContent = n.prog ? `⏳ ${n.prog}%` : '⏳ 运行中…'; }
}
function cvSelect(id) {
  if (CV.sel === id && !(CV.sels || []).length) return;
  CV.sel = id; CV.sels = [];
  cvRenderNodes();
  cvRenderDock();
  cvSettings(id ? cvNode(id) : null);
}
/* 多选：sels 为选中 id 集合；sel 为主选中（唯一时=该节点，供属性面板用） */
function cvIsSel(id) { return id === CV.sel || (CV.sels || []).includes(id); }
function cvSelIds() { const s = new Set(CV.sels || []); if (cvNode(CV.sel || '')) s.add(CV.sel); return [...s]; }
function cvSelectMulti(ids) { CV.sels = ids; CV.sel = ids.length === 1 ? ids[0] : null; cvRenderNodes(); cvRenderDock(); cvSettings(CV.sel ? cvNode(CV.sel) : null); }
function cvToggleSel(id) { const s = new Set(cvSelIds()); s.has(id) ? s.delete(id) : s.add(id); cvSelectMulti([...s]); }

/* ---------------- 连线 ---------------- */
function cvPortXY(el) {
  const wr = cvWorld().getBoundingClientRect(); const r = el.getBoundingClientRect();
  return [(r.left + r.width / 2 - wr.left) / CV.view.z, (r.top + r.height / 2 - wr.top) / CV.view.z];
}
function cvEdgePath(x1, y1, x2, y2) {
  const dx = Math.max(40, Math.min(160, Math.abs(x2 - x1) * 0.5));
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}
function cvRenderEdges() {
  const svg = $('#cvEdges'); if (!svg) return;
  const w = cvWorld();
  let html = '';
  for (const l of CV.links) {
    const a = w.querySelector(`.cv-node[data-id="${l.from.node}"] .cv-dot[data-dir="out"]`);
    const b = w.querySelector(`.cv-node[data-id="${l.to.node}"] .cv-dot[data-dir="in"]`);
    if (!a || !b) continue;
    const [x1, y1] = cvPortXY(a); const [x2, y2] = cvPortXY(b);
    html += `<path data-lid="${l.id}" d="${cvEdgePath(x1, y1, x2, y2)}" stroke="${CV_COLORS[l.from.kind] || '#8fa'}" stroke-width="2.5" fill="none"/>`;
  }
  svg.innerHTML = html + (svg._tmp || '');
}
function cvAddLink(from, to, silent) {
  if (from.node === to.node) return false;
  CV.links = CV.links.filter(l => !(l.to.node === to.node && l.to.slot === to.slot));
  CV.links.push({ id: 'l' + (CV.seq++), from, to });
  cvSave();
  if (!silent) { cvRenderNodes(); cvRenderDock(); cvSettings(CV.sel ? cvNode(CV.sel) : null); }
  return true;
}
function cvFirstFreeSlot(targetN, type) { return cvSlots(targetN).find(s => s.type === type && !cvLinked(targetN.id, s.slot)); }

/* ---------------- 运行 ---------------- */
async function cvRun(n) {
  const f0 = cvFeat(n.feat);
  if (f0?.kind === 'agent_text') {
    let q = String((n.params.prompt) || '').trim();
    const pl0 = cvLinked(n.id, 'prompt');
    if (pl0) { const t = (cvNode(pl0.from.node)?.out || []).find(r => r.kind === 'text'); if (t?.content) q = `【参考素材】\n${String(t.content).slice(0, 3000)}\n\n【要求】\n${q || '基于参考素材进行创作改写'}`; }
    if (!q) { toast('先在输入框告诉 Agent 要写什么', 'err'); return; }
    n.tok = (n.tok || 0) + 1; n.status = 'run'; n.err = '';
    cvRenderOne(n); cvSave();
    try {
      const r = await api('/api/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: q.slice(0, 4000) }] }) });
      if (!r.ok || !r.text) throw new Error(r.error || '生成失败');
      n.out = [{ kind: 'text', content: String(r.text).replace(/```skill[\s\S]*?```/g, '').trim() || String(r.text) }]; n.status = 'done';
    } catch (e) { n.status = 'err'; n.err = e.message; }
    cvRenderOne(n); cvSave();
    return;
  }
  if (f0?.kind === 'compare') { toast('对比节点不用运行：连入两张图即可', 'ok'); return; }
  const f = f0; if (!f) return;
  if (f.inputs?.mask) { toast('该功能需要蒙版，请用卡片模式', 'err'); return; }
  const p = { ...defaultForm(f), ...n.params };
  const pl = cvLinked(n.id, 'prompt');
  if (pl) {
    const t = (cvNode(pl.from.node)?.out || []).find(r => r.kind === 'text');
    if (!t) { toast('📝 上游文本节点还没有输出，先运行它', 'err'); return; }
    p.prompt = String(t.content || '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```\s*$/g, '').trim();
  }
  const refs = {};
  for (const s of cvSlots(n)) {
    if (s.type === 'text') continue;
    const l = cvLinked(n.id, s.slot);
    if (l) {
      const r = (cvNode(l.from.node)?.out || []).find(x => x.kind === s.type);
      if (r) refs[s.slot] = { name: r.name, subfolder: r.subfolder, type: 'output' };
    } else if (n.uploads[s.slot]?.name) refs[s.slot] = { name: n.uploads[s.slot].name, type: 'input' };
  }
  n.tok = (n.tok || 0) + 1;
  n.status = 'run'; n.err = ''; n.prog = 0;
  cvRenderOne(n); cvSave();
  try {
    await vramForGen();
    const r = await api('/api/generate', { method: 'POST', body: JSON.stringify({ feature: n.feat, params: p, refs, nodeRef: { proj: CV.proj && CV.proj.id || localStorage.getItem('cvProjId') || '', node: n.id, label: n.name || cvFeat(n.feat).title } }) });
    if (!r.id) throw new Error('提交成功但未返回任务 id');
    n.jobId = r.id; cvSave();
    await cvPoll(n);
  } catch (e) { n.status = 'err'; n.err = e.message; }
  cvRenderOne(n); cvSave();
}
function cvLocate(id) {
  const n = cvNode(id); if (!n) return false;
  CV.view.x = window.innerWidth / 2 - (n.x + 160) * CV.view.z; CV.view.y = window.innerHeight / 2 - (n.y + 120) * CV.view.z;
  cvApplyView(); cvSave();
  const el = document.querySelector('.cv-node[data-id="' + id + '"]');
  if (el) { el.classList.add('cv-flash'); setTimeout(() => el.classList.remove('cv-flash'), 1800); }
  return true;
}
window.cvLocate = cvLocate;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && CV.alive) CV.nodes.forEach(n => { if (n.status === 'run' && n.jobId && !CV_POLLING.has(n.id)) cvPoll(n); });
});
const CV_POLLING = new Set();
async function cvPoll(n) {
  const tok = n.tok;
  CV_POLLING.add(n.id);
  let fails = 0;
  while (CV.alive && n.tok === tok && n.jobId) {
    await new Promise(res => setTimeout(res, 1500));
    if (n.tok !== tok || !CV.alive) break;
    try {
      const s = await api('/api/status/' + n.jobId);
      fails = 0;
      if (s.status === 'done') { n.out = s.results || []; n.status = 'done'; n.jobId = null; break; }
      if (s.status === 'error') { n.status = 'err'; n.err = s.error || '执行失败'; n.jobId = null; break; }
      n.prog = s.progress || 0; cvUpdateStatus(n);
    } catch (e) {
      /* 锁屏/切后台/断网是常态：网络抖动不放弃任务（服务器仍在跑），只有服务端明确报错才停 */
      const hard = /HTTP \d{3}/.test(String((e && e.message) || ''));
      if (hard || ++fails >= 12) { n.status = 'idle'; n.jobId = null; break; }
      await new Promise(res => setTimeout(res, 3000));
    }
  }
  CV_POLLING.delete(n.id);
  if (CV.alive) {
    cvRenderOne(n); cvSave();
    CV.nodes.forEach(x => { if (cvFeat(x.feat)?.kind === 'compare' && CV.links.some(l => l.from.node === n.id && l.to.node === x.id)) cvRenderOne(x); });
  }
}
function cvOrder() {
  const deps = new Map(CV.nodes.map(n => [n.id, new Set()]));
  for (const l of CV.links) if (l.from.node !== l.to.node) deps.get(l.to.node)?.add(l.from.node);
  const order = [], seen = new Set(), temp = new Set();
  const visit = (id) => {
    if (seen.has(id)) return true;
    if (temp.has(id)) return false;
    temp.add(id);
    for (const d of deps.get(id) || []) if (!visit(d)) return false;
    temp.delete(id); seen.add(id); order.push(cvNode(id)); return true;
  };
  for (const n of CV.nodes) if (!visit(n.id)) return null;
  return order;
}
async function cvRunAll() {
  const order = cvOrder();
  if (!order) { toast('画布存在循环连线，无法自动排序', 'err'); return; }
  if (!order.length) { toast('画布还没有节点', 'err'); return; }
  for (const n of order) {
    if (!CV.alive) return;
    if (cvFeat(n.feat)?.inputs?.mask) continue;
    await cvRun(n);
    if (n.status === 'err') { toast('「' + cvFeat(n.feat).title + '」失败，流水线已停止', 'err'); return; }
  }
  toast('全部节点执行完毕 🎉', 'ok');
}

/* ---------------- 上传 ---------------- */
async function cvUpload(n, slot, file) {
  const type = cvSlots(n).find(s => s.slot === slot)?.type;
  try {
    let name;
    if (type === 'image') {
      const s = await shrinkToDataUrl(file);
      name = (await api('/api/upload', { method: 'POST', body: JSON.stringify({ name: s.name || 'cv.png', b64: dataUrlB64(s.dataUrl) }) })).name;
    } else {
      if (file.size > 40 * 1024 * 1024) throw new Error('文件超过 40MB');
      const du = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
      const ext = (file.name.match(/\.\w+$/) || [type === 'video' ? '.mp4' : '.mp3'])[0].toLowerCase();
      name = (await api('/api/upload', { method: 'POST', body: JSON.stringify({ name: 'cv' + ext, b64: dataUrlB64(du) }) })).name;
    }
    let iw = 0, ih = 0;
    if (type === 'image') { const dm = await new Promise(res => { const u = URL.createObjectURL(file); const im = new Image(); im.onload = () => { res({ w: im.naturalWidth, h: im.naturalHeight }); URL.revokeObjectURL(u); }; im.onerror = () => { res({ w: 0, h: 0 }); URL.revokeObjectURL(u); }; im.src = u; }); iw = dm.w; ih = dm.h; }
    n.uploads[slot] = iw ? { name, iw, ih } : { name };
    cvSave(); cvRenderOne(n);
  } catch (e) { toast('上传失败：' + e.message, 'err'); }
}
function cvPickFile(accept, cb) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = accept;
  inp.onchange = () => inp.files[0] && cb(inp.files[0]);
  inp.click();
}

/* ---------------- 节点事件 ---------------- */
function cvBindNode(el, n) {
  const card = el.querySelector('.cv-card');
  const tn = el.querySelector('.cv-tname');
  if (tn) tn.addEventListener('dblclick', (e) => {
    e.stopPropagation(); e.preventDefault();
    const v = prompt('重命名节点（留空恢复默认名称）', n.name || '');
    if (v === null) return;
    n.name = String(v).trim().slice(0, 24);
    cvSave(); cvRenderNodes();
  });
  card.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.cv-dot, .cv-zoom, audio')) return;
    if (e.button !== 0) return; /* 中键=平移（冒泡到 viewport 处理），右键=菜单 */
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = n.x, oy = n.y;
    let moved = false;
    /* 若本节点在多选中 → 整组联动拖动 */
    const group = cvIsSel(n.id) && cvSelIds().length > 1
      ? cvSelIds().filter(i => i !== n.id).map(i => cvNode(i)).filter(Boolean).map(nn => ({ n: nn, x: nn.x, y: nn.y })) : [];
    card.setPointerCapture(e.pointerId);
    const mv = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      if (!moved && !cvIsSel(n.id)) { CV.sel = n.id; CV.sels = []; }
      moved = true;
      n.x = ox + dx / CV.view.z; n.y = oy + dy / CV.view.z;
      el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
      group.forEach(g => {
        g.n.x = g.x + dx / CV.view.z; g.n.y = g.y + dy / CV.view.z;
        const ge = cvWorld().querySelector(`.cv-node[data-id="${g.n.id}"]`);
        if (ge) { ge.style.left = g.n.x + 'px'; ge.style.top = g.n.y + 'px'; }
      });
      cvRenderEdges();
      cvRenderGroups();
    };
    card.addEventListener('pointermove', mv);
    card.addEventListener('pointerup', (ev) => {
      card.removeEventListener('pointermove', mv);
      if (moved) {
        try { cvGroupAutoJoin(n, el); group.forEach(g => cvGroupAutoJoin(g.n, cvWorld().querySelector(`.cv-node[data-id="${g.n.id}"]`))); } catch { }
        cvSave(); return;
      }
      if (ev.ctrlKey || ev.metaKey) cvToggleSel(n.id); else cvSelect(n.id);
    }, { once: true });
  });
  /* 脱离分组按钮 */
  el.querySelector('.cv-ungroup')?.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.querySelector('.cv-ungroup')?.addEventListener('click', (e) => {
    e.stopPropagation();
    CV.groups = (CV.groups || []).map(g => ({ ...g, members: (g.members || []).filter(m => m !== n.id) })).filter(g => (g.members || []).length || g.x !== undefined);
    cvSave(); cvRenderNodes();
  });
  /* 图片右上角放大按钮 */
  el.querySelector('.cv-zoom')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (cvFeat(n.feat)?.kind === 'compare') { const [a, b] = cvCmpUrls(n); if (a && b) openZoomer({ srcs: [a, b], labels: ['A', 'B'] }); return; }
    if (n.out?.length) openLightbox({ results: n.out, idx: 0, feature: cvFeat(n.feat), params: null, entry: null });
  });
  /* 对比节点：卡片静态并排，点击只在详情（zoomer）里做滑块对比 */
  el.querySelector('.cv-cmp2')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const [a, b] = cvCmpUrls(n); if (a && b) openZoomer({ srcs: [a, b], labels: ['A', 'B'] });
  });
  /* 对比节点：小分割线拖动 */
  const cw = el.querySelector('.cv-cmpw');
  if (cw) {
    const top = cw.querySelector('.t'); const ln = cw.querySelector('.ln');
    const setp = (ev) => { const rc = cw.getBoundingClientRect(); const p = Math.max(0, Math.min(100, (ev.clientX - rc.left) / rc.width * 100)); top.style.clipPath = `inset(0 ${100 - p}% 0 0)`; ln.style.left = p + '%'; };
    cw.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      setp(ev);
      const mv = (e2) => setp(e2);
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
  }
  /* 输出点拖出 → 拖到目标/引用菜单 */
  el.querySelector('.cv-dot[data-dir="out"]')?.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const dot = e.target;
    const kind = dot.dataset.kind;
    const vp = $('#cvViewport'); vp.classList.add('linking');
    const svg = $('#cvEdges');
    const upd = (ev) => {
      const [x1, y1] = cvPortXY(dot);
      const wr = cvWorld().getBoundingClientRect();
      svg._tmp = `<path d="${cvEdgePath(x1, y1, (ev.clientX - wr.left) / CV.view.z, (ev.clientY - wr.top) / CV.view.z)}" stroke="${CV_COLORS[kind]}" stroke-width="2" stroke-dasharray="6 4" fill="none" opacity=".85"/>`;
      cvRenderEdges();
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', upd); window.removeEventListener('pointerup', up);
      vp.classList.remove('linking'); svg._tmp = ''; cvRenderEdges();
      const t = document.elementFromPoint(ev.clientX, ev.clientY);
      const slotEl = t?.closest?.('.cv-slot[data-type]');
      const nodeEl = t?.closest?.('.cv-node');
      if (slotEl && slotEl.dataset.type === kind && nodeEl && nodeEl.dataset.id !== n.id) {
        cvAddLink({ node: n.id, kind }, { node: nodeEl.dataset.id, slot: slotEl.dataset.slot });
        return;
      }
      if (nodeEl && nodeEl.dataset.id !== n.id) {
        const target = cvNode(nodeEl.dataset.id);
        const s = cvFirstFreeSlot(target, kind);
        if (s) { cvAddLink({ node: n.id, kind }, { node: target.id, slot: s.slot }); return; }
      }
      const wr = cvWorld().getBoundingClientRect();
      cvRefMenu(kind, n.id, (ev.clientX - wr.left) / CV.view.z + 30, (ev.clientY - wr.top) / CV.view.z - 20, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', upd); window.addEventListener('pointerup', up);
  });
  /* 输入点点击 = 上传到第一个空图槽 */
  el.querySelector('.cv-dot[data-dir="in"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const s = cvSlots(n).find(x => x.type === 'image' && !cvLinked(n.id, x.slot) && !n.uploads[x.slot]?.name);
    if (!s) { cvSelect(n.id); return; }
    cvPickFile('image/*', (f) => cvUpload(n, s.slot, f));
  });
  /* 顶部工具条 */
  $$('.cv-tools button', el).forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (b.dataset.t === 'del') cvDeleteNode(n);
    if (b.dataset.t === 'copy') { CV.sel = n.id; CV.sels = []; cvCopyNode(); }
    if (b.dataset.t === 'dl') { const prim = cvPrimary(n); const r = prim && n.out.find(x => x.kind === prim); if (r) dlResult(r); }
  }));
}
function cvPresetMenu(btn, n) {
  document.querySelector('.cv-prmenu')?.remove();
  api('/api/presets').then((r) => {
    const list = r.presets || [];
    const m = document.createElement('div');
    m.className = 'cv-prmenu';
    m.innerHTML = (list.length ? list.map(x => `<div class="cv-pri" data-id="${x.id}" title="${esc(x.prompt)}&#10;${x.negative ? '负面：' + esc(x.negative) : ''}"><b>${esc(x.name)}</b><small>${esc(x.prompt.slice(0, 42))}${x.negative ? ' <em>+负面</em>' : ''}</small><i class="cv-prix" data-del="${x.id}" title="删除预设">✕</i></div>`).join('') : '<div class="cv-pk-empty">还没有预设：在作品详情的提示词旁点「📌 预设」即可保存</div>');
    document.body.appendChild(m);
    const br = btn.getBoundingClientRect();
    const mw = 300, mh = Math.min(320, m.scrollHeight + 8);
    m.style.left = Math.max(8, Math.min(br.right - mw, innerWidth - mw - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(br.top - 6 - 0, innerHeight - mh - 8)) + 'px';
    m.style.transform = 'translateY(-100%)';
    m.addEventListener('click', (e) => {
      const del = e.target.closest('.cv-prix');
      if (del) {
        e.stopPropagation();
        api('/api/presets?id=' + encodeURIComponent(del.dataset.del), { method: 'DELETE' }).then(() => { const it = del.closest('.cv-pri'); if (it) it.remove(); });
        return;
      }
      const it = e.target.closest('.cv-pri'); if (!it) return;
      const x = list.find(y => y.id === it.dataset.id); if (!x) return;
      const ta = (btn.closest('.cv-composer') || document).querySelector('textarea[data-k="prompt"]');
      const live = ta ? ta.value : String(cvParam(n, 'prompt') || '');
      n.params.prompt = live.trim() ? live.replace(/\s+$/, '') + '，' + x.prompt : x.prompt;
      if (x.negative) { const cn = String(n.params.negative || '').trim(); n.params.negative = cn ? cn + '，' + x.negative : x.negative; }
      cvSave(); cvRenderDock(); m.remove();
      toast('已插入预设' + (x.negative ? '（含负面提示词）' : ''), 'ok');
    });
    const off = (e2) => { if (!e2.target.closest('.cv-prmenu') && e2.target !== btn) { m.remove(); document.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  }).catch(() => toast('预设加载失败', 'err'));
}
function cvCopyNode() {
  const n = cvNode(CV.sel); if (!n) return;
  CV.clip = { feat: n.feat, name: n.name || '', params: JSON.parse(JSON.stringify(n.params || {})), uploads: JSON.parse(JSON.stringify(n.uploads || {})) };
  CV.clipOff = 0;
  toast('节点已复制，Ctrl+V 粘贴', 'ok');
}
function cvPasteNode() {
  const c = CV.clip; if (!c || !cvFeat(c.feat)) { toast('剪贴板为空', 'err'); return; }
  const r = $('#cvViewport').getBoundingClientRect();
  CV.clipOff = (CV.clipOff || 0) + 42;
  const id = 'n' + (CV.seq++);
  CV.nodes.push({ id, feat: c.feat, name: c.name, x: Math.round((r.width / 2 - CV.view.x) / CV.view.z) + CV.clipOff - 130, y: Math.round((r.height / 2 - CV.view.y) / CV.view.z) + CV.clipOff - 90, params: JSON.parse(JSON.stringify(c.params)), uploads: JSON.parse(JSON.stringify(c.uploads)), out: [], status: 'idle' });
  CV.sel = id; CV.sels = [];
  cvSave(); cvRenderNodes(); cvRenderDock();
  toast('已粘贴节点', 'ok');
}
const cvNodeLocked = (id) => (CV.groups || []).find(g => g.locked && (g.members || []).includes(id));
function cvDeleteNode(n) {
  { const lg = n && cvNodeLocked(n.id); if (lg) { toast(`该节点在已锁定的分组「${lg.label || '分组'}」内，解锁后才能删除`, 'err'); return; } }
  CV.nodes = CV.nodes.filter(x => x.id !== n.id);
  CV.links = CV.links.filter(l => l.from.node !== n.id && l.to.node !== n.id);
  CV.groups = (CV.groups || []).map(g => ({ ...g, members: (g.members || []).filter(m => m !== n.id) })).filter(g => g.members.length);
  if (CV.sel === n.id) CV.sel = null;
  CV.sels = (CV.sels || []).filter(i => i !== n.id);
  cvSave(); cvRenderNodes(); cvRenderDock(); cvSettings(null);
}

/* ---------------- 底部生成停靠栏 ---------------- */
function cvRenderDock() {
  const el = $('#cvDock'); if (!el) return;
  const n = CV.sel ? cvNode(CV.sel) : null;
  if (!n) { el.hidden = true; el.innerHTML = ''; return; }
  const f = cvFeat(n.feat);
  el.hidden = false;
  el.innerHTML = `<div class="cv-dock-head"><b>${f.icon || '🧩'} ${esc(f.title)}</b><button id="cvDockX" title="收起">✕</button></div>${cvComposerHtml(n)}`;
  $('#cvDockX').onclick = () => cvSelect(null);
  el.querySelector('.cv-cp-run')?.addEventListener('click', () => cvRun(n));
  el.querySelector('.cv-cp-opt')?.addEventListener('click', () => openPromptOptimize(() => cvParam(n, 'prompt') || '', (t) => { n.params.prompt = t; cvSave(); cvRenderDock(); }));
  el.querySelector('.cv-cp-stop')?.addEventListener('click', () => cvStop(n));
  el.querySelector('.cv-cp-cfg')?.addEventListener('click', () => cvSettings(cvSettingsToggle(n)));
  el.querySelector('.cv-cp-ta')?.addEventListener('change', (e) => { n.params.prompt = e.target.value; cvSave(); });
  el.querySelector('.cv-cp-preset')?.addEventListener('click', (e) => { e.stopPropagation(); cvPresetMenu(e.currentTarget, n); });
  el.querySelector('select[data-k="model"]')?.addEventListener('change', (e) => { n.params.model = e.target.value; cvSave(); cvRenderOne(n); });
  $$('.cv-slot.add', el).forEach(sl => sl.addEventListener('click', () => {
    const type = sl.dataset.type;
    cvPickFile(type === 'video' ? 'video/*' : type === 'audio' ? 'audio/*,video/*' : 'image/*', (f2) => cvUpload(n, sl.dataset.slot, f2));
  }));
  $$('.cv-slot-x', el).forEach(x => x.addEventListener('click', (e) => {
    e.stopPropagation();
    delete n.uploads[x.dataset.xslot];
    cvSave(); cvRenderOne(n);
  }));
  $$('.cv-slot.link', el).forEach(sl => sl.addEventListener('click', () => {
    CV.links = CV.links.filter(l => !(l.to.node === n.id && l.to.slot === sl.dataset.slot));
    cvSave(); cvRenderNodes(); cvRenderDock();
  }));
}
async function cvStop(n) {
  if (!n.jobId) return;
  try { const r = await api('/api/cancel/' + n.jobId, { method: 'POST' }); toast(r.alreadyDone ? '任务其实已完成，正在收取结果' : '已发送停止指令', 'ok'); }
  catch (e) { toast('停止失败：' + e.message, 'err'); }
}

/* ---------------- 右侧参数面板 ---------------- */
let cvSettingsFor = null;
function cvSettingsToggle(n) { const open = cvSettingsFor === n?.id; cvSettingsFor = null; return open ? null : n; }
function cvSettings(n) {
  const el = $('#cvSettings'); if (!el) return;
  cvSettingsFor = n && !cvFeat(n.feat)?.inputs?.mask ? n.id : null;
  if (!n || cvFeat(n.feat)?.inputs?.mask) { el.hidden = true; el.innerHTML = ''; return; }
  const f = cvFeat(n.feat);
  const sizeGroup = f.ratios ? `<div class="cv-fg"><label>分辨率 <small style="color:var(--tx3);font-weight:400">8 的倍数，256–4096</small></label><div style="display:flex;gap:8px"><input type="number" class="cv-fi" data-k="w" min="256" max="4096" step="8" value="${cvParam(n, 'w') || ''}" placeholder="宽"><input type="number" class="cv-fi" data-k="h" min="256" max="4096" step="8" value="${cvParam(n, 'h') || ''}" placeholder="高"></div><label style="margin-top:10px">快捷分辨率 <small style="color:var(--tx3);font-weight:400">按当前比例缩放到长边</small></label><div style="display:flex;gap:6px;flex-wrap:wrap">${[1, 2, 3, 4].map(k => `<button class="cv-chip" data-k="__long" data-v="${k * 1024}">${k}k</button>`).join('')}</div><label style="margin-top:10px">尺寸滑杆（等比缩放） <span style="color:var(--acc)" id="cvSizeVal">100%</span></label><input type="range" id="cvSizeScale" min="50" max="200" step="5" value="100" style="width:100%"></div>` : '';
  const groups = cvFields(f).map(fd => {
    const v = cvParam(n, fd.k);
    if (fd.t === 'sel') {
      const on = (o) => {
        if (fd.k === '__ratio') { const [ow, oh] = o[0].split('x').map(Number); const pw = cvParam(n, 'w'), ph = cvParam(n, 'h'); if (!ow || !oh) return !pw && !ph; return pw > 0 && ph > 0 && Math.abs(pw * oh - ph * ow) < Math.max(1, ph * ow) * 0.03; }
        return String(o[0]) === String(v);
      };
      return `<div class="cv-fg"><label>${esc(CV_LAB[fd.k] || fd.k)}</label><div class="cv-chips">${fd.opts.map(o => `<button class="cv-chip ${on(o) ? 'on' : ''}" data-k="${fd.k}" data-v="${esc(String(o[0]))}">${esc(o[1])}</button>`).join('')}</div></div>` + (fd.k === '__ratio' ? sizeGroup : '');
    }
    if (fd.t === 'num') return `<div class="cv-fg"><label>${esc(CV_LAB[fd.k] || fd.k)}</label><input type="number" class="cv-fi" data-k="${fd.k}" value="${esc(String(v ?? ''))}" ${fd.k === 'threshold' ? 'step="0.05"' : ''}></div>`;
    if (fd.t === 'opt') return `<div class="cv-fg"><label>${esc(CV_LAB[fd.k] || fd.k)}</label><select class="cv-fi" data-k="${fd.k}">${fd.opts.map(o => `<option value="${esc(String(o[0]))}" ${String(o[0]) === String(v ?? '') ? 'selected' : ''}>${esc(String(o[1] ?? o[0]))}</option>`).join('')}</select></div>`;
    if (fd.t === 'chk') return `<div class="cv-fg row"><label>${esc(fd.lab || CV_LAB[fd.k] || fd.k)}</label><button class="cv-switch ${v ? 'on' : ''}" data-k="${fd.k}"><i></i></button></div>`;
    if (fd.t === 'ta') return `<div class="cv-fg"><label>${esc(CV_LAB[fd.k] || fd.k)}</label><textarea class="cv-fi" rows="4" data-k="${fd.k}" placeholder="${esc(fd.ph || '')}">${esc(v || '')}</textarea></div>`;
    return '';
  }).join('');
  el.innerHTML = `<div class="cv-set-head"><b>${esc(f.title)}</b><button id="cvSetX">✕</button></div><div class="cv-set-body">${groups || '<div class="cv-pk-empty">该节点没有可调参数</div>'}</div>`;
  el.hidden = false;
  $('#cvSetX').onclick = () => { cvSettingsFor = null; el.hidden = true; };
  $$('.cv-chip', el).forEach(c => c.onclick = () => {
    if (c.dataset.k === '__ratio') {
      const [rw, rh] = c.dataset.v.split('x').map(Number);
      if (f.mp) n.params.ar = c.dataset.v;
      {
        /* 切换比例时保留当前分辨率级别：按新比例等比缩放长边（含 mp 档位节点），而不是回到默认值 */
        let dw = rw, dh = rh;
        if (f.mp) { const d = cvMpWH(rw, rh, cvParam(n, 'mp') || 0.98); dw = d[0]; dh = d[1]; }
        const cur = Math.max(cvParam(n, 'w') || 0, cvParam(n, 'h') || 0), defLong = Math.max(dw, dh);
        if (cur > 0 && defLong > 0 && Math.abs(cur - defLong) > 32) { const s = cur / defLong, r8 = v => Math.max(256, Math.min(4096, Math.round(v / 8) * 8)); n.params.w = r8(dw * s); n.params.h = r8(dh * s); }
        else { n.params.w = dw; n.params.h = dh; }
      }
    }
    else if (c.dataset.k === 'mp') {
      n.params.mp = +c.dataset.v;
      const [rw, rh] = String(n.params.ar || (f.ratios[0][1] + 'x' + f.ratios[0][2])).split('x').map(Number);
      const [w, h] = cvMpWH(rw, rh, n.params.mp);
      n.params.w = w; n.params.h = h;
    }
    else if (['scale', 'seconds', 'frames', 'duration'].includes(c.dataset.k)) n.params[c.dataset.k] = +c.dataset.v;
    else n.params[c.dataset.k] = c.dataset.v;
    syncSizeInputs();
    cvSave(); cvRenderOne(n);
  });
  (() => {
    const vs = el.querySelector('select[data-k="voice"]');
    if (vs && !vs.dataset.loaded) {
      vs.dataset.loaded = '1';
      fetch('/api/voices').then(r => r.json()).then(d => {
        const list = Array.isArray(d) ? d : (d.voices || []);
        const cur = String(cvParam(n, 'voice') || '');
        vs.innerHTML = list.map(v => `<option ${String(v) === cur ? 'selected' : ''}>${esc(String(v))}</option>`).join('');
      }).catch(() => { });
    }
  })();
  const sl = $('#cvSizeScale', el);
  const syncSizeInputs = () => {
    const wi = el.querySelector('input[data-k="w"]'), hi = el.querySelector('input[data-k="h"]');
    if (wi) wi.value = cvParam(n, 'w'); if (hi) hi.value = cvParam(n, 'h');
  };
  if (sl) {
    let bw = 0, bh = 0;
    const base = async () => {
      let w = cvParam(n, 'w'), h = cvParam(n, 'h');
      bw = 0;
      if (!(w > 0 && h > 0)) { const d = await cvInputDims(n); if (d) { w = d.w; h = d.h; } else { w = 1024; h = 1024; } }
      bw = w; bh = h;
    };
    sl.addEventListener('pointerdown', base);
    sl.addEventListener('keydown', base);
    sl.addEventListener('input', () => {
      if (!bw) { bw = 1024; bh = 1024; }
      const pct = +sl.value, r8 = v => Math.max(256, Math.min(4096, Math.round(v * pct / 100 / 8) * 8));
      n.params.w = r8(bw); n.params.h = r8(bh);
      syncSizeInputs();
      const lv = $('#cvSizeVal', el); if (lv) lv.textContent = pct + '%';
      cvRenderOne(n);
    });
    sl.addEventListener('change', () => { bw = 0; cvSave(); });
  }
  $$('button[data-k="__long"]', el).forEach(b => b.addEventListener('pointerdown', (e) => e.stopPropagation()));
  $$('button[data-k="__long"]', el).forEach(b => b.onclick = async (e) => {
    e.stopPropagation();
    const long = +b.dataset.v;
    let w0 = cvParam(n, 'w'), h0 = cvParam(n, 'h');
    if (!(w0 > 0 && h0 > 0)) { const d = await cvInputDims(n); if (d) { w0 = d.w; h0 = d.h; } }
    w0 = w0 > 0 ? w0 : 1024; h0 = h0 > 0 ? h0 : 1024;
    const r8 = v => Math.max(256, Math.min(4096, Math.round(v / 8) * 8));
    const s = long / Math.max(w0, h0);
    let nw = r8(w0 * s), nh = r8(h0 * s);
    if (nw >= nh) nw = r8(long); else nh = r8(long);
    n.params.w = nw; n.params.h = nh;
    if (sl) { sl.value = 100; const lv = $('#cvSizeVal', el); if (lv) lv.textContent = '100%'; }
    cvSave(); cvRenderOne(n);
  });
  $$('.cv-fi[data-k]', el).forEach(inp => inp.onchange = () => {
    if (inp.type === 'number' && inp.value === '') delete n.params[inp.dataset.k];
    else n.params[inp.dataset.k] = inp.type === 'number' ? +inp.value : inp.value;
    cvSave(); cvRenderOne(n);
  });
  $$('.cv-switch', el).forEach(sw => sw.onclick = () => { n.params[sw.dataset.k] = !cvParam(n, sw.dataset.k); cvSave(); cvRenderOne(n); });
}

/* ---------------- 引用菜单（拖出输出） ---------------- */
let cvMenuEl = null;
function cvCloseMenu() { if (cvMenuEl) { cvMenuEl.remove(); cvMenuEl = null; document.removeEventListener('pointerdown', cvMenuOutside, true); } }
function cvMenuOutside(e) { if (cvMenuEl && !cvMenuEl.contains(e.target)) cvCloseMenu(); }
function cvRefMenu(kind, fromNode, wx, wy, cx, cy) {
  cvCloseMenu(); cvClosePicker();
  const accept = state.features.filter(f => {
    if (!featOk(f)) return false;
    if (f.inputs?.mask) return false;
    if (kind === 'text') return !NO_PROMPT.includes(f.kind);
    const pseudo = { id: 'x', feat: f.id };
    return cvSlots(pseudo).some(s => s.type === kind);
  });
  cvMenuEl = document.createElement('div');
  cvMenuEl.className = 'cv-refmenu';
  cvMenuEl.style.left = Math.max(10, Math.min(cx, window.innerWidth - 260)) + 'px';
  cvMenuEl.style.top = Math.max(10, Math.min(cy, window.innerHeight - 400)) + 'px';
  const byCat = {};
  accept.forEach(f => (byCat[f.cat] = byCat[f.cat] || []).push(f));
  cvMenuEl.innerHTML = `<div class="cv-rm-title">引用该节点生成</div><div class="cv-rm-list">${Object.entries(byCat).map(([c, arr]) =>
    `<div class="cv-pk-cat">${esc(state.cats.find(x => x.id === c)?.name || (c === 'util' ? '工具' : c))}</div>` +
    arr.map(f => `<div class="cv-pk-item" data-f="${f.id}"><span class="cv-pk-ic">${f.icon || '🧩'}</span> ${esc(f.title)}</div>`).join('')).join('') || '<div class="cv-pk-empty">没有能使用该输出的功能</div>'}</div>`;
  document.body.appendChild(cvMenuEl);
  $$('.cv-pk-item', cvMenuEl).forEach(it => it.onclick = () => {
    const id = 'n' + (CV.seq++);
    CV.nodes.push({ id, feat: it.dataset.f, x: wx, y: wy, params: {}, uploads: {}, out: [], status: 'idle' });
    const target = cvNode(id);
    const s = kind === 'text' ? { slot: 'prompt' } : cvFirstFreeSlot(target, kind);
    if (s) CV.links.push({ id: 'l' + (CV.seq++), from: { node: fromNode, kind }, to: { node: id, slot: s.slot } });
    cvCloseMenu();
    CV.sel = id; CV.sels = [];
    cvSave(); cvRenderNodes(); cvRenderDock(); cvSettings(target);
  });
  setTimeout(() => document.addEventListener('pointerdown', cvMenuOutside, true), 0);
}

/* ---------------- 节点选择器（双击/添加） ---------------- */
let cvPickEl = null;
function cvClosePicker() { if (cvPickEl) { cvPickEl.remove(); cvPickEl = null; document.removeEventListener('pointerdown', cvPickOutside, true); } }
function cvPickOutside(e) { if (cvPickEl && !cvPickEl.contains(e.target)) cvClosePicker(); }
function cvPicker(wx, wy) {
  cvClosePicker(); cvCloseMenu();
  cvPickEl = document.createElement('div');
  cvPickEl.className = 'cv-pickmodal';
  let cat = null, qy = '';
  const catName = (c) => c === 'group' ? '🗂 分组' : esc(state.cats.find(x => x.id === c)?.name || (c === 'util' ? '工具' : c === 'text' ? '文本' : c));
  const allFeats = () => [...(state.features || []).filter(featOk), AGENT_FEAT];
  const list = () => {
    if (cat === 'group') {
      cvPickEl.querySelector('.cv-pk-list').innerHTML = '<div class="cv-pk-item" data-grp="1"><span class="cv-pk-ic">🗂</span><div><b>分组框</b><small>圈住一组节点，可命名、整组移动</small></div></div>';
      const it = cvPickEl.querySelector('[data-grp]');
      if (it) it.onclick = () => { cvCreateGroup(wx, wy); cvClosePicker(); };
      return;
    }
    const fs = allFeats().filter(f => f.cat === cat && (!qy || (f.title + ' ' + (f.desc || '') + ' ' + f.id).toLowerCase().includes(qy.toLowerCase())));
    cvPickEl.querySelector('.cv-pk-list').innerHTML = fs.map(f => `<div class="cv-pk-item" data-f="${f.id}"><span class="cv-pk-ic">${f.icon || '🧩'}</span><div><b>${esc(f.title)}</b><small>${esc((f.desc || '').slice(0, 30))}</small></div>${f.inputs?.mask ? '<i class="cv-pk-mask">蒙版</i>' : ''}</div>`).join('') || '<div class="cv-pk-empty">没有匹配的功能</div>';
    $$('.cv-pk-item', cvPickEl).forEach(it => it.onclick = () => {
      CV.nodes.push({ id: 'n' + (CV.seq++), feat: it.dataset.f, x: wx, y: wy, params: {}, uploads: {}, out: [], status: 'idle' });
      CV.sel = 'n' + (CV.seq - 1); CV.sels = [];
      cvSave(); cvClosePicker(); cvRenderNodes(); cvRenderDock(); cvSettings(cvNode(CV.sel));
    });
  };
  const tabs = () => {
    const cats = [];
    allFeats().forEach(f => { if (!cats.includes(f.cat)) cats.push(f.cat); });
    const rank = (c) => c === 'util' ? 2 : c === 'text' ? 1 : 0;
    cats.sort((a, b) => rank(a) - rank(b));
    cats.push('group');
    if (!cat || !cats.includes(cat)) cat = cats[0];
    cvPickEl.querySelector('.cv-pk-tabs').innerHTML = cats.map(c => `<button class="cv-pk-tab${cat === c ? ' on' : ''}" data-c="${esc(c)}">${catName(c)}</button>`).join('');
    $$('.cv-pk-tab', cvPickEl).forEach(b => b.onclick = () => { cat = b.dataset.c; tabs(); list(); });
  };
  cvPickEl.innerHTML = `<div class="cv-pk-head"><b>选择节点</b><button id="cvPkX">✕</button></div>
    <input class="cv-pk-search" placeholder="搜索功能…（回车创建第一个）">
    <div class="cv-pk-tabs"></div>
    <div class="cv-pk-list"></div>`;
  document.body.appendChild(cvPickEl);
  tabs(); list();
  $('#cvPkX').onclick = cvClosePicker;
  const inp = cvPickEl.querySelector('.cv-pk-search');
  inp.oninput = () => { qy = inp.value.trim(); list(); };
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') { const first = cvPickEl.querySelector('.cv-pk-item'); if (first) first.click(); }
    if (e.key === 'Escape') cvClosePicker();
  };
  setTimeout(() => inp.focus(), 30);
  setTimeout(() => document.addEventListener('pointerdown', cvPickOutside, true), 0);
}

/* ---------------- 画布项目 ---------------- */
let cvProjEl = null;
function cvCloseProjMenu() { if (cvProjEl) { cvProjEl.remove(); cvProjEl = null; document.removeEventListener('pointerdown', cvProjOut, true); } }
function cvProjOut(e) { if (cvProjEl && !e.target.closest('.cv-projmenu') && !e.target.closest('#cvProj')) cvCloseProjMenu(); }
async function cvProjFlush() { clearTimeout(CV.saveTimer); try { const q = CV.proj && CV.proj.id ? '?id=' + encodeURIComponent(CV.proj.id) : cvProjQ(); await api('/api/canvas' + q, { method: 'POST', body: JSON.stringify({ nodes: CV.nodes, links: CV.links, groups: CV.groups || [], view: CV.view, seq: CV.seq }) }); } catch { } }
async function cvProjLoad() {
  localStorage.removeItem('cvProjId');
  CV.nodes = []; CV.links = []; CV.groups = []; CV.sel = null; CV.sels = []; CV.seq = 1;
  await cvFetch();
  cvRenderDock(); cvSettings(null);
}
function cvProjMenu() {
  if (cvProjEl) { cvCloseProjMenu(); return; }
  cvProjEl = document.createElement('div');
  cvProjEl.className = 'cv-projmenu';
  cvProjEl.innerHTML = '<div class="cv-pk-empty">加载中…</div>';
  document.querySelector('.cv-toolbar').appendChild(cvProjEl);
  api('/api/projects').then(r => {
    if (!cvProjEl) return;
    const ps = r.projects || [];
    cvProjEl.innerHTML = ps.map(x => `<div class="cv-pmi ${x.id === r.current ? 'on' : ''}" data-id="${esc(x.id)}" data-name="${esc(x.name)}">${x.id === r.current ? '✓ ' : '📁 '}${esc(x.name)}</div>`).join('')
      + '<div class="cv-pmi sep"></div><div class="cv-pmi act" data-a="new">＋ 新建项目</div>'
      + '<div class="cv-pmi act" data-a="rename">✏️ 重命名当前项目</div>'
      + (ps.length > 1 ? '<div class="cv-pmi act danger" data-a="del">🗑 删除当前项目</div>' : '');
    $$('.cv-pmi', cvProjEl).forEach(el => el.onclick = async () => {
      const a = el.dataset.a;
      try {
        if (el.dataset.id && el.dataset.id !== r.current) {
          await cvProjFlush();
          await api('/api/projects', { method: 'POST', body: JSON.stringify({ action: 'open', id: el.dataset.id }) });
          await cvProjLoad(); toast(`已切换到「${el.dataset.name}」`, 'ok');
        } else if (a === 'new') {
          const name = window.prompt('新项目命名：', '未命名项目'); if (name === null) return;
          await cvProjFlush();
          const rr = await api('/api/projects', { method: 'POST', body: JSON.stringify({ action: 'create', name }) });
          if (!rr.ok) return toast(rr.error || '创建失败', 'err');
          await cvProjLoad(); toast('已新建并切换 ✓', 'ok');
        } else if (a === 'rename') {
          const name = window.prompt('重命名项目：', CV.proj?.name || ''); if (name === null) return;
          const rr = await api('/api/projects', { method: 'POST', body: JSON.stringify({ action: 'rename', id: r.current, name }) });
          if (rr.ok) { const nm = $('#cvProjName'); if (nm) nm.textContent = String(name).trim().slice(0, 30) || nm.textContent; toast('已重命名 ✓', 'ok'); }
        } else if (a === 'del') {
          if (!confirm(`删除项目「${CV.proj?.name || ''}」？其画布内容将一并删除`)) return;
          const rr = await api('/api/projects', { method: 'POST', body: JSON.stringify({ action: 'delete', id: r.current }) });
          if (!rr.ok) return toast(rr.error || '删除失败', 'err');
          await cvProjLoad(); toast('项目已删除', 'ok');
        }
      } catch { toast('操作失败', 'err'); }
      cvCloseProjMenu();
    });
  }).catch(() => { if (cvProjEl) cvProjEl.innerHTML = '<div class="cv-pk-empty">加载失败</div>'; });
  setTimeout(() => document.addEventListener('pointerdown', cvProjOut, true), 0);
}

/* ---------------- 全局事件 ---------------- */
function cvBind() {
  const vp = $('#cvViewport'); if (!vp) return;
  /* 中键按住 = 平移画布（从节点上按住中键也可以）；触屏单指拖动保持平移 */
  const panBy = (e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = CV.view.x, oy = CV.view.y;
    vp.setPointerCapture(e.pointerId);
    const mv = (ev) => { CV.view.x = ox + ev.clientX - sx; CV.view.y = oy + ev.clientY - sy; cvApplyView(); };
    const up = () => { vp.removeEventListener('pointermove', mv); cvSave(); };
    vp.addEventListener('pointermove', mv);
    vp.addEventListener('pointerup', up, { once: true });
  };
  vp.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.cv-toolbar')) return;
    if (e.button === 1 || (e.pointerType === 'touch' && !e.target.closest('.cv-node'))) return panBy(e);
    if (e.button !== 0) return;               /* 右键交给 contextmenu */
    if (e.target.closest('.cv-node')) return; /* 节点由 card 处理 */
    /* 左键在空白处：拖动=框选多节点；单击=取消选中（Ctrl+单击空白=清空选择） */
    const sx = e.clientX, sy = e.clientY, vr = vp.getBoundingClientRect();
    const base = (e.ctrlKey || e.metaKey) ? cvSelIds() : [];
    let mq = null;
    const hit = (ev) => {
      const wr = cvWorld().getBoundingClientRect();
      const x1 = Math.min(sx, ev.clientX), x2 = Math.max(sx, ev.clientX), y1 = Math.min(sy, ev.clientY), y2 = Math.max(sy, ev.clientY);
      const ids = [];
      $$('.cv-node', cvWorld()).forEach(el => {
        const n = cvNode(el.dataset.id); if (!n) return;
        const nx1 = wr.left + n.x * CV.view.z, ny1 = wr.top + n.y * CV.view.z;
        const nx2 = nx1 + el.offsetWidth * CV.view.z, ny2 = ny1 + el.offsetHeight * CV.view.z;
        if (nx1 < x2 && nx2 > x1 && ny1 < y2 && ny2 > y1) ids.push(el.dataset.id);
      });
      return ids;
    };
    vp.setPointerCapture(e.pointerId);
    const mv = (ev) => {
      if (!mq) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
        mq = document.createElement('div'); mq.className = 'cv-marquee'; vp.appendChild(mq);
      }
      mq.style.left = (Math.min(sx, ev.clientX) - vr.left) + 'px'; mq.style.top = (Math.min(sy, ev.clientY) - vr.top) + 'px';
      mq.style.width = Math.abs(ev.clientX - sx) + 'px'; mq.style.height = Math.abs(ev.clientY - sy) + 'px';
      const ids = [...new Set(base.concat(hit(ev)))];
      $$('.cv-node', cvWorld()).forEach(el => el.querySelector('.cv-card')?.classList.toggle('sel', ids.includes(el.dataset.id)));
    };
    const up = (ev) => {
      vp.removeEventListener('pointermove', mv);
      if (mq) { mq.remove(); cvSelectMulti([...new Set(base.concat(hit(ev)))]); }
      else if (base.length) cvSelectMulti([]);
      else if (CV.sel || (CV.sels || []).length) cvSelect(null);
    };
    vp.addEventListener('pointermove', mv);
    vp.addEventListener('pointerup', up, { once: true });
  });
  vp.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  vp.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); /* 抑制中键自动滚动 */
  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const z0 = CV.view.z;
    const z = Math.min(2.5, Math.max(0.2, z0 * (e.deltaY < 0 ? 1.12 : 0.89)));
    const r = vp.getBoundingClientRect();
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    CV.view.x = cx - (cx - CV.view.x) * z / z0; CV.view.y = cy - (cy - CV.view.y) * z / z0;
    CV.view.z = z; cvApplyView(); cvSave();
  }, { passive: false });
  /* 右键空白 = 新建节点（替代原双击）；右键节点 = 仅屏蔽系统菜单 */
  vp.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.cv-toolbar')) return;
    e.preventDefault();
    if (e.target.closest('.cv-node') || e.target.closest('.cv-group')) return;
    const wr = cvWorld().getBoundingClientRect();
    cvPicker((e.clientX - wr.left) / CV.view.z - CV_W / 2, (e.clientY - wr.top) / CV.view.z - 30);
  });
  const svg = $('#cvEdges');
  svg.addEventListener('dblclick', (e) => {
    const lid = e.target.dataset?.lid;
    if (!lid) return;
    CV.links = CV.links.filter(l => l.id !== lid);
    cvSave(); cvRenderNodes();
  });
  $('#cvAdd').onclick = () => {
    const r = $('#cvViewport').getBoundingClientRect();
    const wr = cvWorld().getBoundingClientRect();
    cvPicker((r.left + r.width / 2 - wr.left) / CV.view.z - CV_W / 2, (r.top + r.height / 2 - wr.top) / CV.view.z - 100);
  };
  $('#cvRunAll').onclick = () => cvRunAll();
  $('#cvZoomIn').onclick = () => cvZoomBy(1.25);
  $('#cvZoomOut').onclick = () => cvZoomBy(0.8);
  $('#cvFit').onclick = () => cvFitView();
  $('#cvProj').onclick = cvProjMenu;
  if (!cvBind.keyed) {
    cvBind.keyed = true;
    document.addEventListener('keydown', (e) => {
      if (!CV.alive) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && cvSelIds().length && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        e.preventDefault();
        cvSelIds().forEach(id => { const nn = cvNode(id); if (nn) cvDeleteNode(nn); });
      }
      if ((e.ctrlKey || e.metaKey) && CV.alive && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        const k = (e.key || '').toLowerCase();
        if (k === 'c' && CV.sel) { cvCopyNode(); e.preventDefault(); }
        else if (k === 'x' && CV.sel) { cvCopyNode(); cvDeleteNode(cvNode(CV.sel)); e.preventDefault(); }
        else if (k === 'v' && CV.clip) { cvPasteNode(); e.preventDefault(); }
      }
    });
  }
}
function cvZoomBy(k) {
  const r = $('#cvViewport').getBoundingClientRect();
  const z0 = CV.view.z; const z = Math.min(2.5, Math.max(0.2, z0 * k));
  const cx = r.width / 2, cy = r.height / 2;
  CV.view.x = cx - (cx - CV.view.x) * z / z0; CV.view.y = cy - (cy - CV.view.y) * z / z0;
  CV.view.z = z; cvApplyView(); cvSave();
}
function cvFitView(onlyIds) {
  if (!CV.nodes.length) { CV.view = { x: 80, y: 60, z: 1 }; cvApplyView(); cvSave(); return; }
  let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
  const els = $$('.cv-node', cvWorld()).filter(el => !onlyIds || !onlyIds.length || onlyIds.includes(el.dataset.id));
  if (!els.length) return;
  els.forEach(el => {
    x1 = Math.min(x1, +el.offsetLeft); y1 = Math.min(y1, +el.offsetTop);
    x2 = Math.max(x2, +el.offsetLeft + el.offsetWidth); y2 = Math.max(y2, +el.offsetTop + el.offsetHeight);
  });
  const r = $('#cvViewport').getBoundingClientRect();
  const z = Math.min(1.5, Math.max(0.2, Math.min((r.width - 80) / (x2 - x1), (r.height - 120) / (y2 - y1))));
  CV.view.z = z; CV.view.x = (r.width - (x2 - x1) * z) / 2 - x1 * z; CV.view.y = (r.height - (y2 - y1) * z) / 2 - y1 * z;
  cvApplyView(); cvSave();
}
