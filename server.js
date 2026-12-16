/* ============================================================================
 * Comfy Studio —— ComfyUI 功能广场 · 零依赖 Node 服务
 * 静态前端 + ComfyUI API 代理 + 工作流构建器 + WebSocket 进度 + 历史记录
 * ==========================================================================*/
'use strict';
const http = require('http');
const cp = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

let COMFY = (process.env.COMFY_URL || 'http://comfyui:8188').replace(/\/+$/, '');
let STRATA = (process.env.STRATA_URL || '').replace(/\/+$/, '');
let STRATA_KEY = process.env.STRATA_KEY || '';
let VRAM_FREE_URL = '';
let VRAM_TAKE_URL = '';
let AGENT_SYS = '';
const WF_CATS = { t2i: '生成图片', edit: '图片编辑', video: '生成视频', upscale: '高清放大' };
/* Agent 供应商：多个 OpenAI 兼容 API，其一启用供 🤖 助手使用 */
let AGENTS = [];
const normBase = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SKILLS_FILE = path.join(DATA_DIR, 'skills.json');
const loadSkills = () => { try { const a = JSON.parse(fs.readFileSync(SKILLS_FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
const saveSkills = (a) => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SKILLS_FILE, JSON.stringify(a)); } catch { } };
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 5 && buf[i + 3] === 6) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10); let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    try {
      const method = buf.readUInt16LE(off + 10);
      const csize = buf.readUInt32LE(off + 20);
      const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
      const lho = buf.readUInt32LE(off + 42);
      const name = buf.toString('utf8', off + 46, off + 46 + nlen);
      off += 46 + nlen + elen + clen;
      if (!name || name.endsWith('/')) continue;
      const lnlen = buf.readUInt16LE(lho + 26), lelen = buf.readUInt16LE(lho + 28);
      const raw = buf.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
      const data = method === 0 ? raw : zlib.inflateRawSync(raw);
      if (data.length < 400000) out.push({ name, text: data.toString('utf8') });
    } catch { }
  }
  return out;
}
function zipToSkill(zipName, entries) {
  if (!entries || !entries.length) return null;
  const pick = entries.find(e => /skill\.json$/i.test(e.name)) || entries.find(e => /(^|\/)skill\.md$/i.test(e.name)) || entries.find(e => /\.md$/i.test(e.name)) || entries.find(e => /\.json$/i.test(e.name)) || entries.find(e => /\.txt$/i.test(e.name));
  if (!pick) return null;
  const base = String(zipName).replace(/\.zip$/i, '').replace(/[_-]+/g, ' ').trim() || 'zip技能';
  let name = base, desc = '', content = '';
  if (/\.json$/i.test(pick.name)) {
    let j = null; try { j = JSON.parse(pick.text); } catch { }
    if (j && typeof j === 'object') { name = String(j.name || j.title || base).slice(0, 40); desc = String(j.desc || j.description || '').slice(0, 200); content = String(j.content || j.text || j.prompt || pick.text).slice(0, 4000); }
  }
  if (!content) {
    content = pick.text.slice(0, 4000);
    const fm = pick.text.match(/^---\n([\s\S]{0,800}?)\n---/);
    if (fm) {
      const nm = fm[1].match(/^name:\s*(.+)$/m), dm = fm[1].match(/^description:\s*(.+)$/m);
      if (nm) name = nm[1].trim().replace(/^["']|["']$/g, '').slice(0, 40);
      if (dm) desc = dm[1].trim().replace(/^["']|["']$/g, '').slice(0, 200);
    }
    if (!desc) { const line = pick.text.replace(/^---[\s\S]*?---/, '').split('\n').map(s => s.trim()).find(s => s && !s.startsWith('#')); desc = String(line || '').slice(0, 200); }
  }
  return { id: 'sk' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, desc, content, updated: Date.now() };
}
const persistProviders = () => { let sc = {}; try { sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { } sc.providers = AGENTS; try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(sc)); } catch { } };
try {
  const sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  if (sc.comfyUrl) COMFY = String(sc.comfyUrl).replace(/\/+$/, '');
  if (sc.strataUrl) STRATA = String(sc.strataUrl).replace(/\/+$/, '');
  if (typeof sc.strataKey === 'string') STRATA_KEY = sc.strataKey;
  if (typeof sc.vramFreeUrl === 'string') VRAM_FREE_URL = sc.vramFreeUrl.trim();
  if (typeof sc.vramTakeUrl === 'string') VRAM_TAKE_URL = sc.vramTakeUrl.trim();
  if (typeof sc.agentSys === 'string') AGENT_SYS = sc.agentSys.trim();
  if (Array.isArray(sc.providers)) AGENTS = sc.providers.filter(a => a && a.url);
  else if (typeof sc.agentUrl === 'string' && sc.agentUrl.trim()) AGENTS = [{ id: 'sk-legacy', name: 'strata', url: sc.agentUrl.trim(), key: typeof sc.agentKey === 'string' ? sc.agentKey : '', model: typeof sc.agentModel === 'string' ? sc.agentModel.trim() : '', active: true }]; // 旧版单配置自动迁移
} catch { }
const activeAgent = () => AGENTS.find(a => a.active) || AGENTS[0] || null;
let CLI_AGENT = { on: false, which: 'claude', model: '' };
try { const _sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); if (_sc.cliAgent && typeof _sc.cliAgent === 'object') { CLI_AGENT.on = !!_sc.cliAgent.on; if (['claude', 'codex', 'dsh'].includes(_sc.cliAgent.which)) CLI_AGENT.which = _sc.cliAgent.which; if (typeof _sc.cliAgent.model === 'string') CLI_AGENT.model = _sc.cliAgent.model; } } catch { }
const CLI_NM = '/opt/cli-nm';
const cliSpec = (which) => {
  const mounted = fs.existsSync(CLI_NM + '/@anthropic-ai');
  if (which === 'codex') return mounted ? { cmd: process.execPath, args0: [CLI_NM + '/@openai/codex/bin/codex.js'], label: 'codex' } : { cmd: 'codex', args0: [], label: 'codex' };
  if (which === 'dsh') return mounted ? { cmd: process.execPath, args0: [CLI_NM + '/@deepseek-ai/dsh/lib/bin.js'], label: 'dsh' } : { cmd: 'dsh', args0: [], label: 'dsh' };
  if (mounted) { const p = CLI_NM + '/@anthropic-ai/claude-code/bin/claude.exe'; if (fs.existsSync(p)) return { cmd: p, args0: [], label: 'claude' }; }
  return { cmd: 'claude', args0: [], label: 'claude' };
};
function runCli(which, prompt, sys) {
  return new Promise(resolve => {
    const spec = cliSpec(which);
    let cmd = spec.cmd, args = spec.args0.slice(), useStdin = false;
    if (which === 'codex') { args = args.concat(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'model_provider="cs"', '-c', 'model_providers.cs.name="Strata"', '-c', `model_providers.cs.base_url="${STRATA.replace(/\/+$/, '')}/v1"`, '-c', 'model_providers.cs.env_key="CS_API_KEY"', ...(CLI_AGENT.model ? ['-c', `model="${CLI_AGENT.model}"`] : []), sys + '\n\n' + prompt]); }
    else if (which === 'dsh') { args = args.concat(['headless', '--approval-policy', 'never', sys + '\n\n' + prompt]); }
    else { args = args.concat(['-p', '--output-format', 'text', '--append-system-prompt', sys]); useStdin = true; }
    const env = { ...process.env };
    if (which === 'codex') env.CS_API_KEY = STRATA_KEY;
    if (which === 'claude' && !env.ANTHROPIC_AUTH_TOKEN) { env.ANTHROPIC_BASE_URL = STRATA; env.ANTHROPIC_AUTH_TOKEN = STRATA_KEY; }
    let child;
    try { child = cp.spawn(cmd, args, { cwd: '/tmp', env }); } catch (e) { return resolve({ error: String(e && e.message || e) }); }
    let out = '', err = '', done = false;
    const fin = v => { if (!done) { done = true; resolve(v); } };
    const tk = setTimeout(() => { try { child.kill('SIGKILL'); } catch { } fin({ error: 'CLI 响应超时（5 分钟）' }); }, 300000);
    child.stdout.on('data', d => {
      const s = String(d);
      if (which === 'codex') { for (const ln of s.split('\n')) { let e = null; try { e = JSON.parse(ln); } catch { } if (e && e.type === 'item.completed' && e.item && e.item.type === 'agent_message' && e.item.text) out += (out ? '\n' : '') + e.item.text; } }
      else out += s;
    });
    child.stderr.on('data', d => { if (err.length < 4000) err += String(d); });
    child.on('error', e => { clearTimeout(tk); fin({ error: (e && e.code === 'ENOENT') ? ('容器内未找到 ' + spec.label + ' CLI') : String(e && e.message || e) }); });
    child.on('close', code => { clearTimeout(tk); const t = out.trim(); if (t) fin({ text: t }); else fin({ error: String(err.trim() || ('进程退出码 ' + code)).slice(-400) }); });
    if (useStdin) { child.stdin.write(prompt); child.stdin.end(); } else { try { child.stdin.end(); } catch { } }
  });
}
const PUB = path.join(__dirname, 'public');
const CLIENT_ID = crypto.randomUUID();
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const MAX_BODY = 80 * 1024 * 1024; // 80MB（base64 上传图）

/* ------------------------------------------------------------------ utils */
const now = () => new Date().toISOString();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function req(url, opts = {}, timeoutMs = 30000) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || timeoutMs) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const req2 = req;
const comfyGet = (p, t) => req(COMFY + p, { method: 'GET' }, t || 20000);
/* 读 ComfyUI input 目录图片的像素尺寸（PNG IHDR / JPEG SOF），用于「原图」比例跟随输入 */
async function comfyImgDims(name, type, subfolder) {
  try {
    const qs = new URLSearchParams({ filename: name, subfolder: subfolder || '', type: type || 'input' });
    const r = await fetch(`${COMFY}/view?${qs}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let o = 2;
      while (o + 9 < buf.length) {
        if (buf[o] !== 0xff) { o++; continue; }
        const m = buf[o + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(o + 5), w: buf.readUInt16BE(o + 7) };
        o += 2 + buf.readUInt16BE(o + 2);
      }
    }
    return null;
  } catch { return null; }
}
const comfyPost = (p, body, t) => req(COMFY + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}, t || 30000);

/* ============================================================ 功能配置（单一事实源） */
const RATIOS_XL = [['1:1', 1024, 1024], ['16:9', 1536, 864], ['9:16', 864, 1536], ['4:3', 1152, 864], ['3:4', 864, 1152], ['3:2', 1248, 832], ['2:3', 832, 1248], ['21:9', 1568, 672], ['9:21', 672, 1568]];
const RATIOS_15 = [['1:1', 512, 512], ['16:9', 768, 432], ['9:16', 432, 768], ['4:3', 640, 480], ['3:4', 480, 640], ['3:2', 648, 432], ['2:3', 432, 648]];
const RATIOS_VID = [['16:9', 832, 480], ['9:16', 480, 832], ['1:1', 624, 624], ['4:3', 640, 480], ['3:4', 480, 640], ['21:9', 672, 288]];
const RATIOS_SVD = [['16:9', 1024, 576], ['9:16', 576, 1024], ['1:1', 768, 768], ['1:1', 512, 512]];
/* MiniMax H3 图像：面积基准 2048×2048，步长 32 */
const RATIOS_H3 = [['1:1', 2048, 2048], ['4:3', 2304, 1728], ['3:4', 1728, 2304], ['16:9', 2720, 1536], ['9:16', 1536, 2720]];
/* P-H3 Image（Pruna，MiniMax H3 底座）：最高 8MP，4090 安全档 1536 基 */
const RATIOS_PH3 = [['1:1', 1536, 1536], ['4:3', 1776, 1328], ['3:4', 1328, 1776], ['16:9', 2112, 1184], ['9:16', 1184, 2112], ['1:1', 1024, 1024], ['3:2', 1536, 1024], ['2:3', 1024, 1536]];
/* MOSS-Image：1024 级 distill LoRA 训练分辨率附近，16 对齐 */
const RATIOS_MOSS = [['1:1', 1024, 1024], ['4:3', 1152, 896], ['3:4', 896, 1152], ['16:9', 1344, 768], ['9:16', 768, 1344], ['3:2', 1216, 832], ['2:3', 832, 1216]];
/* MiniMax H3 视频：默认 1344×768，步长 32 */
const RATIOS_H3V = [['16:9', 1344, 768], ['9:16', 768, 1344], ['1:1', 1024, 1024], ['4:3', 1152, 864], ['3:4', 864, 1152]];
/* MiniMax 官方分辨率档位：按百万像素（宽高自动取 32 的倍数） */
const MP_H3V = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98];
const RATIOS_PORTRAIT = [['3:4', 960, 1280], ['1:1', 1024, 1024], ['4:3', 1280, 960], ['9:16', 768, 1344], ['16:9', 1344, 768]];
const NEG_XL = 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry';
const NEG_15 = 'lowres, bad anatomy, bad hands, text, error, missing finger, extra digits, fewer digits, cropped, worst quality, low quality, low resolution, jpeg artifacts, signature, watermark, username, blurry';
const NEG_VIDEO = '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走';

const SAMPLERS = ['euler', 'euler_ancestral', 'heun', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'ddim', 'uni_pc', 'res_multistep'];
const SCHEDULERS = ['simple', 'karras', 'normal', 'sgm_uniform', 'beta'];
const FEATURES = [
  {
    id: 'cmp2', cat: 'util', kind: 'compare', icon: '⇄',
    title: '图片对比', sub: 'A/B 滑动 · 放大看细节',
    desc: '画布专用：把两张图连线或上传进来，拖动分割线对比细节，⛶ 全屏还能滚轮放大。',
    tags: ['对比', 'A/B', '细节检查'],
    defaults: {},
    inputs: { image: 2 },
    canvasOnly: true,
  },
  /* ---------------- 文生图 ---------------- */
  {
    id: 'sdxl-real', cat: 't2i', kind: 'sd', icon: '📷',
    title: 'SDXL 写实摄影', sub: 'Juggernaut / XXMix 顶级写实大模型',
    desc: '皮肤质感、光影景深、胶片氛围——人像与风光写实的旗舰选择。',
    tags: ['6 个大模型', '风格 LoRA', '最高 1536px'],
    models: [
      { v: 'SDXL/juggernautXL_v9Rundiffusionphoto2.safetensors', label: 'Juggernaut XL v9 · 照片' },
      { v: 'SDXL/xxmix9realisticsdxl_v10.safetensors', label: 'XXMix 9 Realistic v10' },
      { v: 'SDXL/juggernautXL_v7Rundiffusion.safetensors', label: 'Juggernaut XL v7' },
      { v: 'SDXL/sdxlUnstableDiffusers_v8HeavensWrathVAE.safetensors', label: 'Unstable Diffusers v8' },
      { v: 'SDXL/RealitiesEdgeXLLCM_5.safetensors', label: 'Realities Edge XL · 快' },
      { v: 'fullyREALTURBO_v10REALLYFAST.safetensors', label: 'Real Turbo · 极速' },
    ],
    loras: [
      { v: 'SDXL/WildcardX-XL-Detail-Enhancer.safetensors', label: '细节增强 Detail Enhancer' },
      { v: 'SDXL/MJ52.safetensors', label: 'Midjourney 风 MJ52' },
      { v: 'SDXL/CLAYMATE_V2.03_.safetensors', label: '黏土风 CLAYMATE' },
      { v: 'SDXL/DD-made-of-clay-XL-v2.safetensors', label: '黏土 Made of Clay' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 28, cfg: 5.5, sampler: 'dpmpp_2m', scheduler: 'karras', negative: NEG_XL },
  },
  {
    id: 'sdxl-anime', cat: 't2i', kind: 'sd', icon: '🎨',
    title: 'SDXL 动漫插画', sub: 'Pony / Illustrious 二次元全家桶',
    desc: 'PonyDiffusion V6、Hassaku、waiNSFW 等知名二次元模型，一键切换画风。',
    tags: ['7 个大模型', '风格 LoRA', '16:9 支持'],
    models: [
      { v: 'SDXL/ponyDiffusionV6XL_v6StartWithThisOne.safetensors', label: 'PonyDiffusion V6 XL' },
      { v: 'SDXL/hassakuXLIllustrious_v22.safetensors', label: 'Hassaku XL Illustrious v22' },
      { v: 'SDXL/waiNSFWIllustrious_v140.safetensors', label: 'waiNSFW Illustrious v140' },
      { v: 'SDXL/ponyFaetality_v11.safetensors', label: 'Pony Faetality v11' },
      { v: 'SDXL/starlightXLAnimated_v3.safetensors', label: 'Starlight XL Animated v3' },
      { v: 'SDXL/leosamsHelloworldSDXL_helloworldSDXL30.safetensors', label: 'LeoSams HelloWorld 3.0' },
      { v: 'SDXL/wildcardxXLFusion_fusionOG.safetensors', label: 'WildcardX Fusion OG' },
    ],
    loras: [
      { v: 'SDXL/WildcardX-XL-Detail-Enhancer.safetensors', label: '细节增强' },
      { v: 'SDXL/CLAYMATE_V2.03_.safetensors', label: '黏土风' },
      { v: '2.5DCartoonV2.safetensors', label: '2.5D 卡通' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 28, cfg: 7, sampler: 'euler_ancestral', scheduler: 'normal', negative: 'score_6, score_5, score_4, lowres, bad anatomy, bad hands, text, error, missing fingers, worst quality, low quality, jpeg artifacts, signature, watermark, blurry' },
  },
  {
    id: 'sd15', cat: 't2i', kind: 'sd', icon: '⚡',
    title: 'SD1.5 经典极速', sub: 'Realistic Vision / MajicMix',
    desc: '轻量老牌模型，出图飞快，显存友好，适合快速试梗与草图探索。',
    tags: ['5 个大模型', '秒级出图', '512 桶'],
    models: [
      { v: 'SD1.5/realisticVisionV60B1_v60B1VAE.safetensors', label: 'Realistic Vision v6' },
      { v: 'SD1.5/majicmixRealistic_v7.safetensors', label: 'MajicMix Realistic v7' },
      { v: 'SD1.5/meinamix_v12Final.safetensors', label: 'MeinaMix v12 · 二次元' },
      { v: 'SD1.5/awpainting_v14.safetensors', label: 'AWPainting v14 · 国风' },
      { v: 'SD1.5/realisticVisionV51_v51VAE.safetensors', label: 'Realistic Vision v5.1' },
    ],
    loras: [
      { v: 'add_detail.safetensors', label: '细节增强 add_detail' },
      { v: 'FaceDetailerV1.safetensors', label: '面部细化 FaceDetailer' },
    ],
    ratios: RATIOS_15,
    defaults: { steps: 24, cfg: 7, sampler: 'dpmpp_2m', scheduler: 'karras', negative: NEG_15 },
  },
  {
    id: 'flux1', cat: 't2i', kind: 'flux', icon: '🌌',
    title: 'FLUX.1 Dev 极致细节', sub: 'Black Forest Labs 旗舰',
    desc: '结构、光影、文字渲染全面超越 SDXL，guidance 可调，细节狂魔。',
    tags: ['guidance 可调', '4K 提示词', '质量天花板'],
    models: [
      { v: 'flux1-dev.safetensors', label: 'FLUX.1 Dev (fp16)' },
      { v: 'flux1-dev-fp8.safetensors', label: 'FLUX.1 Dev (fp8 · 省显存)' },
    ],
    loras: [
      { v: 'Flux/AWPortrait CN_2.0.safetensors', label: 'AWPortrait 亚洲人像' },
      { v: 'Flux/IC-LoRA-portrait-photography.safetensors', label: '人像摄影' },
      { v: 'Flux/Ghibli_rank128_bf16.safetensors', label: '吉卜力风' },
      { v: 'Flux/Chinese_Ink_rank128_bf16.safetensors', label: '中国水墨' },
      { v: 'Flux/Clay_Toy_rank128_bf16.safetensors', label: '黏土玩具' },
      { v: 'Flux/Hyper-FLUX.1-dev-8steps-lora.safetensors', label: 'Hyper 8 步加速 (建议 8 步 CFG 1.6)' },
      { v: 'Flux/alimama-FLUX.1-Turbo-Alpha.safetensors', label: 'Turbo 加速 (建议 8 步)' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 24, cfg: 1, guidance: 3.5, sampler: 'euler', scheduler: 'simple', negative: '' },
    hasGuidance: true,
  },
  {
    id: 'qwen-turbo', cat: 't2i', kind: 'qwen', icon: '🀄',
    title: 'Qwen-Image 中文渲染', sub: '通义千图 2.1 Turbo · 8 步出图',
    desc: '中文文字渲染最强模型，海报/表情包/流程图直出汉字，支持本机训练的人物 LoRA。',
    tags: ['汉字直出', '8 步极速', '人物 LoRA'],
    models: [
      { v: 'qwen_image_2.1_int8_convrot.safetensors', label: 'Qwen-Image 2.1 Turbo (int8 · 推荐)', clip: 'qwen3vl_8b_int8_convrot.safetensors' },
      { v: 'qwen_image_2.1_turbo_bf16.safetensors', label: 'Qwen-Image 2.1 Turbo (bf16 · 需空闲显卡)', clip: 'qwen3vl_8b_bf16.safetensors' },
      { v: 'Qwen/qwen_image_fp8_e4m3fn.safetensors', label: 'Qwen-Image 1.x 基础版 (fp8)', clip: 'Qwen/qwen_2.5_vl_7b_fp8_scaled.safetensors', vae: 'qwen_image_vae.safetensors' },
    ],
    loras: [
      { v: 'test/nazhua_20.safetensors', label: '🧒 哪吒 (本机训练)' },
      { v: 'test/LYFGirl1_rank32_bf16.safetensors', label: 'LYF Girl (本机训练)' },
      { v: 'test/EmbroideredBallGown2.safetensors', label: '刺绣礼服 (本机训练)' },
      { v: 'test/MJC_Style1_rank32_bf16.safetensors', label: 'MJC 风格 (本机训练)' },
      { v: 'test/X_Toy.safetensors', label: 'X-Toy (本机训练)' },
      { v: 'test/blackDD1.safetensors', label: 'BlackDD (本机训练)' },
      { v: 'Qwen/Samsung.safetensors', label: 'Samsung 产品风' },
      { v: 'Qwen/Qwen-Image-Lightning-4steps-V1.0.safetensors', label: 'Lightning 4 步加速' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 8, cfg: 1, shift: 3.1, sampler: 'euler', scheduler: 'simple', negative: '' },
    hasShift: true,
  },
  {
    id: 'qwen-multi', cat: 't2i', kind: 'qwenMulti', icon: '👥',
    title: 'Qwen 多参考生图', sub: '多张参考合成 · 2.1',
    desc: 'Qwen-Image 2.1 多参考生图：场景图+人物图等多张参考合成一张（首张建议放场景，人物用上半身裁切效果最好）。',
    tags: ['多参考合成', '中文渲染', '角色一致'],
    models: [{ v: 'qwen_image_2.1_int8_convrot.safetensors', label: 'Qwen-Image 2.1 int8' }],
    quickLora: 'turbo', quickNote: '8 步 Turbo 极速模式',
    ratios: [['1:1', 1024, 1024], ['4:3', 1216, 832], ['3:4', 832, 1216], ['16:9', 1344, 768], ['9:16', 768, 1344]],
    defaults: { steps: 28, cfg: 3, sampler: 'euler', scheduler: 'simple', negative: '' },
    inputs: { image: 3 },
    inputLabels: ['参考图 1（场景/构图，必传）', '参考图 2（人物，可选）', '参考图 3（可选）'],
    optionalImages: true,
    promptPlaceholder: '例如：参考图1的场景中，图2的人物坐在木凳上，自然光，全身照',
  },
  {
    id: 'sd35', cat: 't2i', kind: 'sd', latent: 'sd3', icon: '🧊',
    title: 'SD3.5 Large', sub: 'Stable Diffusion 3.5 旗舰',
    desc: 'MMDiT 架构三代目，构图理解与多主题一致性出色，文字渲染也不俗。',
    tags: ['官方旗舰', 'sgm_uniform', '构图强'],
    models: [
      { v: 'SD3.5/sd3.5_large.safetensors', label: 'SD3.5 Large (fp16)' },
      { v: 'SD3.5/sd3.5_medium_incl_clips_t5xxlfp8scaled.safetensors', label: 'SD3.5 Medium (含CLIP)' },
      { v: 'SD3/sd3_medium_incl_clips_t5xxlfp8.safetensors', label: 'SD3 Medium (含CLIP)' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 28, cfg: 4.5, sampler: 'euler', scheduler: 'sgm_uniform', negative: 'lowres, bad anatomy, bad hands, watermark, worst quality, low quality, blurry' },
  },
  {
    id: 'z-image', cat: 't2i', kind: 'zimage', icon: '🚀',
    title: 'Z-Image Turbo 极速', sub: '8 步出图 · 新晋速度之王',
    desc: '阿里 Z-Image Turbo：8 步 CFG1 直出，质感接近 FLUX，速度快到离谱。',
    tags: ['8 步极速', '电影质感', '轻量高效'],
    models: [{ v: 'z_image_turbo_bf16.safetensors', label: 'Z-Image Turbo (bf16)' }],
    loras: [],
    ratios: RATIOS_XL,
    defaults: { steps: 8, cfg: 1, shift: 3, sampler: 'res_multistep', scheduler: 'simple', negative: '' },
    hasShift: true,
  },
  {
    id: 'lumina2', cat: 't2i', kind: 'sd', latent: 'sd3', samplingShift: 6, icon: '💡',
    title: 'Lumina Image 2.0', sub: '字节开源 · 中文语义强',
    desc: 'Lumina 2 统一多模态模型，中文指令理解与排版能力优秀，海报 UI 皆宜。',
    tags: ['中文语义', 'res_multistep', '排版强'],
    models: [{ v: 'Lumina_Image_2.0/lumina_2.safetensors', label: 'Lumina Image 2.0' }],
    ratios: RATIOS_XL,
    defaults: { steps: 25, cfg: 4, sampler: 'res_multistep', scheduler: 'simple', negative: '' },
  },
  {
    id: 'controlnet', cat: 't2i', kind: 'controlnet', icon: '🎯',
    title: 'ControlNet 精准控制', sub: 'FLUX Krea + Union Pro 2.0',
    desc: '上传参考图提取姿势/线稿/深度图，按图精准构图生成全新画面。',
    tags: ['姿势控制', '线稿上色', '深度构图'],
    models: [
      { v: 'Flux/Krea/flux1-krea-dev_fp8_scaled.safetensors', label: 'FLUX.1 Krea Dev (fp8) · 艺术质感' },
      { v: 'Flux/Krea/flux1-krea-dev.safetensors', label: 'FLUX.1 Krea Dev (fp16) · 最高质量' },
      { v: 'flux1-dev.safetensors', label: 'FLUX.1 Dev (fp16)' },
    ],
    controls: [
      { v: 'openpose', label: '🕺 人物姿势 (OpenPose)' },
      { v: 'canny', label: '✏️ 边缘线稿 (Canny)' },
      { v: 'depth', label: '🏔️ 深度空间 (Depth)' },
      { v: 'lineart', label: '🎨 专业线稿 (Lineart)' },
    ],
    ratios: RATIOS_XL,
    defaults: { steps: 25, cfg: 1, guidance: 3.5, sampler: 'euler', scheduler: 'simple', negative: '', strength: 0.8, ctrlEnd: 0.6 },
    inputs: { image: 1 },
    promptPlaceholder: '描述你想要的画面（构图将遵循参考图），例如：赛博朋克街头的女孩，霓虹灯，电影光',
  },
  {
    id: 'h3-image', cat: 't2i', kind: 'h3Image', icon: '🌠',
    title: 'MiniMax H3 文生图', sub: '原生 6 步 · 2K 高细节',
    desc: 'MiniMax H3 图像模型 int8 量化本地推理。6 步极速出图，文字渲染、图表与复杂排版能力极强。',
    tags: ['6 步极速', '2K 直出', '排版怪兽'],
    models: [{ v: 'minimax_h3_image_pruned_int8_convrot.safetensors', label: 'H3 Image int8-convrot' }],
    ratios: RATIOS_H3,
    defaults: { steps: 6, cfg: 1, sampler: 'euler', scheduler: 'simple' },
  },
  {
    id: 'ph3-image', cat: 't2i', kind: 'ph3', icon: '🅿️',
    title: 'P-H3 文生图', sub: 'Pruna 8 步 · 文字渲染',
    desc: 'Pruna P-H3（MiniMax H3 底座）w4a8 本地推理。8 步无 CFG 直出，文字渲染、海报与复杂排版能力极强，最高 8MP。',
    tags: ['8 步极速', '文字渲染', '省显存'],
    models: [{ v: 'p-h3-image_w4a8.safetensors', label: 'P-H3 w4a8' }],
    ratios: RATIOS_PH3,
    defaults: { steps: 8, cfg: 1 },
  },
  {
    id: 'moss-t2i', cat: 't2i', kind: 'moss', icon: '🌿',
    title: 'MOSS 文生图', sub: '中文语义强 · 12 步',
    desc: 'MOSS-Image int8 本地推理，中文语义理解与自然语言描述能力突出。12 步 Turbo 蒸馏直出，适合中文提示词快速出图。',
    tags: ['中文语义', '12 步极速', '自然语言'],
    models: [{ v: 'moss_image_sft_int8_convrot.safetensors', label: 'MOSS SFT int8' }],
    loras: [
      { v: 'Moss_image/12_step_turbo_moss_1024_distill_v8_r64_weightsx2.safetensors', label: '12 步 Turbo（默认）' },
      { v: 'Moss_image/MOSS-Image-SFT-8-steps.safetensors', label: '8 步极速' },
    ],
    ratios: RATIOS_MOSS,
    defaults: { steps: 12, cfg: 1, sampler: 'euler', scheduler: 'simple', negative: '' },
  },
  {
    id: 'portrait', cat: 't2i', kind: 'portrait', icon: '👤',
    title: '肖像大师', sub: 'Portrait Master 捏脸 · SDXL',
    desc: '可视化"捏脸"出写实人像：镜头、性别、年龄、表情、发型发色、灯光全参数调节，40+ 细节自动编排成提示词。',
    tags: ['捏脸', '写实人像', '灯光控制'],
    models: [
      { v: 'SDXL/xxmix9realisticsdxl_v10.safetensors', label: 'xxmix9 Realistic（摄影感）' },
      { v: 'SDXL/hassakuXLIllustrious_v22.safetensors', label: 'Hassaku XL 插画风' },
    ],
    ratios: RATIOS_PORTRAIT,
    defaults: { steps: 20, cfg: 8 },
    promptPlaceholder: '额外描述（服装、背景、氛围…），中英文皆可，留空也可出图',
    pControls: {
      shots: ['肖像', '头像', '肩部以上肖像', '半身像', '全身像 Full-length portrait', '特写', '脸部肖像'],
      exprs: ['-', '开心', '愉快', '恋爱中', '害羞', '骄傲', '平静', '冷静', '严肃', '惊讶', '困惑', '放松', '满足', '兴奋', '伤心', '生气', '害怕', '厌恶'],
      lights: ['摄影棚灯光', '柔和环境光', '自然阳光', '逆光剪影', '边缘光', '烛光', '霓虹灯', '舞台灯光', '黄金时刻光线', '蓝色时刻光线', '月光', '白炽灯光', '天窗光', '柔光箱照明', '聚光灯', '-'],
      hairs: ['长波波头', '波波头', '层次剪裁', '直剪', '法式波波头', '波浪波波头', '精灵短发', '长精灵', '莫霍克发型', '中分马尾', '法式辫', '-'],
      hairColors: ['黑色', '棕色', '金色', '红色', '赤褐色', '栗色', '灰色', '白色', '-'],
    },
  },
  /* ---------------- 图像编辑 ---------------- */  {
    id: 'bgcut', cat: 'edit', kind: 'bgcut', icon: '✂️',
    title: '一键抠图', sub: 'BiRefNet 发丝级抠图',
    desc: '上传照片自动去除背景，输出透明 PNG。发丝、边缘细节也能抠得干干净净。',
    tags: ['透明通道', '发丝级', '秒出'],
    models: [{ v: 'birefnet.safetensors', label: 'BiRefNet' }],
    defaults: {}, inputs: { image: 1 },
  },
  {
    id: 'ph3-edit', cat: 'edit', kind: 'ph3', icon: '🅿️',
    title: 'P-H3 图片编辑', sub: '一句话改图 · 保结构',
    desc: '上传一张图 + 一句话指令：改内容、换背景、换风格，主体结构保持一致。P-H3 编辑能力（8 步）。',
    tags: ['指令编辑', '保结构', '8 步'],
    models: [{ v: 'p-h3-image_w4a8.safetensors', label: 'P-H3 w4a8' }],
    defaults: { steps: 8, cfg: 1 },
    ratios: [['原图', 0, 0], ['1:1', 1536, 1536], ['9:16', 1104, 1968], ['16:9', 1968, 1104], ['3:4', 1248, 1664], ['4:3', 1664, 1248]],
    inputs: { image: 1 },
    inputLabels: ['要编辑的图片'],
    promptPlaceholder: '例如：把她的衣服换成红色旗袍，保持人物姿态和背景不变',
  },
  {
    id: 'h3-edit', cat: 'edit', kind: 'h3Edit', icon: '🌠',
    title: 'H3 图片编辑', sub: 'MiniMax 6 步 · 高保真',
    desc: 'MiniMax H3 图像模型本地编辑：上传一张图 + 自然语言指令，改内容/背景/风格，结构与细节保真度高，6 步极速。',
    tags: ['指令编辑', '6 步极速', '高保真'],
    models: [{ v: 'minimax_h3_image_pruned_int8_convrot.safetensors', label: 'H3 Image int8' }],
    defaults: { steps: 6, cfg: 1 },
    ratios: [['原图', 0, 0], ['1:1', 1536, 1536], ['9:16', 1104, 1968], ['16:9', 1968, 1104], ['3:4', 1248, 1664], ['4:3', 1664, 1248]],
    inputs: { image: 1 },
    inputLabels: ['要编辑的图片'],
    promptPlaceholder: '例如：把背景换成雪山湖泊，保持人物不变',
  },
  {
    id: 'qwen-edit', cat: 'edit', kind: 'qwenEdit', icon: '🪄',
    title: 'Qwen 智能编辑', sub: '一句话 P 图 · 支持多参考图',
    desc: '上传照片 + 自然语言修改指令：换背景、换装、移除物体、风格迁移；最多再加 2 张参考图注入人脸/服装/元素。',
    tags: ['指令编辑', '3 图参考', '4 步加速'],
    models: [{ v: 'qwen_image_2.1_turbo_bf16.safetensors', label: 'Qwen-Image 2.1 Turbo 满血（推荐）' }, { v: 'qwen_image_2.1_turbo_int8_convrot.safetensors', label: 'Qwen-Image 2.1 Turbo int8（省显存）' }, { v: 'qwen_image_edit_2509_fp8_e4m3fn.safetensors', label: 'Qwen-Image-Edit 2509（旧版）' }],
    quickLora: 'Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors',
    defaults: { steps: 20, cfg: 2.5, sampler: 'euler', scheduler: 'simple', negative: '' },
    ratios: [['原图', 0, 0], ['1:1', 1024, 1024], ['9:16', 736, 1312], ['16:9', 1312, 736], ['3:4', 832, 1248], ['4:3', 1248, 832]],
    inputs: { image: 3 },
    inputLabels: ['主图（编辑对象）', '参考图 2（可选）', '参考图 3（可选）'],
    optionalImages: true,
    promptPlaceholder: '例如：把猫换成哈士奇 / 让她穿上参考图中的红色旗袍，保持人脸不变',
  },
  {
    id: 'tryon', cat: 'edit', kind: 'tryon', icon: '👗',
    title: '虚拟试穿', sub: 'Qwen-Edit 试衣 LoRA',
    desc: '上传人物照片 + 服装平铺图，AI 自动换装并保持姿势、面部与背景不变。',
    tags: ['双图输入', '保持人脸', '电商级'],
    models: [{ v: 'qwen_image_edit_2509_fp8_e4m3fn.safetensors', label: 'Qwen-Image-Edit 2509' }],
    loras: [{ v: 'Qwen-Image-Edit/clothes_tryon_qwen-edit-lora.safetensors', label: '试衣 LoRA' }],
    defaults: { steps: 20, cfg: 4, sampler: 'euler', scheduler: 'simple', negative: '', loraStrength: 1 },
    inputs: { image: 2 },
    inputLabels: ['人物照片（全身最佳）', '服装图片（平铺/白底）'],
    promptPlaceholder: '可留空自动使用：让图1人物穿上图2的衣服；也可补充如：裙子长一点',
  },
  {
    id: 'outpaint', cat: 'edit', kind: 'outpaint', icon: '🖼️',
    title: 'AI 扩图', sub: 'FLUX Fill 向外扩展画面',
    desc: '上传照片，向四周智能延展画布，补全画面之外的合理内容。',
    tags: ['无损原图', '边缘融合', '比例自定义'],
    models: [
      { v: 'flux1-fill-dev.safetensors', label: 'FLUX.1 Fill Dev (fp16)' },
      { v: 'Flux-Fill/flux1-fill-fp8_v10.safetensors', label: 'FLUX.1 Fill (fp8)' },
    ],
    expand: [25, 50, 100],
    defaults: { steps: 20, sampler: 'euler', scheduler: 'normal', guidance: 30, negative: '' },
    inputs: { image: 1 },
    promptPlaceholder: '描述扩展区域的内容，例如：延伸出海滩的热带棕榈树和蔚蓝海面（留空自动补全）',
  },
  {
    id: 'flux-fill', cat: 'edit', kind: 'fluxFill', icon: '🖌️',
    title: 'FLUX 局部重绘', sub: '涂抹蒙版 · 精准替换',
    desc: '上传照片后用画笔涂抹要修改的区域，输入新内容描述，FLUX Fill 精准重绘该区域。',
    tags: ['涂抹蒙版', '像素级定位', '扩图可用'],
    models: [
      { v: 'flux1-fill-dev.safetensors', label: 'FLUX.1 Fill Dev (fp16)' },
      { v: 'Flux-Fill/flux1-fill-fp8_v10.safetensors', label: 'FLUX.1 Fill (fp8 · 省显存)' },
    ],
    defaults: { steps: 20, cfg: 1, guidance: 30, sampler: 'euler', scheduler: 'normal', negative: '' },
    inputs: { image: 1, mask: true },
    promptPlaceholder: '描述涂抹区域要变成什么，例如：一只戴墨镜的柯基犬',
  },
  /* ---------------- 高清放大 ---------------- */
  {
    id: 'upscale', cat: 'upscale', kind: 'upscale', icon: '🔍',
    title: 'AI 超分放大', sub: 'Real-ESRGAN / UltraSharp',
    desc: '上传低清图，2x / 4x 超分辨率重建，照片、动漫、去噪各有所长。',
    tags: ['最高 4x', '5 种模型', '动漫专用'],
    models: [
      { v: 'RealESRGAN_x4plus.safetensors', label: 'Real-ESRGAN x4plus · 通用' },
      { v: '4x-UltraSharp.pth', label: '4x-UltraSharp · 锐利' },
      { v: 'ESRGAN_4x.pth', label: 'ESRGAN 4x · 经典' },
      { v: 'RealESRGAN_x4plus_anime_6B.pth', label: 'Real-ESRGAN Anime · 二次元' },
      { v: '4x-ClearRealityV1.pth', label: 'ClearReality 4x · 真实感' },
      { v: '1xDeJPG_OmniSR.pth', label: 'DeJPG 1x · 去压缩噪点' },
    ],
    scales: [2, 4],
    defaults: { scale: 2 },
    inputs: { image: 1 },
  },
  {
    id: 'seedvr2', cat: 'upscale', kind: 'seedvr2', icon: '✨',
    title: 'SeedVR2 扩散超清', sub: '7B 扩散重绘 · 画质天花板',
    desc: '字节 SeedVR2：不是简单放大，而是扩散模型重新"脑补"细节，老图修复质变。',
    tags: ['扩散超分', '细节重建', '2K/4K'],
    models: [
      { v: 'seedvr2_7b_int8_convrot.safetensors', label: 'SeedVR2 7B int8 · 最强' },
      { v: 'seedvr2_3b_int8_convrot.safetensors', label: 'SeedVR2 3B int8 · 更快' },
    ],
    defaults: {},
    inputs: { image: 1 },
  },
  /* ---------------- 视频生成 ---------------- */
  {
    id: 'wan-t2v', cat: 'video', kind: 'wanT2V', icon: '🎬',
    title: 'Wan2.2 文生视频', sub: 'Rapid AIO · 6 步生成',
    desc: '文字描述生成 2-5 秒动态视频，Rapid 加速版在 4090 上几分钟出片。',
    tags: ['16fps', '最高 81 帧', '中文友好'],
    models: [
      { v: 'Wan2.2/wan2.2-t2v-rapid-aio-v10.safetensors', label: 'Wan2.2 T2V Rapid AIO v10' },
      { v: 'Wan2.2/wan2.2-rapid-mega-aio-v1.safetensors', label: 'Wan2.2 Rapid MEGA AIO v1' },
    ],
    ratios: RATIOS_VID,
    frames: [33, 49, 81],
    fpsOptions: [16, 24],
    defaults: { steps: 6, cfg: 1, sampler: 'euler', scheduler: 'simple', negative: NEG_VIDEO, frames: 49, fps: 16 },
    promptPlaceholder: '例如：一只金毛犬在夕阳下的沙滩上奔跑，海浪拍打，慢动作，电影感',
  },
  {
    id: 'wan-i2v', cat: 'video', kind: 'wanI2V', icon: '🎞️',
    title: 'Wan2.2 图生视频', sub: '让照片动起来',
    desc: '上传一张图作为首帧，描述运动方式，生成流畅的动态视频。',
    tags: ['首帧控制', '运动描述', '4090 加速'],
    models: [{ v: 'Wan2.2/wan2.2-i2v-rapid-aio-v10.safetensors', label: 'Wan2.2 I2V Rapid AIO v10' }],
    ratios: RATIOS_VID,
    frames: [33, 49, 81],
    fpsOptions: [16, 24],
    defaults: { steps: 6, cfg: 1, sampler: 'euler', scheduler: 'simple', negative: NEG_VIDEO, frames: 49, fps: 16 },
    inputs: { image: 1 },
    promptPlaceholder: '描述画面如何运动，例如：镜头缓慢推进，人物微笑眨眼，头发被风吹动',
  },
  {
    id: 'flf2v', cat: 'video', kind: 'flf2v', icon: '🏁',
    title: '首尾帧视频', sub: 'Wan FLF2V · 两张图之间生成运动',
    desc: '上传起始帧和结束帧，AI 生成两者之间的平滑过渡动画，转场神器。',
    tags: ['双图控制', '平滑过渡', '720P 模型'],
    models: [{ v: 'Wan2.1/flf2v/Wan2_1-FLF2V-14B-720P_fp8_e4m3fn.safetensors', label: 'Wan2.1 FLF2V 14B 720P' }],
    ratios: RATIOS_VID,
    frames: [33, 49, 81],
    fpsOptions: [16, 24],
    defaults: { steps: 30, cfg: 5, sampler: 'euler', scheduler: 'simple', negative: NEG_VIDEO, frames: 49, fps: 16 },
    inputs: { image: 2 },
    inputLabels: ['起始帧', '结束帧'],
    promptPlaceholder: '描述从第一帧到最后一帧的运动过程，例如：镜头缓慢下移，云朵飘动',
  },
  {
    id: 'svd', cat: 'video', kind: 'svd', icon: '🌀',
    title: 'SVD 动感小视频', sub: 'Stable Video Diffusion · 10 秒出片',
    desc: '上传一张图，生成 2-4 秒微动镜头（轻微运镜/呼吸感），速度极快适合玩票。',
    tags: ['极速', '运镜幅度可调', '25 帧'],
    models: [{ v: 'SVD/svd_xt.safetensors', label: 'SVD-XT (25帧)' }],
    ratios: RATIOS_SVD,
    motion: true,
    defaults: { steps: 25, cfg: 2.5, sampler: 'dpmpp_2m', scheduler: 'karras', videoFrames: 20, motionBucket: 100 },
    inputs: { image: 1 },
    promptPlaceholder: 'SVD 不读文本，可留空（用 motion_bucket 控制幅度）',
  },
  {
    id: 'vsr', cat: 'video', kind: 'vsr', icon: '📺',
    title: '视频超分放大', sub: 'RelayVSR · 逐帧重建 2x/4x',
    desc: '上传短视频（MP4），RelayVSR 扩散模型逐帧超分重建，糊片秒变高清。',
    tags: ['视频超分', '2x/4x', '逐帧重建'],
    models: [
      { v: 'relayvsr_x4_int8_convrot.safetensors', label: 'RelayVSR x4 · 4 倍放大' },
      { v: 'relayvsr_x2_lightx2v_int8_convrot.safetensors', label: 'RelayVSR x2 Light · 2 倍更快' },
    ],
    defaults: {},
    inputs: { video: 1 },
  },
  {
    id: 'h3-video', cat: 'video', kind: 'h3Video', icon: '🎥',
    title: 'H3 视频 · 带音效', sub: 'MiniMax H3 首尾帧生视频',
    desc: '首帧 + 尾帧生成带音频的流畅视频：环境声、配乐随画面自动生成。支持文字动画——提示词里直接写台词和时间轴（如 [0s-2s] 标题浮现）。',
    tags: ['音画同出', '首尾帧', '8 步 Turbo'],
    models: [{ v: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', label: 'H3 FL2VA int8' }],
    ratios: RATIOS_H3V,
    mp: MP_H3V,
    inputs: { image: 2 },
    inputLabels: ['首帧图片', '尾帧图片（可选）'],
    optionalImages: true,
    seconds: [5, 8, 10, 12, 15],
    turbo: true,
    defaults: { seconds: 5, mp: 0.98 },
    promptPlaceholder: '描述画面运动与声音。要生成文字动画时直接写出内容与时间轴，例如：\n[0s-1s] 标题 "HELLO" 带 RGB 分离浮现\nAudio: lo-fi 鼓机与柔和贝斯',
  },
  {
    id: 'h3-t2v', cat: 'video', kind: 'h3T2V', icon: '📽️',
    title: 'MiniMax H3 文生视频', sub: '文字直出 · 音画同出',
    desc: '纯文字生成带音效的视频：环境声、配乐随画面一同生成，无需任何图片。8 步 Turbo 快速出片，提示词里可写台词与时间轴。',
    tags: ['免图片', '音画同出', '8 步 Turbo'],
    models: [{ v: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', label: 'H3 FL2VA int8' }],
    ratios: RATIOS_H3V,
    mp: MP_H3V,
    seconds: [5, 8, 10, 12, 15],
    turbo: true,
    defaults: { seconds: 5, mp: 0.98 },
    promptPlaceholder: '描述画面与声音，例如：雨夜霓虹街道，一只机械猫跃上围墙回头凝视，远处电车驶过\nAudio: 雨声 + 合成器低音',
  },
  {
    id: 'h3-refv', cat: 'video', kind: 'h3RefV', icon: '🪄',
    title: 'MiniMax H3 参考生视频', sub: '多图参考 · 角色一致',
    desc: '最多 9 张参考图 + 3 段参考视频（2~15 秒，音轨自动克隆）+ 3 条参考音色：锁定人物/场景长相与细节，按提示词编导演出，视频音效一次生成。提示词里用「图1」「视频1」称呼对应序号的参考。',
    tags: ['角色一致性', '多图参考', '4 步 Turbo'],
    models: [{ v: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors', label: 'H3 REF2VA int8' }],
    ratios: RATIOS_H3V,
    mp: MP_H3V,
    inputs: { image: 9, video: 3, audio: 3 },
    inputLabels: ['参考图 1（可传视频替代）', '参考图 2', '参考图 3', '参考图 4', '参考图 5', '参考图 6', '参考图 7', '参考图 8', '参考图 9'],
    videoLabels: ['参考视频 1 · 2~15 秒，音轨自动克隆', '参考视频 2（可选）', '参考视频 3（可选）'],
    audioLabels: ['参考音色 1 · 克隆声线（可选）', '参考音色 2（可选）', '参考音色 3（可选）'],
    optionalImages: true,
    refModes: true,
    seconds: [5, 8, 10, 12, 15],
    turbo: true,
    defaults: { seconds: 5, mp: 0.98 },
    promptPlaceholder: '例如：图1 的女孩穿着图2 的外套走在黄昏的天台上，风吹起头发，她回头对镜头微笑，手持跟拍\nAudio: 晚风环境音，轻吉他',
  },
  /* ---------------- 智能识别 ---------------- */
  {
    id: 'describe', cat: 'vision', kind: 'describe', icon: '👁️',
    title: 'AI 看图说话', sub: 'Qwen 视觉大模型 · 中文详述',
    desc: '上传任意图片，本地 Qwen3.5-9B 视觉大模型输出流畅的中文画面描述（也可切 Florence-2 快速英文）。可直接当文生图提示词用。',
    tags: ['中文描述', '视觉大模型', '本地推理'],
    models: [{ v: 'CogFlorence-2.1-Large', label: 'CogFlorence 2.1 Large' }],
    defaults: { task: 'zh_vision' },
    inputs: { image: 1 },
  },
  {
    id: 'tagger', cat: 'vision', kind: 'tagger', icon: '🏷️',
    title: '提示词反推', sub: 'WD14 · 二次元标签提取',
    desc: '把任意图片反推成 SD 可用标签串（1girl, looking at viewer…），一键复制去生图。首次使用需联网下载标签模型。',
    tags: ['标签串输出', '一键复制', '炼丹必备'],
    models: [{ v: 'wd-convnext-tagger-v3', label: 'WD14 ConvNext v3' }],
    defaults: { threshold: 0.35 },
    inputs: { image: 1 },
  },
  /* ---------------- 音乐 · 音频 ---------------- */
  {
    id: 'wan-animate', cat: 'video', kind: 'wanAnimate', icon: '🎭',
    title: 'Wan 动作迁移', sub: '人物图 + 驱动视频',
    desc: '上传一张人物图 + 一段动作视频：让 TA 跳出同样的动作（Wan2.2-Animate，6 步极速，保留原视频音轨，时长可选）。',
    frames: [49, 77, 121], fpsOptions: [16],
    tags: ['动作迁移', '角色替换', '原声保留'],
    models: [{ v: 'Wan2.2/Animate/Wan2_2-Animate-14B_fp8_e4m3fn_scaled_KJ.safetensors', label: 'Wan2.2-Animate fp8' }],
    ratios: [['9:16', 480, 832], ['16:9', 832, 480]],
    defaults: { frames: 77, fps: 16, steps: 6, cfg: 1 },
    inputs: { image: 1, video: 1 },
    inputLabels: ['参考人物图（要出场的角色）', '驱动视频（动作来源）'],
    promptPlaceholder: '可选：补充画面描述，例如：角色在舞台上跳舞，灯光温暖',
  },
  {
    id: 'voice-design', cat: 'audio', kind: 'voiceDesign', icon: '🎙️',
    title: '音色生成', sub: '描述一句话 · 造个音色',
    desc: '用中文自由描述一个音色（性别/年龄/气质/语速/情绪），Qwen3-TTS 凭空造出这个声音并生成试听。造好的音色可在「语音合成」里使用。',
    tags: ['文字造音色', '中文描述', '试听即得'],
    lyrics: true, lyricsLabel: '试听文本 <small style="color:var(--tx3)">用它念出来听效果（≥10 字），留空用默认</small>', lyricsPlaceholder: '例如：嘿，好久不见！你猜我今天在哪儿碰到谁了……',
    promptLabel: '音色描述',
    promptPlaceholder: '例如：年轻女声，音色清亮偏软，语速中等，带一点笑意，吐字清晰；或：沉稳中年男中音，低哑有磁性，解说腔',
  },
  {
    id: 'tts', cat: 'audio', kind: 'tts', icon: '🗣️',
    title: '语音合成', sub: '文本朗读 · 音色库',
    desc: '把文字读成语音。可选 Qwen3-TTS（中文稳）、IndexTTS-2（情绪表现强）、OmniVoice（最快，支持中文方言）。音色来自本机音色库（含「音色生成」保存的音色）。',
    tags: ['中文 TTS', '音色克隆', '方言'],
    models: [
      { v: 'qwen3-base', label: 'Qwen3-TTS · 音色克隆（推荐）' },
      { v: 'indextts2', label: 'IndexTTS-2 · 情绪表现' },
      { v: 'omnivoice', label: 'OmniVoice · 极速/方言' },
    ],
    voices: true,
    promptLabel: '要朗读的文本',
    promptPlaceholder: '输入要合成语音的文字…',
  },
  {
    id: 'music', cat: 'audio', kind: 'music', icon: '🎵',
    title: 'AI 写歌', sub: 'MiniMax Music 3 · 本地生成',
    desc: '风格描述 + 歌词，生成完整歌曲（人声 + 伴奏），支持 [verse] [chorus] [bridge] 段落标记，最长 6 分钟。',
    tags: ['人声歌曲', '作词即唱', '6 分钟'],
    models: [{ v: 'minimax_music3_dit_fp16.safetensors', label: 'Music 3 DiT fp16' }],
    durations: [30, 60, 90, 120, 180, 240, 300, 360],
    lyrics: true,
    promptLabel: '风格描述（caption）',
    promptPlaceholder: '描述曲风 / 乐器 / 氛围 / 人声，如：mandopop, emotional female vocal, piano ballad, 70 bpm…（歌词写到下面歌词框）',
    defaults: { duration: 60 },
  },
  /* ---------------- 3D ---------------- */
  {
    id: 'hunyuan3d', cat: '3d', kind: 'hunyuan3d', icon: '🧊',
    title: '单图变 3D 模型', sub: '混元 Hunyuan3D 3.1',
    desc: '上传一张角色/物体图，生成带贴图的 3D 模型（GLB/OBJ），可直接进游戏引擎或 3D 打印预览。',
    tags: ['GLB 导出', 'PBR 贴图', '游戏资产'],
    models: [{ v: '3.1', label: 'Hunyuan3D 3.1' }, { v: '3.0', label: 'Hunyuan3D 3.0' }],
    defaults: { faceCount: 300000, pbr: true },
    inputs: { image: 1 },
  },
];

const CATS = [
  { id: 't2i', name: '文生图', icon: '✨' },
  { id: 'edit', name: '图像编辑', icon: '🪄' },
  { id: 'upscale', name: '高清放大', icon: '🔍' },
  { id: 'video', name: '视频生成', icon: '🎬' },
  { id: 'audio', name: '音乐 · 音频', icon: '🎵' },
  { id: 'vision', name: '智能识别', icon: '📝' },
  { id: '3d', name: '3D 生成', icon: '🧊' },
];
const featById = Object.fromEntries(FEATURES.map(f => [f.id, f]));

/* ============================================================ 工作流构建器（API 格式） */
function seedIn(params) {
  const fixed = params.seedFixed === true && Number.isFinite(+params.seed);
  return { seed: fixed ? (+params.seed >>> 0) : Math.floor(Math.random() * 2 ** 52) };
}

const BUILD = {
  /* P-H3 Image（Pruna P-Image-OSS，MiniMax H3 底座）：8 步 ManualSigmas 无 CFG；带上传图即编辑模式 */
  ph3(f, p, up) {
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'MiniMaxH3SigmaShift', inputs: { model: ['1', 0], shift_video: 1, shift_audio: 1 } },
      '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'p-h3-image_text_encoder_w4a8.safetensors', type: 'minimax', device: 'default' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'p-h3-image_vae_int8_convrot.safetensors' } },
    };
    let cond = { clip: ['3', 0], prompt: p.prompt || '', width: p.w || 1536, height: p.h || 1536 };
    if (up && up.image) {
      nodes['5'] = { class_type: 'LoadImage', inputs: { image: up.image } };
      let imgRef = ['5', 0];
      if (p.w > 0 && p.h > 0) { nodes['14'] = { class_type: 'ImageResizeKJv2', inputs: { image: ['5', 0], width: p.w, height: p.h, upscale_method: 'lanczos', keep_proportion: 'crop', pad_color: '0, 0, 0', crop_position: 'center', divisible_by: 16, device: 'cpu' } }; imgRef = ['14', 0]; }
      cond = { clip: ['3', 0], vae: ['4', 0], 'images.image_1': imgRef, prompt: 'Edit <Picture 1>. ' + (p.prompt || ''), width: 0, height: 0 };
    }
    nodes['6'] = { class_type: 'PH3ImageConditioning', inputs: cond };
    nodes['7'] = { class_type: 'BasicGuider', inputs: { model: ['2', 0], conditioning: ['6', 0] } };
    nodes['8'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } };
    nodes['9'] = { class_type: 'RandomNoise', inputs: { noise_seed: seedIn(p).seed } };
    nodes['10'] = { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.984753, 0.967905, 0.951688, 0.925372, 0.881923, 0.810083, 0.528718, 0.0' } };
    nodes['11'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['9', 0], guider: ['7', 0], sampler: ['8', 0], sigmas: ['10', 0], latent_image: ['6', 1] } };
    nodes['12'] = { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['4', 0] } };
    nodes['13'] = { class_type: 'SaveImage', inputs: { images: ['12', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* MOSS-Image：CLIPTextEncode + Flux2 latent + 12步 Turbo LoRA（实测图） */
  moss(f, p) {
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3.5_9b_w4a8_gptq.safetensors', type: 'moss_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: p.prompt || '' } },
      '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: p.negative || '' } },
      '7': { class_type: 'EmptyFlux2LatentImage', inputs: { width: p.w || 1024, height: p.h || 1024, batch_size: 1 } },
    };
    let modelRef = ['1', 0];
    const lora = p.lora || (f.loras && f.loras[0] && f.loras[0].v);
    if (lora) { nodes['6'] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: lora, strength_model: 1, model: modelRef } }; modelRef = ['6', 0]; }
    nodes['8'] = { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 12, cfg: p.cfg ?? 1, sampler_name: p.sampler || 'euler', scheduler: p.scheduler || 'simple', denoise: 1, model: modelRef, positive: ['4', 0], negative: ['5', 0], latent_image: ['7', 0] } };
    nodes['9'] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } };
    nodes['10'] = { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* MiniMax H3 图片编辑：ResizeImageMaskNode 对齐 → MiniMaxH3ImageConditioning（实测图） */
  h3Edit(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传一张图片');
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_image_vae_fp16.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
      '8': { class_type: 'MiniMaxH3ImageConditioning', inputs: { clip: ['2', 0], vae: ['3', 0], prompt: p.prompt || '', width: 0, height: 0, 'images.image_1': p.w > 0 && p.h > 0 ? ['13', 0] : ['4', 0] } },
      ...(p.w > 0 && p.h > 0 ? { '13': { class_type: 'ImageResizeKJv2', inputs: { image: ['4', 0], width: p.w, height: p.h, upscale_method: 'lanczos', keep_proportion: 'crop', pad_color: '0, 0, 0', crop_position: 'center', divisible_by: 16, device: 'cpu' } } } : {}),
      '9': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['8', 0] } },
      '10': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: 6, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['8', 0], negative: ['9', 0], latent_image: ['8', 1] } },
      '11': { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['3', 0] } },
      '12': { class_type: 'SaveImage', inputs: { images: ['11', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* Wan2.2-Animate 动作迁移（实测验证图）：参考人物图 + 驱动视频 → 角色视频，原音轨回填 */
  wanAnimate(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传参考人物图');
    if (!up.video) throw httpErr(400, '请先上传驱动视频');
    const w = p.w || 480, h = p.h || 832, mres = Math.min(w, h);
    let len = 4 * Math.floor(((parseInt(p.frames, 10) || 77) - 1) / 4) + 1; len = Math.min(Math.max(len, 17), 121);
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'VHS_LoadVideo', inputs: { video: up.video, force_rate: 16, custom_width: w, custom_height: h, frame_load_cap: len, skip_first_frames: 0, select_every_nth: 1 } },
      '3': { class_type: 'ImageResizeKJv2', inputs: { image: ['1', 0], width: w, height: h, upscale_method: 'lanczos', keep_proportion: 'crop', pad_color: '0, 0, 0', crop_position: 'bottom', divisible_by: 16, device: 'cpu' } },
      '4': { class_type: 'DWPreprocessor', inputs: { image: ['2', 0], detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: mres, bbox_detector: 'yolox_l.torchscript.pt', pose_estimator: 'dw-ll_ucoco_384_bs5.torchscript.pt', scale_stick_for_xinsr_cn: 'disable' } },
      '5': { class_type: 'DWPreprocessor', inputs: { image: ['2', 0], detect_hand: 'disable', detect_body: 'disable', detect_face: 'enable', resolution: mres, bbox_detector: 'yolox_l.torchscript.pt', pose_estimator: 'dw-ll_ucoco_384_bs5.torchscript.pt', scale_stick_for_xinsr_cn: 'disable' } },
      '6': { class_type: 'CLIPLoader', inputs: { clip_name: 'wan2.1/umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan' } },
      '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['6', 0], text: p.prompt || 'The character moves naturally, high quality' } },
      '8': { class_type: 'CLIPTextEncode', inputs: { clip: ['6', 0], text: p.negative || NEG_VIDEO } },
      '9': { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'clip_vision_h.safetensors' } },
      '10': { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['9', 0], image: ['1', 0], crop: 'none' } },
      '11': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '12': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['11', 0], lora_name: 'Wan2.1/lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors', strength_model: 1 } },
      '13': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['12', 0], lora_name: 'Wan2.2/WanAnimate_relight_lora_fp16.safetensors', strength_model: 1 } },
      '14': { class_type: 'ModelSamplingSD3', inputs: { model: ['13', 0], shift: 8 } },
      '15': { class_type: 'VAELoader', inputs: { vae_name: 'Wan_2.1/wan_2.1_vae.safetensors' } },
      '16': { class_type: 'WanAnimateToVideo', inputs: { positive: ['7', 0], negative: ['8', 0], vae: ['15', 0], clip_vision_output: ['10', 0], reference_image: ['3', 0], face_video: ['5', 0], pose_video: ['4', 0], width: w, height: h, length: len, batch_size: 1, continue_motion_max_frames: 5, video_frame_offset: 0 } },
      '17': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: 6, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['14', 0], positive: ['16', 0], negative: ['16', 1], latent_image: ['16', 2] } },
      '18': { class_type: 'TrimVideoLatent', inputs: { samples: ['17', 0], trim_amount: ['16', 3] } },
      '19': { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['15', 0] } },
      '20': { class_type: 'VHS_VideoCombine', inputs: { images: ['19', 0], audio: ['2', 2], frame_rate: 16, loop_count: 0, filename_prefix: `studio/${f.id}`, format: 'video/h264-mp4', pingpong: false, save_output: true } },
    };
  },

  /* Qwen-Image 2.1 多参考生图（实测验证图）：多张参考图 → 一张合成；quick=Turbo 8 步档 */
  qwenMulti(f, p, up) {
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.quick ? 'qwen_image_2.1_turbo_int8_convrot.safetensors' : (p.model || f.models[0].v), weight_dtype: 'default' } },
      '2': { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0], device: 'auto', dtype: 'default' } },
      '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
      '20': { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['3', 0], prompt: p.prompt || '', negative_prompt: p.negative || '', resolution: 1024 } },
      '30': { class_type: 'EmptyLatentImage', inputs: { width: p.w || 1024, height: p.h || 1024, batch_size: p.batch || 1 } },
      '32': { class_type: 'CFGGuider', inputs: { model: ['2', 0], positive: ['20', 0], negative: ['20', 1], cfg: p.quick ? 1 : (p.cfg ?? 3) } },
      '33': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      '34': { class_type: 'RandomNoise', inputs: { noise_seed: seedIn(p).seed } },
    };
    if (!up.image) throw httpErr(400, '请先上传至少一张参考图');
    nodes['10'] = { class_type: 'LoadImage', inputs: { image: up.image } };
    nodes['20'].inputs['images.image_1'] = ['10', 0];
    if (up.image2) { nodes['11'] = { class_type: 'LoadImage', inputs: { image: up.image2 } }; nodes['20'].inputs['images.image_2'] = ['11', 0]; }
    if (up.image3) { nodes['12'] = { class_type: 'LoadImage', inputs: { image: up.image3 } }; nodes['20'].inputs['images.image_3'] = ['12', 0]; }
    if (p.quick) nodes['31'] = { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0' } };
    else nodes['31'] = { class_type: 'BasicScheduler', inputs: { model: ['2', 0], scheduler: 'simple', steps: p.steps || 28, denoise: 1 } };
    nodes['35'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['34', 0], guider: ['32', 0], sampler: ['33', 0], sigmas: ['31', 0], latent_image: ['30', 0] } };
    nodes['36'] = { class_type: 'VAEDecode', inputs: { samples: ['35', 0], vae: ['4', 0] } };
    nodes['37'] = { class_type: 'SaveImage', inputs: { images: ['36', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* SD1.5 / SDXL checkpoint 系 */
  sd(f, p) {
    const nodes = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.model || f.models[0].v } },
    };
    let modelRef = ['1', 0], clipRef = ['1', 1];
    if (f.samplingShift) {
      nodes['10'] = { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: f.samplingShift } };
      modelRef = ['10', 0];
    }
    if (p.lora) {
      nodes['9'] = { class_type: 'LoraLoader', inputs: { lora_name: p.lora, strength_model: p.loraStrength ?? 0.8, strength_clip: p.loraStrength ?? 0.8, model: modelRef, clip: clipRef } };
      modelRef = ['9', 0]; clipRef = ['9', 1];
    }
    nodes['2'] = { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: clipRef } };
    nodes['3'] = { class_type: 'CLIPTextEncode', inputs: { text: p.negative ?? f.defaults.negative, clip: clipRef } };
    nodes['4'] = f.latent === 'sd3'
      ? { class_type: 'EmptySD3LatentImage', inputs: { width: p.w, height: p.h, batch_size: p.batch || 1 } }
      : { class_type: 'EmptyLatentImage', inputs: { width: p.w, height: p.h, batch_size: p.batch || 1 } };
    nodes['5'] = { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps, cfg: p.cfg, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: modelRef, positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } };
    nodes['6'] = { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } };
    nodes['7'] = { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* FLUX.1 dev / fill 系（DualCLIP + guidance） */
  flux(f, p) {
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: 't5xxl_fp8_e4m3fn.safetensors', type: 'flux', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    };
    let modelRef = ['1', 0];
    if (p.lora) {
      nodes['9'] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: p.lora, strength_model: p.loraStrength ?? 1, model: ['1', 0] } };
      modelRef = ['9', 0];
    }
    nodes['4'] = { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['2', 0] } };
    nodes['5'] = { class_type: 'FluxGuidance', inputs: { conditioning: ['4', 0], guidance: p.guidance ?? 3.5 } };
    nodes['6'] = { class_type: 'CLIPTextEncode', inputs: { text: p.negative || '', clip: ['2', 0] } };
    nodes['7'] = { class_type: 'EmptySD3LatentImage', inputs: { width: p.w, height: p.h, batch_size: p.batch || 1 } };
    nodes['8'] = { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps, cfg: p.cfg ?? 1, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: modelRef, positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } };
    nodes['10'] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } };
    nodes['11'] = { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* Qwen-Image 文生图（2.1 用 qwen3vl_8b 编码器，1.x 用 qwen_2.5_vl，按模型配对） */
  qwen(f, p) {
    const m = f.models.find(x => x.v === p.model) || f.models[0];
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: m.clip || 'Qwen/qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: m.vae || 'qwen_image_2.1_vae_bf16.safetensors' } },
      '4': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: p.shift ?? 3.1 } },
    };
    let modelRef = ['4', 0], clipRef = ['2', 0];
    if (p.lora) {
      nodes['9'] = { class_type: 'LoraLoader', inputs: { lora_name: p.lora, strength_model: p.loraStrength ?? 0.9, strength_clip: p.loraStrength ?? 0.9, model: ['4', 0], clip: ['2', 0] } };
      modelRef = ['9', 0]; clipRef = ['9', 1];
    }
    nodes['5'] = { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: clipRef } };
    nodes['6'] = { class_type: 'CLIPTextEncode', inputs: { text: p.negative || '', clip: clipRef } };
    nodes['7'] = { class_type: 'EmptySD3LatentImage', inputs: { width: p.w, height: p.h, batch_size: p.batch || 1 } };
    nodes['8'] = { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps, cfg: p.cfg ?? 1, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: modelRef, positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } };
    nodes['10'] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } };
    nodes['11'] = { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* Qwen-Image-Edit 2509：指令编辑（支持 2-3 图参考） */
  qwenEdit(f, p, up) {
    const model = p.model || f.models[0].v;
    if (/2\.1/.test(model)) {
      /* Qwen-Image 2.1：新一代管线——qwen3vl 视觉编码 + TextEncodeQwenImage21 参考图注入 + CFGGuider/手工 sigma（与 ComfyUI 满血工作流一致） */
      let W = p.w > 0 && p.h > 0 ? Math.round(p.w) : 0, H = W ? Math.round(p.h) : 0;
      if (!W && p.srcDims && p.srcDims.w > 64 && p.srcDims.h > 64) {
        const s = Math.min(1, 1328 / Math.max(p.srcDims.w, p.srcDims.h));
        W = Math.max(256, Math.round(p.srcDims.w * s / 16) * 16);
        H = Math.max(256, Math.round(p.srcDims.h * s / 16) * 16);
      }
      if (!W) { W = 1024; H = 1024; }
      const enc = { clip: ['2', 0], prompt: p.prompt || '', negative_prompt: p.negative || '', resolution: 1024, vae: ['3', 0] };
      const nodes = {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_bf16.safetensors', type: 'qwen_image', device: 'default' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
        '17': { class_type: 'EmptyLatentImage', inputs: { width: W, height: H, batch_size: 1 } },
        '18': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0' } },
        '19': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
        '20': { class_type: 'RandomNoise', inputs: { noise_seed: (Number(p.seed) > 0 ? Number(p.seed) : Math.floor(Math.random() * 1e15)) } },
      };
      if (up.image) { nodes['4'] = { class_type: 'LoadImage', inputs: { image: up.image } }; enc['images.image_1'] = ['4', 0]; }
      if (up.image2) { nodes['14'] = { class_type: 'LoadImage', inputs: { image: up.image2 } }; enc['images.image_2'] = ['14', 0]; }
      if (up.image3) { nodes['15'] = { class_type: 'LoadImage', inputs: { image: up.image3 } }; enc['images.image_3'] = ['15', 0]; }
      nodes['5'] = { class_type: 'TextEncodeQwenImage21', inputs: enc };
      nodes['22'] = { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0], device: 'auto', dtype: 'default' } };
      nodes['21'] = { class_type: 'CFGGuider', inputs: { cfg: p.cfg > 0 ? Math.min(p.cfg, 6) : 3.0, model: ['22', 0], positive: ['5', 0], negative: ['5', 1] } };
      nodes['9'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['20', 0], guider: ['21', 0], sampler: ['19', 0], sigmas: ['18', 0], latent_image: ['17', 0] } };
      nodes['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } };
      nodes['11'] = { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } };
      return nodes;
    }
    if (!up.image) throw httpErr(400, '请先上传一张图片');
    const refInputs = { clip: ['2', 0], prompt: p.prompt || '', vae: ['3', 0], image1: p.w > 0 && p.h > 0 ? ['16', 0] : ['4', 0] };
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'Qwen/qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
    };
    if (up.image2) { nodes['14'] = { class_type: 'LoadImage', inputs: { image: up.image2 } }; refInputs.image2 = ['14', 0]; }
    if (up.image3) { nodes['15'] = { class_type: 'LoadImage', inputs: { image: up.image3 } }; refInputs.image3 = ['15', 0]; }
    nodes['5'] = { class_type: 'TextEncodeQwenImageEditPlus', inputs: refInputs };
    nodes['6'] = { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['2', 0], prompt: p.negative || '' } };
    if (p.w > 0 && p.h > 0) nodes['16'] = { class_type: 'ImageResizeKJv2', inputs: { image: ['4', 0], width: p.w, height: p.h, upscale_method: 'lanczos', keep_proportion: 'crop', pad_color: '0, 0, 0', crop_position: 'center', divisible_by: 16, device: 'cpu' } };
    nodes['7'] = { class_type: 'VAEEncode', inputs: { pixels: p.w > 0 && p.h > 0 ? ['16', 0] : ['4', 0], vae: ['3', 0] } };
    nodes['8'] = { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3 } };
    let modelRef = ['8', 0];
    if (p.quick) { // Lightning 4 步加速 LoRA
      nodes['12'] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: f.quickLora, strength_model: 1, model: modelRef } };
      modelRef = ['12', 0];
    }
    nodes['9'] = { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.quick ? (p.steps > 8 ? 4 : p.steps) : p.steps, cfg: p.quick ? 1 : p.cfg, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: modelRef, positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } };
    nodes['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } };
    nodes['11'] = { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* FLUX Fill：蒙版局部重绘（官方参数 guidance=30, cfg=1, euler/normal） */
  fluxFill(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传一张图片');
    if (!up.mask) throw httpErr(400, '请先涂抹需要重绘的区域');
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: 't5xxl_fp8_e4m3fn.safetensors', type: 'flux', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
      '13': { class_type: 'LoadImage', inputs: { image: up.mask } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['2', 0] } },
      '6': { class_type: 'FluxGuidance', inputs: { conditioning: ['5', 0], guidance: p.guidance ?? 30 } },
      '7': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
      '8': { class_type: 'InpaintModelConditioning', inputs: { positive: ['6', 0], negative: ['7', 0], vae: ['3', 0], pixels: ['4', 0], mask: ['13', 1], noise_mask: true } },
      '9': { class_type: 'VAEEncode', inputs: { pixels: ['4', 0], vae: ['3', 0] } },
      '10': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps, cfg: 1, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['1', 0], positive: ['8', 0], negative: ['8', 1], latent_image: ['9', 0] } },
      '11': { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['3', 0] } },
      '12': { class_type: 'SaveImage', inputs: { images: ['11', 0], filename_prefix: `studio/${f.id}` } },
    };
    return nodes;
  },

  /* 超分放大 */
  upscale(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传一张图片');
    const s = p.scale || 2;
    const outW = p.outW || (p.srcW ? Math.round(p.srcW * s / 2) * 2 : 0);
    const outH = p.outH || (p.srcH ? Math.round(p.srcH * s / 2) * 2 : 0);
    const scaleNode = outW && outH
      ? { class_type: 'ImageScale', inputs: { image: ['3', 0], upscale_method: 'lanczos', width: outW, height: outH, crop: 'disabled' } }
      : { class_type: 'ImageScaleBy', inputs: { image: ['3', 0], upscale_method: 'lanczos', scale_by: s / (((String(p.model || f.models[0].v)).match(/(?:4x|x4)/i) || /(?:1x)/.test(String(p.model || f.models[0].v))) ? (/1x/.test(String(p.model || f.models[0].v)) ? 1 : 4) : 4) } };
    const nodes = {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'UpscaleModelLoader', inputs: { model_name: p.model || f.models[0].v } },
      '3': { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } },
      '4': scaleNode,
      '5': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: `studio/${f.id}` } },
    };
    return nodes;
  },

  /* Wan2.2 文生视频（Rapid AIO 单模型） */
  wanT2V(f, p) {
    const nodes = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.model || f.models[0].v } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: p.negative ?? f.defaults.negative, clip: ['1', 1] } },
      '4': { class_type: 'EmptyHunyuanLatentVideo', inputs: { width: p.w || 832, height: p.h || 480, length: p.frames || 49, batch_size: 1 } },
      '5': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 6, cfg: p.cfg ?? 1, sampler_name: p.sampler || 'euler', scheduler: p.scheduler || 'simple', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'CreateVideo', inputs: { images: ['6', 0], fps: p.fps || 16 } },
      '8': { class_type: 'SaveVideo', inputs: { video: ['7', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
    return nodes;
  },

  /* Wan2.2 图生视频 */
  wanI2V(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传一张图片作为首帧');
    const nodes = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.model || f.models[0].v } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: p.negative ?? f.defaults.negative, clip: ['1', 1] } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
      '5': { class_type: 'WanImageToVideo', inputs: { positive: ['2', 0], negative: ['3', 0], vae: ['1', 2], width: p.w || 832, height: p.h || 480, length: p.frames || 49, batch_size: 1, start_image: ['4', 0] } },
      '6': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 6, cfg: p.cfg ?? 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['5', 0], negative: ['5', 1], latent_image: ['5', 2] } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
      '8': { class_type: 'CreateVideo', inputs: { images: ['7', 0], fps: p.fps || 16 } },
      '9': { class_type: 'SaveVideo', inputs: { video: ['8', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
    return nodes;
  },

  /* MiniMax H3 文生图（原生 6 步 turbo，2048² 面积基准，latent 由条件节点直出） */
  h3Image(f, p, up) {
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'minimax_h3_image_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_image_vae_fp16.safetensors' } },
      '5': { class_type: 'MiniMaxH3ImageConditioning', inputs: { clip: ['2', 0], prompt: p.prompt || '', width: p.w || 2048, height: p.h || 2048, vae: ['3', 0] } },
      '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
      '7': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 6, cfg: p.cfg ?? 1, sampler_name: p.sampler || 'euler', scheduler: p.scheduler || 'simple', denoise: 1, model: ['1', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['5', 1] } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* 肖像大师 Portrait Master：捏脸参数 → 正/负提示词串 → SDXL */
  portrait(f, p, up) {
    const pm = (k, d) => p[k] ?? d;
    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.model || 'SDXL/xxmix9realisticsdxl_v10.safetensors' } },
      '2': { class_type: 'PortraitMaster_中文版', inputs: {
        '镜头类型': pm('shot', '肖像'), '镜头权重': 1.45, '性别': pm('gender', '女性'), '年龄': Math.min(90, Math.max(18, +pm('age', 25) || 25)),
        '国籍_1': '中国人', '国籍_2': '-', '国籍混合': 0.5, '体型': '正常', '体型权重': 0.88, '姿势': '-',
        '眼睛颜色': '棕色', '面部表情': pm('expr', '-'), '面部表情权重': 1.6, '脸型': '椭圆形', '脸型权重': 0.78, '面部对称性': 0.2,
        '发型': pm('hair', '-'), '头发颜色': pm('hairColor', '-'), '头发蓬松度': 0.67, '胡子': '-',
        '皮肤细节': 0.53, '皮肤毛孔': 0.36, '酒窝': 0.44, '皱纹': 0, '雀斑': 0, '痣': 0, '皮肤瑕疵': 0, '痘痘': 0, '小麦色肤色': 0.2,
        '眼睛细节': 1.16, '虹膜细节': 1.17, '圆形虹膜': 1.2, '圆形瞳孔': 1.16,
        '灯光类型': pm('light', '摄影棚灯光'), '灯光方向': '从左侧', '灯光权重': 1.17, '提高照片真实感': 'enable',
        '起始提示词': p.prompt || '', '补充提示词': '', '结束提示词': '', '负面提示词': p.negative || '',
      } },
      '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: ['2', 0] } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: ['2', 1] } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: p.w || 1024, height: p.h || 1024, batch_size: p.batch || 1 } },
      '6': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 20, cfg: p.cfg ?? 8, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0] } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* MiniMax H3 首尾帧生视频（带音频轨；帧数对齐 17k+5 网格 @24fps） */
  h3Video(f, p, up) {
    if (!up.image) throw httpErr(400, '请上传首帧图片');
    const sec = Math.min(15, Math.max(5, Math.round(+p.seconds || 5)));
    const x = Math.max(5, Math.round(sec * 24));
    const length = x + ((5 - (x % 17)) + 17) % 17;
    const accel = p.accel || (p.turbo === false ? 'off' : 'turbo');
    const turbo = accel !== 'off';
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' } },
      '5': { class_type: 'LoadImage', inputs: { image: up.image } },
      '7': { class_type: 'MiniMaxH3ImageToVideo', inputs: { clip: ['2', 0], vae: ['3', 0], prompt: p.prompt || '', width: p.w || 1344, height: p.h || 768, length, first_frame: ['5', 0] } },
      '8': { class_type: 'BasicGuider', inputs: { model: ['1', 0], conditioning: ['7', 0] } },
      '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
      '10': { class_type: 'BasicScheduler', inputs: { model: ['1', 0], scheduler: 'simple', steps: accel === 'off' ? 20 : 8, denoise: 1 } },
      '11': { class_type: 'RandomNoise', inputs: { noise_seed: seedIn(p).seed } },
      '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['11', 0], guider: ['8', 0], sampler: ['9', 0], sigmas: ['10', 0], latent_image: ['7', 1] } },
      '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
      '14': { class_type: 'VAEDecodeAudio', inputs: { samples: ['12', 0], vae: ['4', 0] } },
      '15': { class_type: 'CreateVideo', inputs: { images: ['13', 0], fps: 24, audio: ['14', 0] } },
      '16': { class_type: 'SaveVideo', inputs: { video: ['15', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
    if (accel !== 'off') {
      wf['17'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: accel === 'pika' ? 'pika_h3_flex_fl2va_v1_bf16.safetensors' : 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength_model: 1 } };
      let mref = ['17', 0];
      if (accel === 'pika') { wf['18'] = { class_type: 'ModelAttentionBackend', inputs: { model: ['17', 0], attention: 'comfy kitchen attention' } }; mref = ['18', 0]; }
      wf['8'].inputs.model = mref;
      wf['10'].inputs.model = mref;
    }
    if (up.image2) {
      wf['6'] = { class_type: 'LoadImage', inputs: { image: up.image2 } };
      wf['7'].inputs.last_frame = ['6', 0];
    }
    return wf;
  },

  /* MiniMax H3 文生视频：FL2V 子图去掉首帧即纯文生视频（模型原生支持） */
  h3T2V(f, p) {
    const sec = Math.min(15, Math.max(5, Math.round(+p.seconds || 5)));
    const x = Math.max(5, Math.round(sec * 24));
    const length = x + ((5 - (x % 17)) + 17) % 17;
    const accel = p.accel || (p.turbo === false ? 'off' : 'turbo');
    const turbo = accel !== 'off';
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' } },
      '7': { class_type: 'MiniMaxH3ImageToVideo', inputs: { clip: ['2', 0], vae: ['3', 0], prompt: p.prompt || '', width: p.w || 1344, height: p.h || 768, length } },
      '8': { class_type: 'BasicGuider', inputs: { model: ['1', 0], conditioning: ['7', 0] } },
      '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
      '10': { class_type: 'BasicScheduler', inputs: { model: ['1', 0], scheduler: 'simple', steps: accel === 'off' ? 20 : 8, denoise: 1 } },
      '11': { class_type: 'RandomNoise', inputs: { noise_seed: seedIn(p).seed } },
      '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['11', 0], guider: ['8', 0], sampler: ['9', 0], sigmas: ['10', 0], latent_image: ['7', 1] } },
      '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
      '14': { class_type: 'VAEDecodeAudio', inputs: { samples: ['12', 0], vae: ['4', 0] } },
      '15': { class_type: 'CreateVideo', inputs: { images: ['13', 0], fps: 24, audio: ['14', 0] } },
      '16': { class_type: 'SaveVideo', inputs: { video: ['15', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
    if (accel !== 'off') {
      wf['17'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: accel === 'pika' ? 'pika_h3_flex_fl2va_v1_bf16.safetensors' : 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength_model: 1 } };
      let mref = ['17', 0];
      if (accel === 'pika') { wf['18'] = { class_type: 'ModelAttentionBackend', inputs: { model: ['17', 0], attention: 'comfy kitchen attention' } }; mref = ['18', 0]; }
      wf['8'].inputs.model = mref;
      wf['10'].inputs.model = mref;
    }
    return wf;
  },

  /* MiniMax H3 参考生视频：多图 autogrow 容器锁定角色/物体一致性 + 参考音色克隆，音画同出 */
  h3RefV(f, p, up) {
    const imgs = [];
    for (let i = 1; i <= 9; i++) { const v = i === 1 ? up.image : up['image' + i]; if (v) imgs.push(v); }
    const vids = ['video', 'video2', 'video3'].map(k => up[k]).filter(Boolean);
    if (!imgs.length && !vids.length) throw httpErr(400, '请至少上传一张参考图或参考视频');
    const auds = ['audio', 'audio2', 'audio3'].map(k => up[k]).filter(Boolean);
    const sec = Math.min(15, Math.max(5, Math.round(+p.seconds || 5)));
    const x = Math.max(5, Math.round(sec * 24));
    const length = x + ((5 - (x % 17)) + 17) % 17;
    const accel = p.accel || (p.turbo === false ? 'off' : 'turbo');
    const turbo = accel !== 'off';
    const refImages = {};
    const refAudios = {};
    const refVideos = {};
    const refVideoAudios = {};
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'minimax_h3_ref2va_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' } },
      '50': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {
        clip: ['2', 0], vae: ['3', 0], audio_vae: ['4', 0],
        ref_images: refImages, ref_videos: refVideos, ref_video_audios: refVideoAudios, ref_audios: refAudios,
        prompt: p.prompt || '', width: p.w || 1344, height: p.h || 768, length,
        ref_image_size: p.refSize === 'max' ? 'max' : 'match',
      } },
      '51': { class_type: 'BasicGuider', inputs: { model: ['1', 0], conditioning: ['50', 0] } },
      '52': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
      '53': { class_type: 'BasicScheduler', inputs: { model: ['1', 0], scheduler: 'simple', steps: accel === 'off' ? 20 : (accel === 'turbo' ? 4 : 8), denoise: 1 } },
      '54': { class_type: 'RandomNoise', inputs: { noise_seed: seedIn(p).seed } },
      '55': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['54', 0], guider: ['51', 0], sampler: ['52', 0], sigmas: ['53', 0], latent_image: ['50', 1] } },
      '56': { class_type: 'VAEDecode', inputs: { samples: ['55', 0], vae: ['3', 0] } },
      '57': { class_type: 'VAEDecodeAudio', inputs: { samples: ['55', 0], vae: ['4', 0] } },
      '58': { class_type: 'CreateVideo', inputs: { images: ['56', 0], fps: 24, audio: ['57', 0] } },
      '59': { class_type: 'SaveVideo', inputs: { video: ['58', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
    imgs.forEach((name, i) => {
      wf[String(5 + i)] = { class_type: 'LoadImage', inputs: { image: name } };
      refImages['ref_image_' + i] = [String(5 + i), 0];
    });
    auds.forEach((name, i) => {
      wf[String(40 + i)] = { class_type: 'LoadAudio', inputs: { audio: name } };
      refAudios['ref_audio_' + i] = [String(40 + i), 0];
    });
    vids.forEach((name, i) => {
      wf[String(70 + i)] = { class_type: 'VHS_LoadVideo', inputs: { video: name, force_rate: 24, custom_width: 0, custom_height: 0, frame_load_cap: 0, skip_first_frames: 0, select_every_nth: 0 } };
      refVideos['ref_video_' + i] = [String(70 + i), 0];
      refVideoAudios['ref_video_audio_' + i] = [String(70 + i), 2];
    });
    if (accel !== 'off') {
      wf['60'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: accel === 'pika' ? 'pika_h3_flex_ref2va_v1_bf16.safetensors' : 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors', strength_model: 1 } };
      let mref = ['60', 0];
      if (accel === 'pika') { wf['61'] = { class_type: 'ModelAttentionBackend', inputs: { model: ['60', 0], attention: 'comfy kitchen attention' } }; mref = ['61', 0]; }
      wf['51'].inputs.model = mref;
      wf['53'].inputs.model = mref;
    }
    return wf;
  },

  /* Qwen3-TTS 音色设计：文字描述 → 新音色 + 试听音频（实测图） */
  voiceDesign(f, p) {
    const preview = ((p.lyrics || '') + '').trim() || '你好，这是一段根据你的描述实时生成的试听语音。';
    return {
      '1': { class_type: 'Qwen3TTSEngineNode', inputs: { model_variant: 'Voice Design - 1.7B VoiceDesign', device: 'auto', voice_preset: 'None (Zero-shot / Custom)', language: 'Chinese', instruct: '', top_k: 50, top_p: 1.0, temperature: 0.9, repetition_penalty: 1.05, max_new_tokens: 2048, runtime_mode: '⚠️ Shared Runtime' } },
      '2': { class_type: 'UnifiedVoiceDesignerNode', inputs: { TTS_engine: ['1', 0], reference_text: preview, seed: seedIn(p).seed, voice_instruction: p.prompt || '' } },
      '3': { class_type: 'SaveAudio', inputs: { audio: ['2', 1], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* 统一 TTS：Qwen3-TTS Base 克隆 / IndexTTS-2 / OmniVoice，音色来自 models/voices 音色库 */
  tts(f, p) {
    const text = ((p.prompt || '') + '').trim();
    if (!text) throw httpErr(400, '请输入要合成的文本');
    const engine = p.model || 'qwen3-base';
    const voice = ((p.voice || '') + '').trim() || 'none';
    const nodes = {};
    if (engine === 'indextts2') {
      nodes['1'] = { class_type: 'IndexTTSEngineNode', inputs: { model_path: 'local:IndexTTS-2', device: 'auto', emotion_alpha: 1.0, use_random: false, max_text_tokens_per_segment: 120, interval_silence: 200, temperature: 0.8, top_p: 0.8, top_k: 30, do_sample: true, length_penalty: 0.0, num_beams: 3, repetition_penalty: 10.0, max_mel_tokens: 1500, use_fp16: true, use_deepspeed: false } };
    } else if (engine === 'omnivoice') {
      nodes['1'] = { class_type: 'OmniVoiceEngineNode', inputs: { model_variant: 'OmniVoice', device: 'auto', language: 'Chinese', num_step: 32, guidance_scale: 2.0, t_shift: 0.1, speed: 1.0, duration: 0.0 } };
    } else {
      nodes['1'] = { class_type: 'Qwen3TTSEngineNode', inputs: { model_variant: 'TTS - Base 1.7B (Voice Clone)', device: 'auto', voice_preset: 'None (Zero-shot / Custom)', language: 'Chinese', instruct: '', top_k: 50, top_p: 1.0, temperature: 0.9, repetition_penalty: 1.05, max_new_tokens: 2048, runtime_mode: '⚠️ Shared Runtime' } };
    }
    nodes['2'] = { class_type: 'UnifiedTTSTextNode', inputs: { TTS_engine: ['1', 0], text, narrator_voice: voice, seed: seedIn(p).seed } };
    nodes['3'] = { class_type: 'SaveAudio', inputs: { audio: ['2', 0], filename_prefix: `studio/${f.id}` } };
    return nodes;
  },

  /* MiniMax Music 3 文生音乐（latent 时长取编码器的 seconds 输出） */
  music(f, p, up) {
    const caption = (p.prompt || '').trim(), lyrics = (p.lyrics || '').trim();
    if (!caption && !lyrics) throw httpErr(400, '请至少填写风格描述或歌词');
    const s = seedIn(p).seed;
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'minimax_music3_dit_fp16.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'minimax_music3_text_encoder_pruned_int8_convrot.safetensors', type: 'minimax', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_music3_dav.safetensors' } },
      '4': { class_type: 'MiniMaxMusic3TextEncode', inputs: { clip: ['2', 0], caption, lyrics, seed: s, max_duration: Math.min(360, Math.max(5, +p.duration || 60)), cfg_scale: 1.5, top_k: 50 } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '6': { class_type: 'EmptyMiniMaxMusic3LatentAudio', inputs: { seconds: ['4', 1], batch_size: 1 } },
      '7': { class_type: 'KSampler', inputs: { seed: s, steps: 30, cfg: 1.7, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0] } },
      '8': { class_type: 'VAEDecodeAudio', inputs: { samples: ['7', 0], vae: ['3', 0] } },
      '9': { class_type: 'SaveAudio', inputs: { audio: ['8', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* 一键抠图 BiRefNet（RemoveBackground 输出的是「白=背景」蒙版，需 InvertMask 反转后合成透明通道） */
  bgcut(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: 'birefnet.safetensors' } },
      '3': { class_type: 'RemoveBackground', inputs: { bg_removal_model: ['2', 0], image: ['1', 0] } },
      '6': { class_type: 'InvertMask', inputs: { mask: ['3', 0] } },
      '4': { class_type: 'JoinImageWithAlpha', inputs: { image: ['1', 0], alpha: ['6', 0] } },
      '5': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* AI 扩图：ImagePadForOutpaintTargetSize + FLUX Fill */
  outpaint(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    const pct = p.expand || 50;
    const srcW = p.srcW || 1024, srcH = p.srcH || 1024;
    const tw = Math.round(srcW * (1 + pct / 100) / 8) * 8;
    const th = Math.round(srcH * (1 + pct / 100) / 8) * 8;
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'ImagePadForOutpaintTargetSize', inputs: { image: ['1', 0], target_width: tw, target_height: th, feathering: 40, upscale_method: 'lanczos' } },
      '3': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '4': { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: 't5xxl_fp8_e4m3fn.safetensors', type: 'flux', device: 'default' } },
      '5': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || 'seamless extension of the scene, natural continuation, high quality', clip: ['4', 0] } },
      '7': { class_type: 'FluxGuidance', inputs: { conditioning: ['6', 0], guidance: p.guidance ?? 30 } },
      '8': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['6', 0] } },
      '9': { class_type: 'InpaintModelConditioning', inputs: { positive: ['7', 0], negative: ['8', 0], vae: ['5', 0], pixels: ['2', 0], mask: ['2', 1], noise_mask: true } },
      '10': { class_type: 'VAEEncode', inputs: { pixels: ['2', 0], vae: ['5', 0] } },
      '11': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 20, cfg: 1, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['3', 0], positive: ['9', 0], negative: ['9', 1], latent_image: ['10', 0] } },
      '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['5', 0] } },
      '13': { class_type: 'SaveImage', inputs: { images: ['12', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* 虚拟试穿：Qwen-Edit + tryon LoRA + 双图 */
  tryon(f, p, up) {
    if (!up.image) throw httpErr(400, '请上传人物照片');
    if (!up.image2) throw httpErr(400, '请上传服装图片');
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'Qwen/qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
      '13': { class_type: 'LoadImage', inputs: { image: up.image2 } },
      '5': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['2', 0], prompt: p.prompt || '让图1中的人物穿上图2展示的衣服，保持人物的姿势、面部特征和背景完全不变，衣服自然贴合，真实光影', vae: ['3', 0], image1: ['4', 0], image2: ['13', 0] } },
      '6': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['2', 0], prompt: p.negative || '' } },
      '7': { class_type: 'VAEEncode', inputs: { pixels: ['4', 0], vae: ['3', 0] } },
      '8': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3 } },
      '12': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['8', 0], lora_name: f.loras[0].v, strength_model: p.loraStrength ?? 1 } },
      '9': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 20, cfg: p.cfg ?? 4, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['12', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } },
      '10': { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } },
    };
    return nodes;
  },

  /* SVD 图生视频 */
  svd(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.model || 'SVD/svd_xt.safetensors' } },
      '2': { class_type: 'LoadImage', inputs: { image: up.image } },
      '8': { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors' } },
      '3': { class_type: 'SVD_img2vid_Conditioning', inputs: { clip_vision: ['8', 0], init_image: ['2', 0], vae: ['1', 2], width: p.w || 1024, height: p.h || 576, video_frames: p.videoFrames || 20, motion_bucket_id: p.motionBucket ?? 100, fps: 6, augmentation_level: 0 } },
      '4': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 25, cfg: p.cfg ?? 2.5, sampler_name: p.sampler || 'dpmpp_2m', scheduler: p.scheduler || 'karras', denoise: 1, model: ['1', 0], positive: ['3', 0], negative: ['3', 1], latent_image: ['3', 2] } },
      '5': { class_type: 'VAEDecode', inputs: { samples: ['4', 0], vae: ['1', 2] } },
      '6': { class_type: 'CreateVideo', inputs: { images: ['5', 0], fps: 6 } },
      '7': { class_type: 'SaveVideo', inputs: { video: ['6', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
  },

  /* Wan 首尾帧视频 */
  flf2v(f, p, up) {
    if (!up.image) throw httpErr(400, '请上传起始帧');
    if (!up.image2) throw httpErr(400, '请上传结束帧');
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['2', 0] } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: p.negative ?? f.defaults.negative, clip: ['2', 0] } },
      '6': { class_type: 'LoadImage', inputs: { image: up.image } },
      '7': { class_type: 'LoadImage', inputs: { image: up.image2 } },
      '8': { class_type: 'WanFirstLastFrameToVideo', inputs: { positive: ['4', 0], negative: ['5', 0], vae: ['3', 0], width: p.w || 832, height: p.h || 480, length: p.frames || 49, batch_size: 1, start_image: ['6', 0], end_image: ['7', 0] } },
      '9': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 30, cfg: p.cfg ?? 5, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['8', 0], negative: ['8', 1], latent_image: ['8', 2] } },
      '10': { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'CreateVideo', inputs: { images: ['10', 0], fps: p.fps || 16 } },
      '12': { class_type: 'SaveVideo', inputs: { video: ['11', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
  },

  /* 图生文：Florence-2 */
  describe(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    const task = p.task || 'zh_vision';
    if (task === 'zh_vision') {
      // Goohaitools 反推模式：图像 + 空用户提示词 → 输出语言锁定中文的流畅段落描述
      p.model = 'Qwen3.5-9B-VL (GGUF)';
      return {
        '1': { class_type: 'LoadImage', inputs: { image: up.image } },
        '2': { class_type: 'QwenImagePromptOptimizer', inputs: {
          '用户提示词': '',
          '文生图模型': p.llm || 'Qwen3.5-9B-Q4_K_M.gguf',
          '图生图模型': p.llm || 'Qwen3.5-9B-Q4_K_M.gguf',
          '视觉模型': p.mmproj || 'mmproj-BF16.gguf',
          '输出语言': '中文',
          '透明背景': false,
          '种子值': seedIn(p).seed % 4294967295,
          '种子模式': '固定',
          '卸载模型': '自动',
          '图像_01': ['1', 0],
        } },
        '3': { class_type: 'ShowText|pysssss', inputs: { text: ['2', 0] } },
      };
    }
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'Florence2ModelLoader', inputs: { model: p.model || 'CogFlorence-2.1-Large', precision: 'fp16' } },
      '3': { class_type: 'Florence2Run', inputs: { image: ['1', 0], florence2_model: ['2', 0], text_input: '', task, fill_mask: false, keep_model_loaded: true } },
      '4': { class_type: 'ShowText|pysssss', inputs: { text: ['3', 2] } },
    };
  },

  /* 提示词反推：WD14 */
  tagger(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'WD14Tagger|pysssss', inputs: { image: ['1', 0], model: p.model || 'wd-convnext-tagger-v3', threshold: p.threshold ?? 0.35, character_threshold: 0.45, replace_underscore: true, trailing_comma: false, exclude_tags: 'bad anatomy, bad hands, error' } },
    };
  },

  /* 单图生 3D：Hunyuan3D */
  hunyuan3d(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'TencentImageToModelNode', inputs: { model: p.model || '3.1', image: ['1', 0], face_count: p.faceCount || 300000, generate_type: 'Normal', pbr: p.pbr !== false, seed: seedIn(p).seed % 2147483647 } },
      '3': { class_type: 'SaveGLB', inputs: { mesh: ['2', 1], filename_prefix: `studio/3d/${f.id}` } },
      '4': { class_type: 'SaveImage', inputs: { images: ['2', 3], filename_prefix: 'studio/3d_tex' } },
    };
  },

  /* Z-Image Turbo 极速文生图 */
  zimage(f, p) {
    const nodes = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'z_image_turbo_bf16.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'lumina2', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '4': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: p.shift ?? 3 } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['2', 0] } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: p.negative || '', clip: ['2', 0] } },
      '7': { class_type: 'EmptySD3LatentImage', inputs: { width: p.w, height: p.h, batch_size: p.batch || 1 } },
      '8': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 8, cfg: p.cfg ?? 1, sampler_name: p.sampler || 'res_multistep', scheduler: 'simple', denoise: 1, model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } },
      '10': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
      '11': { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: `studio/${f.id}` } },
    };
    return nodes;
  },

  /* ControlNet：FLUX Krea + Union Pro 2.0 + 预处理器 */
  controlnet(f, p, up) {
    if (!up.image) throw httpErr(400, '请上传控制参考图');
    const CTLS = {
      openpose: { node: 'OpenposePreprocessor', extra: { detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: 1024 } },
      canny: { node: 'CannyEdgePreprocessor', extra: { low_threshold: 50, high_threshold: 150, resolution: 1024 } },
      depth: { node: 'DepthAnythingV2Preprocessor', extra: { ckpt_name: 'depth_anything_v2_vitl.pth', resolution: 1024 } },
      lineart: { node: 'LineartStandardPreprocessor', extra: { resolution: 1024 } },
    };
    const ctl = CTLS[p.controlType] || CTLS.openpose;
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: p.model || f.models[0].v, weight_dtype: 'default' } },
      '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: 't5xxl_fp8_e4m3fn.safetensors', type: 'flux', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: up.image } },
      '5': { class_type: ctl.node, inputs: { image: ['4', 0], ...ctl.extra } },
      '6': { class_type: 'ControlNetLoader', inputs: { control_net_name: 'Flux/FLUX.1-dev-ControlNet-Union-Pro-2.0-fp8.safetensors' } },
      '7': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt || '', clip: ['2', 0] } },
      '8': { class_type: 'FluxGuidance', inputs: { conditioning: ['7', 0], guidance: p.guidance ?? 3.5 } },
      '9': { class_type: 'CLIPTextEncode', inputs: { text: p.negative || '', clip: ['2', 0] } },
      '10': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['8', 0], negative: ['9', 0], control_net: ['6', 0], image: ['5', 0], strength: p.strength ?? 0.8, start_percent: 0, end_percent: p.ctrlEnd ?? 0.6 } },
      '11': { class_type: 'EmptySD3LatentImage', inputs: { width: p.w, height: p.h, batch_size: 1 } },
      '12': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: p.steps || 25, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['10', 0], negative: ['10', 1], latent_image: ['11', 0] } },
      '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
      '14': { class_type: 'SaveImage', inputs: { images: ['13', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* SeedVR2 扩散超分 */
  seedvr2(f, p, up) {
    if (!up.image) throw httpErr(400, '请先上传图片');
    return {
      '1': { class_type: 'LoadImage', inputs: { image: up.image } },
      '2': { class_type: 'UNETLoader', inputs: { unet_name: p.model || 'seedvr2_7b_int8_convrot.safetensors', weight_dtype: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'seedvr2_ema_vae_fp16.safetensors' } },
      '4': { class_type: 'SeedVR2Preprocess', inputs: { resized_images: ['1', 0] } },
      '5': { class_type: 'VAEEncodeTiled', inputs: { pixels: ['4', 0], vae: ['3', 0], tile_size: 512, overlap: 128, temporal_size: 4096, temporal_overlap: 8 } },
      '6': { class_type: 'SeedVR2Conditioning', inputs: { model: ['2', 0], vae_conditioning: ['5', 0] } },
      '7': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: 1, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['2', 0], positive: ['6', 0], negative: ['6', 1], latent_image: ['5', 0] } },
      '8': { class_type: 'VAEDecodeTiled', inputs: { samples: ['7', 0], vae: ['3', 0], tile_size: 512, overlap: 128, temporal_size: 4096, temporal_overlap: 8 } },
      '9': { class_type: 'SeedVR2PostProcessing', inputs: { images: ['8', 0], original_resized_images: ['4', 0], color_correction_method: 'none' } },
      '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: `studio/${f.id}` } },
    };
  },

  /* RelayVSR 视频超分 */
  vsr(f, p, up) {
    if (!up.video) throw httpErr(400, '请先上传视频');
    const m = p.model || 'relayvsr_x4_int8_convrot.safetensors';
    const vae = m.includes('x2') ? 'relayvsr_flash_vae_x2_fp32.safetensors' : 'relayvsr_flash_vae_x4_fp32.safetensors';
    return {
      '1': { class_type: 'LoadVideo', inputs: { file: up.video } },
      '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
      '3': { class_type: 'UNETLoader', inputs: { unet_name: m, weight_dtype: 'default' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: vae } },
      '5': { class_type: 'RelayVSRConditioning', inputs: { model: ['3', 0], images: ['2', 0] } },
      '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
      '7': { class_type: 'KSampler', inputs: { ...seedIn(p), steps: 1, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['3', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['5', 1] } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['4', 0] } },
      '9': { class_type: 'CreateVideo', inputs: { images: ['8', 0], fps: ['2', 2] } },
      '10': { class_type: 'SaveVideo', inputs: { video: ['9', 0], filename_prefix: `studio/${f.id}`, format: 'auto' } },
    };
  },
};

function httpErr(code, msg) { const e = new Error(msg); e.statusCode = code; return e; }

/* ============================================================ ComfyUI 上传 */
async function uploadToComfy(name, b64) {
  const buf = Buffer.from(b64, 'base64');
  const ext = (name.match(/\.(\w+)$/) || [, 'png'])[1].toLowerCase();
  const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac', opus: 'audio/opus' }[ext] || 'image/png';
  const fd = new FormData();
  fd.append('image', new Blob([buf], { type: mime }), name.replace(/[^\w.\-]+/g, '_'));
  fd.append('overwrite', 'false');
  const res = await fetch(`${COMFY}/upload/image`, { method: 'POST', body: fd, signal: AbortSignal.timeout(120000) });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || !j.name) throw httpErr(502, `ComfyUI 上传失败: ${JSON.stringify(j || res.status)}`);
  return j.name;
}

/* ============================================================ 画布跨节点引用：输出图 → 重新登记进 input */
const refCache = new Map(); // subfolder/name -> input 文件名
async function resolveRef(ref) {
  if (!ref || !ref.name) throw httpErr(400, '画布引用无效');
  if (ref.type === 'input') return ref.name;
  const key = (ref.subfolder || '') + '/' + ref.name;
  if (refCache.has(key)) return refCache.get(key);
  if (refCache.size > 400) refCache.clear();
  const qs = new URLSearchParams({ filename: ref.name, subfolder: ref.subfolder || '', type: ref.type || 'output' });
  const r = await fetch(`${COMFY}/view?${qs}`, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw httpErr(400, `画布引用的文件不存在于 ComfyUI: ${ref.name}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const ext = (ref.name.match(/\.\w+$/) || ['.png'])[0].toLowerCase();
  let h = 5381; for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  const nm = await uploadToComfy(`cnv_${h.toString(36)}${ext}`, buf.toString('base64'));
  refCache.set(key, nm);
  return nm;
}

/* ============================================================ WebSocket 进度跟踪 */
const prog = new Map();      // promptId -> {value,max,node,ts}
const jobState = new Map();  // promptId -> {done, error, results}
/* ---------------- 功能体检：对照 ComfyUI 的节点与模型枚举，判断每个功能是否可用 ---------------- */
let auditCache = null;
async function runAudit() {
  try {
    const r = await req(COMFY + '/object_info', { method: 'GET' }, 60000);
    if (r.status !== 200 || !r.json) return { comfy: COMFY, ts: Date.now(), ok: false, error: 'object_info HTTP ' + r.status, features: {} };
    const oi = r.json;
    const optCache = new Map();
    const optsOf = (t) => { // 某节点类型所有下拉枚举值（即该目录下实际存在的模型等）
      if (optCache.has(t)) return optCache.get(t);
      const set = new Set();
      const inp = (oi[t] || {}).input || {};
      for (const grp of ['required', 'optional']) for (const spec of Object.values(inp[grp] || {})) {
        const first = Array.isArray(spec) ? spec[0] : null;
        if (Array.isArray(first)) for (const v of first) if (typeof v === 'string') set.add(v);
      }
      optCache.set(t, set); return set;
    };
    const MODEL_RE = /\.(safetensors|ckpt|pt|pth|pt2|gguf|bin|onnx|sft|pkl|engine|torchscript)$/i;
    const features = {};
    for (const f of FEATURES) {
      if (f.canvasOnly) continue;
      const build = BUILD[f.kind];
      if (!build) { features[f.id] = { ok: true }; continue; }
      const combos = f.models && f.models.length ? f.models.map(m => ({ model: m.v })) : [{}];
      let best = null;
      for (const extra of combos) {
        const D = f.defaults || {};
        const p = {
          prompt: 'a test cat', negative: 'bad', w: f.ratios ? f.ratios[0][1] : 1024, h: f.ratios ? f.ratios[0][2] : 1024,
          steps: D.steps || 20, cfg: D.cfg || 7, sampler: D.sampler || 'euler', scheduler: D.scheduler || 'simple',
          batch: 1, seed: 123, seedFixed: true, frames: D.frames || 49, fps: 16, scale: D.scale || 2, srcW: 800, srcH: 600,
          guidance: D.guidance || 3.5, shift: 3.1, ...extra,
        };
        const up = { image: f.inputs && f.inputs.image ? 'audit_test.png' : undefined, mask: f.inputs && f.inputs.mask ? 'audit_mask.png' : undefined };
        if (typeof (f.inputs && f.inputs.image) === 'number' && f.inputs.image >= 2) up.image2 = 'audit_test2.png';
        if (typeof (f.inputs && f.inputs.image) === 'number' && f.inputs.image >= 3) up.image3 = 'audit_test3.png';
        if (f.inputs && f.inputs.video) up.video = 'audit_test.mp4';
        if (f.inputs && f.inputs.audio) { up.audio = 'audit_ref1.mp3'; up.audio2 = 'audit_ref2.wav'; up.audio3 = 'audit_ref3.mp4'; }
        let wf;
        try { wf = build(f, p, up); } catch { continue; }
        const missN = new Set(); const missM = new Set();
        for (const node of Object.values(wf)) {
          const t = node.class_type; if (!t) continue;
          if (!oi[t]) { missN.add(t); continue; }
          const opts = optsOf(t);
          if (!opts.size) continue;
          for (const v of Object.values(node.inputs || {})) {
            if (typeof v === 'string' && MODEL_RE.test(v) && !opts.has(v)) missM.add(v);
          }
        }
        if (!missN.size && !missM.size) { best = { ok: true }; break; }
        const cur = { ok: false, missing: { nodes: [...missN], models: [...missM] } };
        if (!best || (best.missing.nodes.length + best.missing.models.length) > (cur.missing.nodes.length + cur.missing.models.length)) best = cur;
      }
      features[f.id] = best || { ok: false, missing: { nodes: [], models: [] } };
    }
    return { comfy: COMFY, ts: Date.now(), ok: true, features };
  } catch (e) { return { comfy: COMFY, ts: Date.now(), ok: false, error: e.message, features: {} }; }
}

let ws = null, wsRetry = 0;

function connectWS() {
  let url;
  try { url = COMFY.replace(/^http/, 'ws') + '/ws?clientId=' + CLIENT_ID; } catch { return; }
  try { ws = new WebSocket(url); } catch (e) { scheduleReconnect(); return; }
  ws.onopen = () => { log('WS connected'); wsRetry = 0; };
  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return; // 预览图二进制帧
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    const d = m.data || {};
    if (m.type === 'progress' && d.prompt_id) {
      prog.set(d.prompt_id, { value: d.value, max: d.max, ts: Date.now() });
    } else if (m.type === 'executing' && d.prompt_id) {
      if (d.node) prog.set(d.prompt_id, { ...(prog.get(d.prompt_id) || {}), node: d.node, ts: Date.now() });
      else if (!jobState.has(d.prompt_id) || !jobState.get(d.prompt_id).done) {
        // 执行结束（结果由 /history 拉取）
        prog.delete(d.prompt_id);
      }
    } else if (m.type === 'execution_success' && d.prompt_id) {
      jobState.set(d.prompt_id, { done: true, ts: Date.now() });
      prog.delete(d.prompt_id);
    } else if ((m.type === 'execution_error' || m.type === 'execution_interrupted') && d.prompt_id) {
      jobState.set(d.prompt_id, { done: true, error: d.exception_message || m.type, ts: Date.now() });
      prog.delete(d.prompt_id);
    }
  };
  ws.onclose = scheduleReconnect;
  ws.onerror = () => { try { ws.close(); } catch { } };
}
function scheduleReconnect() {
  wsRetry = Math.min(wsRetry + 1, 5);
  setTimeout(connectWS, wsRetry * 2000);
}

/* ============================================================ 收藏 */
const FAV_FILE = path.join(DATA_DIR, 'favorites.json');
let favorites = [];
try { const f = JSON.parse(fs.readFileSync(FAV_FILE, 'utf8')); if (Array.isArray(f)) favorites = f; } catch { /* first run */ }
function saveFavorites() {
  fsp.mkdir(DATA_DIR, { recursive: true })
    .then(() => fsp.writeFile(FAV_FILE, JSON.stringify(favorites)))
    .catch(e => log('favorites save fail', e.message));
}

/* ============================================================ 提示词预设 */
const PRESET_FILE = path.join(DATA_DIR, 'presets.json');
let presets = [];
try { const f = JSON.parse(fs.readFileSync(PRESET_FILE, 'utf8')); if (Array.isArray(f)) presets = f; } catch { /* first run */ }
function savePresets() {
  fsp.mkdir(DATA_DIR, { recursive: true })
    .then(() => fsp.writeFile(PRESET_FILE, JSON.stringify(presets)))
    .catch(e => log('presets save fail', e.message));
}

/* ============================================================ 历史存储 */
let history = [];
let hSaveTimer = null;
function loadHistory() {
  try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  // 迁移：早期版本把 SaveVideo 的 mp4 / SaveAudio 的 flac 解析成了 image，按扩展名纠正
  let fixed = 0;
  for (const e of history) for (const r of (e.results || [])) {
    if (typeof r.name !== 'string' || r.kind === 'text') continue;
    let k = null;
    if (/\.(mp4|webm|mov|mkv)$/i.test(r.name)) k = 'video';
    else if (/\.(flac|mp3|wav|ogg|m4a|opus)$/i.test(r.name)) k = 'audio';
    else if (/\.(glb|gltf|obj|fbx|stl|ply|usdz)$/i.test(r.name)) k = 'model';
    if (k && r.kind !== k) { r.kind = k; fixed++; }
  }
  if (fixed) { log(`history: 修正 ${fixed} 个结果类型`); saveHistory(); }
}
function saveHistory() {
  clearTimeout(hSaveTimer);
  hSaveTimer = setTimeout(() => {
    fsp.mkdir(DATA_DIR, { recursive: true })
      .then(() => fsp.writeFile(HISTORY_FILE, JSON.stringify(history.slice(0, 400))))
      .catch(e => log('history save fail', e.message));
  }, 400);
}
function findEntry(id) { return history.find(e => e.id === id); }
/* -------- 无限画布持久化（多项目） -------- */
const CANVAS_FILE = path.join(DATA_DIR, 'canvas.json');
const CANVAS_DIR = path.join(DATA_DIR, 'canvas');
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
let PROJECTS = null;
function persistProjects() { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(PROJECTS_FILE, JSON.stringify(PROJECTS)); } catch (e) { log('projects save fail', e.message); } }
function loadProjects() {
  if (!PROJECTS) {
    try { PROJECTS = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8')); }
    catch {
      PROJECTS = { current: 'main', projects: [{ id: 'main', name: '默认项目', created: Date.now(), updated: Date.now() }] };
      try { if (fs.existsSync(CANVAS_FILE)) { fs.mkdirSync(CANVAS_DIR, { recursive: true }); fs.renameSync(CANVAS_FILE, path.join(CANVAS_DIR, 'main.json')); } } catch { }
      persistProjects();
    }
  }
  if (!Array.isArray(PROJECTS.projects) || !PROJECTS.projects.length) { PROJECTS.projects = [{ id: 'main', name: '默认项目', created: Date.now(), updated: Date.now() }]; PROJECTS.current = 'main'; }
  if (!PROJECTS.projects.some(p => p.id === PROJECTS.current)) PROJECTS.current = PROJECTS.projects[0].id;
  PROJECTS.projects.forEach(p => { if (!p.wfPrefs || typeof p.wfPrefs !== 'object') p.wfPrefs = {}; });
  return PROJECTS;
}
function curProject() { const ps = loadProjects(); return ps.projects.find(p => p.id === ps.current); }
function canvasFile(id) { return path.join(CANVAS_DIR, String(id).replace(/[^a-z0-9_-]/gi, '') + '.json'); }
function loadCanvas(id) {
  try { return JSON.parse(fs.readFileSync(canvasFile(id || loadProjects().current), 'utf8')); } catch { return null; }
}
function saveCanvas(data, id) {
  const s = JSON.stringify(data);
  if (s.length > 3 * 1024 * 1024) throw httpErr(413, '画布数据过大');
  const targetId = id && loadProjects().projects.some(x => x.id === id) ? id : loadProjects().current;
  const p = loadProjects().projects.find(x => x.id === targetId); if (p) p.updated = Date.now();
  persistProjects();
  const f = canvasFile(targetId);
  const bd = CANVAS_DIR + '/backups';
  fsp.mkdir(CANVAS_DIR, { recursive: true })
    .then(() => fsp.readFile(f, 'utf8').catch(() => null))
    .then((old) => {
      /* 覆盖前自动备份旧版本（每个项目保留最近 20 份，误删可回滚） */
      if (!old || old === s) return;
      return fsp.mkdir(bd, { recursive: true })
        .then(() => fsp.copyFile(f, bd + '/' + targetId + '.' + Date.now() + '.json'))
        .then(() => fsp.readdir(bd))
        .then((all) => {
          const mine = all.filter(x => x.startsWith(targetId + '.')).sort();
          return Promise.all(mine.slice(0, Math.max(0, mine.length - 20)).map(x => fsp.unlink(bd + '/' + x).catch(() => { })));
        }).catch(() => { });
    })
    .then(() => fsp.writeFile(f, s))
    .catch(e => log('canvas save fail', e.message));
}
function summarizeParams(f, p) {
  const s = { prompt: (p.prompt || '').slice(0, 4000), model: p.model, steps: p.steps, cfg: p.cfg, lora: p.lora || null };
  if (p.negative) s.negative = String(p.negative).slice(0, 4000);
  if (p.w) s.size = `${p.w}x${p.h}`;
  if (p.frames) s.frames = p.frames;
  if (p.scale) s.scale = p.scale;
  if (p.expand) s.expand = p.expand;
  if (p.task) s.task = p.task;
  if (p.duration) s.duration = p.duration;
  if (p.seconds) s.seconds = p.seconds;
  if (p.faceCount) s.faceCount = p.faceCount;
  if (p.videoFrames) s.videoFrames = p.videoFrames;
  return s;
}

/* 解析 ComfyUI history outputs → 结果文件/文本列表 */
function parseOutputs(out) {
  const results = [];
  for (const nid of Object.keys(out || {})) {
    const o = out[nid];
    if (Array.isArray(o.images)) for (const im of o.images) {
      if (im.type !== 'output') continue;
      // ComfyUI 0.40+ 的 SaveVideo 把 mp4/webm 也放在 images 键里（metadata.kind=video），按扩展名分流
      const isVid = /\.(mp4|webm|mov|mkv)$/i.test(im.filename) || im.metadata?.kind === 'video';
      const is3d = /\.(glb|gltf|obj|fbx|stl|ply|usdz)$/i.test(im.filename);
      results.push({ kind: isVid ? 'video' : is3d ? 'model' : 'image', name: im.filename, subfolder: im.subfolder || '', ...(im.width && im.height ? { w: im.width, h: im.height } : {}) });
    }
    if (o.video) results.push({ kind: 'video', name: o.video.filename, subfolder: o.video.subfolder || '' });
    if (o.audio) for (const a of (Array.isArray(o.audio) ? o.audio : [o.audio])) {
      if (a && a.filename) results.push({ kind: 'audio', name: a.filename, subfolder: a.subfolder || '' });
    }
    if (Array.isArray(o.gifs)) for (const g of o.gifs) {
      results.push({ kind: g.format === 'image/webp' || g.format === 'image/gif' ? 'image' : 'video', name: g.filename, subfolder: g.subfolder || '' });
    }
    if (Array.isArray(o["3d"])) for (const m of o["3d"]) {
      if (m.filename) results.push({ kind: 'model', name: m.filename, subfolder: m.subfolder || '' });
    }
    // 文本结果（ShowText|pysssss / WD14Tagger 等输出节点；WD14 的键是 tags）
    for (const key of ['text', 'result', 'RESULT', 'tags']) {
      if (Array.isArray(o[key])) {
        const txt = o[key].map(x => Array.isArray(x) ? x.join('\n') : String(x)).join('\n').trim();
        if (txt && !results.some(r => r.kind === 'text')) results.unshift({ kind: 'text', content: txt.slice(0, 4000) });
      } else if (typeof o[key] === 'string' && o[key].trim() && !results.some(r => r.kind === 'text')) {
        results.unshift({ kind: 'text', content: o[key].trim().slice(0, 4000) });
      }
    }
  }
  return results;
}

/* 拉取 history 并更新存储；返回 {status, results, error} */
async function reconcile(id) {
  const r = await comfyGet(`/history/${id}`, 15000);
  const entry = r.json && r.json[id];
  if (!entry) return null;
  const status = entry.status || {};
  const results = parseOutputs(entry.outputs);
  { const need = results.filter(r => r.kind === 'image' && !r.w).slice(0, 8);
    if (need.length) await Promise.all(need.map(async r2 => { try { const d = await comfyImgDims(r2.name, 'output', r2.subfolder); if (d) { r2.w = d.w; r2.h = d.h; } } catch { } })); }
  const errNode = (status.failures && status.failures[0]) || null;
  let error = null;
  if (errNode) error = errNode.error_message ? String(errNode.error_message).slice(0, 400) : (errNode.exception_message || '执行失败');
  else if (status.status_str === 'error') error = 'ComfyUI 执行出错';
  else if (status.completed && !results.length) error = '任务完成但没有产出文件（可能模型加载失败）';
  const out = { status: error ? 'error' : results.length ? 'done' : null, results, error };
  const e = findEntry(id);
  if (e && out.status) {
    e.status = out.status; e.doneAt = now();
    if (out.results.length) e.results = out.results;
    if (error) e.error = error;
    saveHistory();
  }
  return out;
}

/* ============================================================ HTTP 服务 */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };

function send(res, code, body, headers = {}) {
  if (res.headersSent) { try { res.end(); } catch { } return; }
  const buf = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', ...headers });
  res.end(buf);
}
function readBody(reqObj) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    reqObj.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(httpErr(413, '请求体过大')); reqObj.destroy(); } else chunks.push(c); });
    reqObj.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(httpErr(400, 'JSON 解析失败')); } });
    reqObj.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    /* ---------- API ---------- */
    if (p === '/api/features' && req.method === 'GET') {
      return send(res, 200, { ok: true, cats: CATS, features: FEATURES, samplers: SAMPLERS, schedulers: SCHEDULERS });
    }
    if (p === '/api/favorites' && req.method === 'GET') {
      return send(res, 200, { ok: true, favorites });
    }
    if (p === '/api/favorites' && req.method === 'POST') {
      const b = await readBody(req);
      if (!featById[b.feature]) return send(res, 400, { ok: false, error: '未知功能' });
      const i = favorites.indexOf(b.feature);
      if (b.on && i < 0) favorites.push(b.feature);
      if (!b.on && i >= 0) favorites.splice(i, 1);
      saveFavorites();
      return send(res, 200, { ok: true, favorites });
    }
    if (p === '/api/presets' && req.method === 'GET') {
      return send(res, 200, { ok: true, presets });
    }
    if (p === '/api/presets' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim().slice(0, 40);
      const prompt = String(b.prompt || '').trim().slice(0, 8000);
      const negative = String(b.negative || '').trim().slice(0, 4000);
      if (!name || !prompt) return send(res, 400, { ok: false, error: '预设需要名称和提示词' });
      if (b.id) {
        const it = presets.find(x => x.id === String(b.id));
        if (it) { it.name = name; it.prompt = prompt; it.negative = negative; savePresets(); return send(res, 200, { ok: true, preset: it }); }
      }
      const dup = presets.find(x => x.prompt === prompt && x.name === name);
      if (dup) return send(res, 200, { ok: true, preset: dup, dup: true });
      const item = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, prompt, negative, created: now() };
      presets.unshift(item);
      if (presets.length > 100) presets = presets.slice(0, 100);
      savePresets();
      return send(res, 200, { ok: true, preset: item });
    }
    if (p === '/api/presets' && req.method === 'DELETE') {
      const u2 = new URL(req.url, 'http://x');
      const id = String(u2.searchParams.get('id') || '');
      presets = presets.filter(x => x.id !== id);
      savePresets();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/health' && req.method === 'GET') {
      let comfy = false, queue = null;
      try {
        const r = await Promise.race([comfyGet('/system_stats', 4000), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 4500))]);
        comfy = r.status === 200;
        if (comfy) { const q = await comfyGet('/queue', 4000); queue = { running: (q.json?.queue_running || []).length, pending: (q.json?.queue_pending || []).length }; }
      } catch { /* comfy down */ }
      return send(res, 200, { ok: true, comfy, queue, ws: ws && ws.readyState === 1 });
    }
    if (p === '/api/free' && req.method === 'POST') {
      const r = await req2(`${COMFY}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }, 30000);
      return send(res, r.status === 200 ? 200 : 502, { ok: r.status === 200 });
    }
    /* ---------------- 设置：ComfyUI 地址 + 功能体检 ---------------- */
    if (p === '/api/settings' && req.method === 'GET') {
      let vramMode = 'elastic', vramAssist = false; try { const sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); if (sc.vramMode === 'unload') vramMode = 'unload'; vramAssist = sc.vramAssist === true; } catch { }
      return send(res, 200, { ok: true, comfyUrl: COMFY, vramMode, vramAssist, strataUrl: STRATA, strataKey: STRATA_KEY, vramFreeUrl: VRAM_FREE_URL, vramTakeUrl: VRAM_TAKE_URL, agentSys: AGENT_SYS, workflowPrefs: curProject().wfPrefs, providers: AGENTS, audit: auditCache && auditCache.comfy === COMFY ? auditCache : null });
    }
    if (p === '/api/settings/test' && req.method === 'POST') {
      const body = await readBody(req);
      const u = String(body?.comfyUrl || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^/]+/.test(u)) return send(res, 400, { ok: false, error: '地址格式应为 http://IP:端口' });
      try {
        const r = await req2(u + '/system_stats', { method: 'GET' }, 8000);
        if (r.status !== 200) return send(res, 200, { ok: false, error: 'HTTP ' + r.status });
        return send(res, 200, { ok: true, version: (r.json && r.json.system ? r.json.system.comfyui_version : null) || '?' });
      } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    if (p === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      const u = String(body?.comfyUrl || '').trim().replace(/\/+$/, '');
      if (body?.comfyUrl === undefined || body?.comfyUrl === null) { /* 局部更新（如仅 agentSys）：保留现有 ComfyUI 地址 */ }
      else if (!/^https?:\/\/[^/]+/.test(u)) return send(res, 400, { ok: false, error: '地址格式应为 http://IP:端口' });
      else { try { const t = await req2(u + '/system_stats', { method: 'GET' }, 8000); if (t.status !== 200) return send(res, 200, { ok: false, error: '无法连接（HTTP ' + t.status + '）' }); }
        catch (e) { return send(res, 200, { ok: false, error: '无法连接：' + e.message }); }
        COMFY = u; }
      let vramMode = 'elastic', vramAssist = false;
      try { const sc0 = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); if (sc0.vramMode === 'unload') vramMode = 'unload'; vramAssist = sc0.vramAssist === true; } catch { }
      if (body?.vramMode !== undefined) vramMode = body.vramMode === 'unload' ? 'unload' : 'elastic';
      if (body?.vramAssist !== undefined) vramAssist = body.vramAssist === true;
      if (typeof body?.strataUrl === 'string') STRATA = body.strataUrl.trim().replace(/\/+$/, '');
      if (typeof body?.strataKey === 'string') STRATA_KEY = body.strataKey.trim();
      if (typeof body?.vramFreeUrl === 'string') VRAM_FREE_URL = body.vramFreeUrl.trim();
      if (typeof body?.vramTakeUrl === 'string') VRAM_TAKE_URL = body.vramTakeUrl.trim();
      if (typeof body?.agentSys === 'string') AGENT_SYS = body.agentSys.trim().slice(0, 2000);
      if (body?.workflowPrefs && typeof body.workflowPrefs === 'object') { const cp = curProject(); Object.assign(cp.wfPrefs, body.workflowPrefs); persistProjects(); }
      try { let sc = {}; try { sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { } fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...sc, comfyUrl: COMFY, vramMode, vramAssist, strataUrl: STRATA, strataKey: STRATA_KEY, vramFreeUrl: VRAM_FREE_URL, vramTakeUrl: VRAM_TAKE_URL, agentSys: AGENT_SYS })); } catch { }
      auditCache = null;
      try { if (ws) ws.close(); } catch { } // 触发重连到新地址
      const audit = await runAudit();
      auditCache = audit;
      return send(res, 200, { ok: true, comfyUrl: COMFY, audit });
    }
    if (p === '/api/audit' && req.method === 'GET') {
      if (!auditCache || auditCache.comfy !== COMFY) auditCache = await runAudit();
      return send(res, 200, { ok: true, ...auditCache });
    }
    /* 大模型（Strata）显存切换：check 检测 / free 让位给 ComfyUI / take 收回。
       reserve_mib 语义 = 为其它程序留出的空闲显存 MiB（0 = 引擎全部收回） */
    /* ---------------- Agent 供应商管理 ---------------- */
    if (p === '/api/providers/test' && req.method === 'POST') {
      const body = await readBody(req);
      const base = normBase(body?.url);
      if (!/^https?:\/\/[^/]+/.test(base)) return send(res, 200, { ok: false, error: '地址格式应为 http(s)://…（可带 /v1）' });
      try {
        const r = await req2(base + '/v1/models', { method: 'GET', headers: body?.key ? { Authorization: 'Bearer ' + String(body.key).trim() } : {} }, 15000);
        if (r.status !== 200) return send(res, 200, { ok: false, error: 'HTTP ' + r.status + (r.json && r.json.error && r.json.error.message ? '：' + r.json.error.message : '') });
        const models = Array.isArray(r.json && r.json.data) ? r.json.data.map(m => m && m.id).filter(Boolean) : [];
        /* 尽力自动探测模型最大上下文：模型条目元数据 → llama.cpp /props */
        let ctx = null;
        const m0 = (Array.isArray(r.json && r.json.data) ? r.json.data : []).find(x => x && x.id === String(body?.model || '')) || (r.json && r.json.data && r.json.data[0]) || {};
        ctx = Number(m0.max_model_len || m0.context_length || m0.max_context_length || (m0.limit && m0.limit.context) || 0) || null;
        if (!ctx) { try { const p = await req2(base + '/props', { method: 'GET', headers: body?.key ? { Authorization: 'Bearer ' + String(body.key).trim() } : {} }, 8000); const n = p.json && ((p.json.default_generation_settings && p.json.default_generation_settings.n_ctx) || p.json.n_ctx); ctx = Number(n) > 0 ? Number(n) : null; } catch { } }
        return send(res, 200, { ok: true, models, ctx });
      } catch (e) { return send(res, 200, { ok: false, error: '无法连接：' + e.message }); }
    }
    if (p === '/api/providers' && req.method === 'POST') {
      const body = await readBody(req);
      const url = normBase(body?.url);
      if (!/^https?:\/\/[^/]+/.test(url)) return send(res, 200, { ok: false, error: '地址格式应为 http(s)://…（可带 /v1）' });
      const pv = { id: String(body?.id || 'pv' + Date.now().toString(36)), name: String(body?.name || '').trim().slice(0, 30) || new URL(url).hostname, url, key: String(body?.key || '').trim(), model: String(body?.model || '').trim(), ctx: Number(body?.ctx) > 0 ? Number(body.ctx) : 0, models: Array.isArray(body?.models) ? body.models.slice(0, 50) : [], active: AGENTS.length === 0 };
      const i = AGENTS.findIndex(a => a.id === pv.id);
      if (i >= 0) pv.active = AGENTS[i].active || AGENTS.length === 1, AGENTS[i] = pv; else AGENTS.push(pv);
      persistProviders();
      return send(res, 200, { ok: true, providers: AGENTS });
    }
    if (p === '/api/providers/active' && req.method === 'POST') {
      const body = await readBody(req);
      AGENTS.forEach(a => { a.active = a.id === String(body?.id || ''); });
      if (!AGENTS.some(a => a.active) && AGENTS.length) AGENTS[0].active = true;
      persistProviders();
      return send(res, 200, { ok: true, providers: AGENTS });
    }
    if (p === '/api/providers/delete' && req.method === 'POST') {
      const body = await readBody(req);
      AGENTS = AGENTS.filter(a => a.id !== String(body?.id || ''));
      if (AGENTS.length && !AGENTS.some(a => a.active)) AGENTS[0].active = true;
      persistProviders();
      return send(res, 200, { ok: true, providers: AGENTS });
    }
    /* ---------------- 技能：给 Agent 的经验指令（页面管理 + 对话中保存） ---------------- */
    if (p === '/api/skills' && req.method === 'GET') return send(res, 200, { ok: true, skills: loadSkills() });
    if (p === '/api/skills' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body?.name || '').trim().slice(0, 40);
      if (!name) return send(res, 200, { ok: false, error: '技能名不能为空' });
      const sk = { id: String(body?.id || 'sk' + Date.now().toString(36)), name, desc: String(body?.desc || '').trim().slice(0, 200), content: String(body?.content || '').slice(0, 4000), updated: Date.now() };
      const arr = loadSkills();
      const i = arr.findIndex(s => s.id === sk.id);
      if (i >= 0) arr[i] = sk; else arr.push(sk);
      saveSkills(arr);
      return send(res, 200, { ok: true, skill: sk });
    }
    if (p === '/api/skills/delete' && req.method === 'POST') {
      const body = await readBody(req);
      const arr = loadSkills().filter(s => s.id !== String(body?.id || ''));
      saveSkills(arr);
      return send(res, 200, { ok: true });
    }
    /* ---------------- Agent 聊天：右侧常驻助手（使用启用的供应商） ---------------- */
    if (p === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      let zipNote = '';
      try {
        const zs = Array.isArray(body?.zips) ? body.zips.slice(0, 40) : [];
        if (zs.length) {
          const arr = loadSkills(); const installed = [];
          for (const z of zs) {
            const b64 = String(z.b64 || '').split(',').pop();
            if (!b64) continue;
            let buf; try { buf = Buffer.from(b64, 'base64'); } catch { continue; }
            if (!buf.length || buf.length > 6 * 1024 * 1024) continue;
            const sk = zipToSkill(String(z.name || 'zip'), zipEntries(buf));
            if (!sk) continue;
            const si = arr.findIndex(s => s.name === sk.name);
            if (si >= 0) { sk.id = arr[si].id; arr[si] = sk; } else arr.push(sk);
            installed.push(sk.name);
          }
          if (installed.length) { saveSkills(arr); zipNote = '\n\n【已自动安装技能】本条消息附带的技能包 zip 已解析并自动安装完成：' + installed.join('、') + '。请告知用户已安装 ' + installed.length + ' 个技能并每个用一句话简介，不要再输出 skill 代码块，这些技能现在起可以直接使用。'; }
        }
      } catch { }
      const msgs = (Array.isArray(body?.messages) ? body.messages : [])
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-40).map(m => { const okImg = (x) => typeof x === 'string' && x.startsWith('data:image/') && x.length < 4.5 * 1024 * 1024; const imgs = Array.isArray(m.imgs) ? m.imgs.filter(okImg).slice(0, 8) : []; if (!imgs.length && okImg(m.img)) imgs.push(m.img); return { role: m.role, content: m.content.slice(0, 4000), img: imgs[0] || null, imgs, skillIds: Array.isArray(m.skillIds) ? m.skillIds.slice(0, 3).map(String) : [] }; });
      if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return send(res, 200, { ok: false, error: '没有收到消息' });
      const ap = activeAgent();
      if (!ap) return send(res, 200, { ok: false, error: '请先在设置 → Agent 供应商里添加并启用一个大模型 API' });
      const base = normBase(ap.url);
      let sys = '你是 Comfy Studio（本地 AI 图像/视频/音乐创作工坊，基于 ComfyUI + RTX 4090）内置的创作助手。帮助用户：写和优化画面提示词、解释 AI 创作概念、给构图与风格思路、说明工坊功能用法。用用户的语言回答，简洁自然、不用过多格式；当给出可直接用于绘图/生成的提示词时，务必把提示词正文单独放在 \`\`\`text 代码块中（正向与负向分成两个块，负向块用 \`\`\`text negative 标注），代码块外的文字只做说明——界面会把代码块渲染成可一键「用作提示词」。';
      const allSkills = loadSkills();
      const skName = id => { const s = allSkills.find(x => x.id === String(id)); return s ? s.name : null; };
      let acc = '';
      for (const s of allSkills) { const blk = `【${s.name}】${s.desc || ''}\n${String(s.content || '').slice(0, 800)}`; if (acc.length + blk.length > 5000) break; acc += (acc ? '\n\n' : '') + blk; }
      if (acc) sys += `\n\n你已学会以下技能，处理相关请求时优先运用：\n${acc}`;
      if (allSkills.length) { const names = allSkills.map(s => s.name).slice(0, 60).join('、'); sys += `\n\n【技能库】用户可加载的技能共 ${allSkills.length} 个：${names}。用户消息开头的【本条消息加载技能：…】标记表示该条消息附带了这些技能（其正文已注入上文，标记里的名称就是用户说的「这个技能」）。任务需要某个技能的方法论而未加载时，你自己直接加载：输出 \u0060\u0060\u0060skillload {"name":"技能名"} \u0060\u0060\u0060 代码块（单行；可同时最多 3 个），系统会自动把该技能全文注入并让你继续完成任务，这一轮除 skillload 块外不要输出其他内容；绝不要点用户去加载、也不要说\"没有加载\"。`; }
      const needSk = [...new Set(msgs.flatMap(m => m.skillIds))];
      if (needSk.length) {
        let acc2 = '';
        for (const id of needSk) { const s = allSkills.find(x => x.id === String(id)); if (!s || acc.includes(`【${s.name}】`)) continue; const blk = `【${s.name}】${s.desc || ''}\n${String(s.content || '').slice(0, 2000)}`; if ((acc2 + blk).length > 6000) break; acc2 += (acc2 ? '\n\n' : '') + blk; }
        if (acc2) sys += `\n\n用户显式加载了以下技能，请严格运用其中的做法回答：\n${acc2}`;
      }
      const cvNodesDesc = FEATURES.map(f => f.id + '=' + f.title).join('；') + '；_agent_text=Agent文本（用大模型生成提示词）';
      /* 节点参数文档：从功能定义自动派生，与 public/canvas.js cvFields() 的字段规则保持同步——新增可配置字段时两边各加一行 */
      const CV_STEP_KINDS = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'fluxFill', 'outpaint', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'controlnet', 'h3Image', 'portrait'];
      const CV_CFG_KINDS = ['sd', 'flux', 'qwen', 'qwenEdit', 'tryon', 'wanT2V', 'wanI2V', 'flf2v', 'svd', 'zimage', 'h3Image', 'portrait'];
      const featureDoc = (f) => {
        const p = [];
        if (f.models && f.models.length > 1) p.push('model:' + f.models.slice(0, 6).map(m => m.v + '=' + String(m.label).slice(0, 22)).join('|'));
        if (f.ratios) p.push('ratio:' + f.ratios.map(r => r[0]).join('|'));
        if (f.mp) p.push('mp:' + f.mp.join('|'));
        if (f.controls) p.push('controlType:' + f.controls.map(c => c.v).join('|'));
        if (f.scales) p.push('scale:' + f.scales.join('|'));
        if (f.seconds) p.push('seconds:' + f.seconds.join('|'));
        if (f.frames) p.push('frames:' + f.frames.join('|'));
        if (f.durations) p.push('duration:' + f.durations.join('|'));
        if (f.refModes) p.push('refSize:match|max');
        if (f.pControls) p.push('shot:' + (f.pControls.shots || []).join('|'));
        if (f.loras) p.push('lora:' + f.loras.slice(0, 8).map(l => l.v + '=' + String(l.label).slice(0, 22)).join('|') + ',loraStrength:数值');
        if (f.defaults && 'negative' in f.defaults) p.push('negative:文本');
        if (CV_STEP_KINDS.includes(f.kind)) p.push('steps:数值,seed:数值');
        if (CV_CFG_KINDS.includes(f.kind)) p.push('cfg:数值');
        if (f.defaults && 'guidance' in f.defaults) p.push('guidance:数值');
        if (f.defaults && 'strength' in f.defaults) p.push('strength:数值');
        if (f.defaults && 'shift' in f.defaults) p.push('shift:数值');
        if (f.defaults && 'fps' in f.defaults) p.push('fps:数值');
        if (f.kind === 'svd') p.push('videoFrames:数值,motionBucket:数值');
        if (f.kind === 'controlnet') p.push('ctrlEnd:数值');
        if (f.quickLora) p.push('quick:true/false');
        if (f.kind === 'hunyuan3d') p.push('faceCount:数值,pbr:true/false');
        if (f.expand) p.push('expand:数值(百分比)');
        if (f.lyrics) p.push('lyrics:文本');
        if (f.kind === 'describe') p.push('task:zh_vision|more_detailed_caption|detailed_caption|caption');
        if (f.kind === 'tagger') p.push('threshold:0-1数值');
        if (f.turbo) p.push('accel:turbo|pika|off');
        return p;
      };
      const wfParamLines = FEATURES.filter(f => featureDoc(f).length).map(f => {
        const parts = [f.id + '=' + f.title];
        try { parts.push(...featureDoc(f)); } catch { }
        const d = f.defaults || {}; const dd = [];
        if (d.seconds) dd.push('seconds=' + d.seconds);
        if (d.mp) dd.push('mp=' + d.mp);
        if (d.steps) dd.push('steps=' + d.steps);
        if (d.cfg !== undefined) dd.push('cfg=' + d.cfg);
        if (dd.length) parts.push('默认:' + dd.join(','));
        return parts.join('｜');
      }).join('\n');
      const lookHist = history.slice(0, 10);
      if (!CLI_AGENT.on) sys += '\n\n【看图】你能"看见"工坊已生成的图片：当用户想让你看/检查/点评/对比某个生成结果（如「看看刚生成的」「这张怎么样」「第三张手崩没崩」），不要凭空猜——先只输出一个代码块：\n\u0060\u0060\u0060look\n{"target":"..."}\n\u0060\u0060\u0060\ntarget 用下方「最近结果」的序号、条目 id、画布节点 id（如 n3）、或 last（最近一张图）；系统会把真实图片交给你，你再基于图片给出最终回答（那时不要再输出 look 块）。可一次 look 多个：输出多个 look 块即可。视频/音频暂不能查看。若用户看图后指出问题（如「手不对」「文字乱码」）或要求重新生成：看完图后不要只口头描述问题，直接输出 canvas 方案——用 {"id":"该节点id","params":{"prompt":"针对问题修正后的完整提示词"}} 修改该节点并在顶层加 "autoRun":true，让它自动重跑出新图。';
      if (lookHist.length && !CLI_AGENT.on) sys += '\n最近结果（序号从 0 开始）：\n' + lookHist.map((e, i) => { const rs = (e.results || []).filter(r => r.kind === 'image'); return `${i}. ${e.featureTitle}［${e.status}］${rs.length ? '含 ' + rs.length + ' 张图' : ''} id=${String(e.id).slice(0, 8)}`; }).join('\n');
      const chatProj = loadProjects().projects.find(x => x.id === String(body?.canvasId || '')) || curProject();
      sys += '\n\n【画布操作】你的核心定位：用户和你聊天，你把 TA 的需求通过画布实现出来。当用户表达任何创作/生成需求（要图、海报、立绘、视频、音乐、配音、3D、放大修图、去背景、写提示词、写资料文案等），优先直接给出画布方案把需求做出来，而不是只回一段文字提示词；需要产出实际内容时加 "autoRun":true 自动运行出结果。只有闲聊、咨询、答疑才用纯文字回复。输出方案时：'
        + '输出一个 ```canvas 代码块，内容为 JSON：{"nodes":[{"id":"a","feat":"_agent_text"},{"id":"b","feat":"sdxl-real"}],"links":[{"from":"a","to":"b"}]}。id 是块内自定义短引用；feat 必须从下面的可用节点 id 中选；links 表示数据流上游→下游（文本输出自动接对方的提示词端口、图片输出自动接图像端口，也可显式加 "slot":"prompt|image|video|audio"）。节点可加 "params":{"prompt":"…"} 预填提示词或对 Agent 文本节点的指令；Agent 文本节点也可直接用 "content":"…" 放入成品文字（视为已完成，不再运行）。用 "groups":[{"label":"萌萌","members":["a","b"]}] 把成员节点框进带标题的灰色分组框（同名分组自动并入）。带 🔒 的分组是用户锁定的：keep/remove 清理会自动保留它们及其组内节点，你无法删除锁定分组或锁定分组内的节点，遇到此类需求时提示用户先在画布上解锁。为某个主题（如一个IP、一个衣柜）创建一组相关节点时，默认用该主题名建分组把它们框起来。如果只是想放一段文案配一张图，可以不连线，把绘图提示词直接写进绘图节点的 params.prompt。铁律：你自己就能写好所有内容——新建的生图/视频/音乐/配音等生成节点一律【不要】用 links 接文本类节点的上游，必须把你写好的完整最终提示词直接写进它的 "params.prompt"（把角色资料、风格、构图全部融进去，是成品提示词不是指令）；角色资料、文案等成品直接写进 Agent 文本节点的 "content"。文本节点→生成节点的连线禁止使用（上游文本经常不是可直接出图的提示词）。links 只用于：图片/视频/音频等媒体数据的真实流转（如 上传图→编辑节点、生成图→放大节点），或用户明确说要保留一条可反复重生成的流水线。'
        + '当用户的意图是"直接帮我把内容生成出来"（例如创建一个IP并生成立绘和资料、生成一组图），在顶层加 "autoRun":true，搭建后前端会自动按数据流顺序运行所有节点（生成节点会直接用它 params 里已填好的提示词出图；Agent 文本节点用 content 直接展示成品文字，不运行、不接线）。前端会自动搭建到画布并按数据流分层、按类别分组排列（autoRun 时还会自动运行出结果），remove/keep 等画布操作同样会被立即自动执行。你对画布的操作永远直接生效，任何情况下都不要询问用户"是否应用/要不要搭建/确认吗"，也不要让用户点击，输出方案即完成。你不需要给坐标。输出后用一两句话说明做了什么。canvas / wf / wfask 代码块内的 JSON 一律单行紧凑输出（不要换行缩进），确保代码块完整闭合。你对画布有完全控制权：顶层 "remove":["n26","n27"] 删除这些已有节点；用户说"其他的都删掉/只保留某某"时用顶层 "keep":["要保留的id",...]（画布上其余节点会全部删除）——这比列举 remove 可靠，必须用 keep，不要自己猜要删的 id；nodes 条目只写 {"id":"已有节点id","params":{...}}（不带 feat）表示修改该已有节点的参数；给已有节点改名用 {"id":"已有节点id","name":"新名字"}，新建节点也可以带 "name"（如"角色资料""立绘提示词"，2-10 个字，帮用户看懂画布）；params 可用键以【节点参数】里该节点列出的为准——列出的参数都能直接写进 params（ratio、mp、seconds、model、lora、steps、cfg、negative 等，选择类只用列出的取值，model/lora 用 = 号前的 v 值）。另加 w 与 h（输出像素尺寸，成对给，如 "w":2048,"h":1152；参考：1K 正方形 1024×1024，2K 横版 2048×1152，2K 竖版 1152×2048，4K 同比例翻倍；用户说 2K/4K/高清/大图为的就是改 w、h，不要说没有这个参数；改比例时保持当前长边只换形状）。用户说「15秒」「时长改成8秒」就写 seconds，说「长度」写 duration——凡是【节点参数】列出的键都是可改的，不要凭记忆说节点没有某参数。【当前画布状态】给出的是每个节点的完整真实快照：全部参数设置（prompt、negative、尺寸及任何其它设置项，含未来新增的节点类型）与文本节点的完整输出内容——回答任何关于画布内容的问题前先读它，一律以它为准，不要凭对话记忆猜。修改 Agent 文本节点输出的成品文字用 {"id":"节点id","content":"新的完整文本"}（content 会直接替换它显示的文字，不是改参数）。修改已有节点参数后想立刻用新参数重新出图：照常给 {"id":...,"params":{...}} 并在顶层加 "autoRun":true，被改参的节点会自动重新运行（不必新建节点强跑）。用户要求删除/清理/不要某些节点时直接用 remove 返回方案，不要说你无法操作画布。用户要求"对齐/排整齐/紧挨着/整理布局/排开/不要留大空隙"时一律用顶层 {"align":{"group":"分组名" 或 "ids":["n3","n5"],"mode":"grid|row|col"}}——grid 网格、row 横排、col 竖排，自动等间距，可选 gap 数字；也可以给 nodes 条目加 "x":数字,"y":数字 精确指定某个节点位置。这是前端原生支持的能力，直接输出即可生效，不要说排版由前端自动、你没有控制权。快照里图片输出标注了「实际输出 W×H 像素」——这是图片文件的真实像素，回答图片大小一律以它为准；params 里的 w、h 只是【生成请求的尺寸】，若与实际输出不一致，说明改参数后还没重新出图，此时如实说明：现有图仍是旧的 W×H，重新运行后才按新尺寸生成（用户想按新尺寸出图时，给该节点 autoRun 重跑）。被问图片大小直接读实际输出，不要说读不到像素。用户要改比例、步数、CFG、换模型、加 LoRA 时用 update/remove/params 精确调整，不要重复新建节点。可用节点：' + cvNodesDesc + '\n\n【节点参数】（每个节点可配置的参数键与取值范围，全部由功能定义自动生成；params 就按这里的键写）：\n' + wfParamLines;
      try {
        const cvs = loadCanvas(chatProj.id);
        if (cvs && Array.isArray(cvs.nodes) && cvs.nodes.length) {
          try {
            const needI = [], needU = [];
            cvs.nodes.forEach(n2 => { (n2.out || []).forEach(o => { if (o && o.kind === 'image' && !o.w && o.name) needI.push(o); }); if (n2.uploads && typeof n2.uploads === 'object') Object.values(n2.uploads).forEach(u => { if (u && u.name && !u.iw) needU.push(u); }); });
            if (needI.length || needU.length) {
              await Promise.all([...needI.slice(0, 40).map(o => comfyImgDims(o.name, 'output', o.subfolder).then(d => { if (d) { o.w = d.w; o.h = d.h; } })), ...needU.slice(0, 20).map(u => comfyImgDims(u.name, 'input').then(d => { if (d) { u.iw = d.w; u.ih = d.h; } }))]);
              saveCanvas(cvs, chatProj.id);
            }
          } catch { }
          const nd = cvs.nodes.map(n => {
            const f = FEATURES.find(x => x.id === n.feat) || (n.feat === '_agent_text' ? { title: 'Agent文本' } : null);
            const o = (n.out || [])[0];
            let st = '空';
            if (o && o.kind === 'text') st = '输出的完整文本：「' + String(o.content || '').slice(0, 1200) + '」';
            else if (o && o.kind === 'image') st = '已生成图片' + (o.w ? '（实际输出 ' + o.w + '×' + o.h + ' 像素）' : '（尺寸见参数 w×h）');
            else if (o && o.kind === 'video') st = '已生成视频';
            else if (o) st = '已有' + o.kind + '输出';
            /* 通用参数快照：任何节点的任何设置项（含未来新增功能）全量给出，不再白名单 */
            const pf = [];
            if (n.params) for (const [k, v] of Object.entries(n.params)) {
              if (v === undefined || v === null || v === '' || typeof v === 'boolean' && !v) continue;
              pf.push(k + '：' + String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 1500));
            }
            if (n.uploads) for (const u of Object.values(n.uploads)) { if (u && u.name) pf.push((/\.(mp4|webm|mov|m4v)$/i.test(u.name) ? '已上传视频 ' : '已上传图 ') + u.name + (u.iw ? '（' + u.iw + '×' + u.ih + ' 像素）' : '')); }
            return n.id + '（' + (n.name ? '命名「' + n.name + '」' : '') + (f ? f.title : n.feat) + (Number.isFinite(n.x) ? '，位置(' + Math.round(n.x) + ',' + Math.round(n.y) + (n._w ? '，尺寸' + Math.round(n._w) + '×' + Math.round(n._h || 300) : '') + ')' : '') + '，' + st + (pf.length ? '，' + pf.join('，') : '') + '）';
          }).join('；');
          if (nd.length > 26000) nd = nd.slice(0, 26000) + '…（画布内容过长，此处截断）';
          const gd = (Array.isArray(cvs.groups) ? cvs.groups : []).map(g => '「' + g.label + '」含 ' + g.members.join('、')).join('；');
          let lay = '';
          try {
            const wl = cvs.nodes.filter(n => Number.isFinite(n.x) && Number.isFinite(n.y));
            if (wl.length > 1) {
              const rows = [];
              [...wl].sort((a, b) => a.y - b.y).forEach(n => { const r = rows.find(r2 => Math.abs(r2.y - n.y) < 260); if (r) r.ns.push(n); else rows.push({ y: n.y, ns: [n] }); });
              lay = '\n\n【画布布局】（按位置自动归行，从上到下、从左到右）' + rows.sort((a, b) => a.y - b.y).map((r, i) => `第${i + 1}行：` + r.ns.sort((a, b) => a.x - b.x).map(n => `${n.id}(x=${Math.round(n.x)},y=${Math.round(n.y)})`).join(' → ')).join('；');
            }
          } catch { }
          sys += '\n\n【当前画布状态】' + nd + (gd ? '。分组：' + gd : '') + lay + '。【画布布局】让你"看见"版面：同一行节点 y 值相差一两百以上、或同列 x 参差，就是没排齐，用 align 修正；判断"是否合理/是否对齐/摆放"类问题先读布局，不要说你看不到。排布要求（紧挨/靠近/排开/无大空隙）一律用 align 并把 gap 设小（如 40），不要自己算 x/y——节点是宽卡片不是点，自算坐标会留出大片空白或互相压住；x/y 只在用户明确指定位置时用，且必须按节点尺寸计算：下一个.x = 前一个.x + 前一个的"尺寸"宽 + 间距。基于已有内容继续创作时（如"让萌萌穿上…"要复用已有立绘），在 links 的 from 里直接引用上面的已有节点 id；用 groups 把相关节点框进带标题的灰色分组——新建节点时直接在 groups 里点名它（用你给的新 id），它会自动进组并排到组内空位，不需要你为组内新节点算 x/y；已存在且仍满足需求的节点不要重复创建。';
        }
      } catch { }
      try {
        const wfLines = [];
        for (const [cat, catName] of Object.entries(WF_CATS)) {
          const opts = FEATURES.filter(f => f.cat === cat);
          if (opts.length < 2) continue;
          const pref = chatProj.wfPrefs[cat] && opts.find(o => o.id === chatProj.wfPrefs[cat]);
          wfLines.push(catName + '（' + cat + '）：' + (pref ? '✅默认用「' + pref.title + '」(' + pref.id + ')' : '未设置默认') + '。可选：' + opts.map(o => o.id + '=' + o.title).join('；'));
        }
        if (wfLines.length) sys += '\n\n【工作流选择】\n' + wfLines.join('\n') + '\n规则：1) 用户要生成但对应类别"未设置默认"且用户没有明确指定工作流时，先询问。**询问时必须输出 ```wfask {"cat":"类别"} ``` 代码块——前端把它渲染成选择按钮，这是用户唯一的点选方式，没有这个块用户就没办法选**；引导语一两句即可，不要再手工罗列选项清单，这一轮不要输出 canvas 方案；2) 用户选定后，先输出 ```wf {"cat":"类别","feat":"所选id"} ``` 代码块记住默认，紧接着同轮输出 canvas 方案；3) 已有 ✅默认 的直接用，不再问；用户说"换一个工作流/换个模型"时重新用 wfask 块询问，选定后同样用 wf 块更新；4) 用户请求里点名了具体工作流或模型（如"用 Flux 画"）就直接用它出方案，不改动默认；5) 以「我选择工作流：」开头的用户消息是用户对刚询问的点选确认，**必须**输出 wf 块把这个选择记为默认（这不属于规则4），然后同轮出 canvas 方案；6) 工作流一经选定绝不主动更换：改风格、改内容、改效果（如"改成真人写实""更卡通一点""换成夜景"）都继续用已记录 ✅默认的该类别工作流重新生成，只通过改写提示词表达新风格；不要因此改用图片编辑类或其他工作流，也不要"为了效果更好"换。只有用户明确说要编辑某张已有图（如"让萌萌穿上汉服""去背景""在这张图上改"）才用图片编辑类别；只有用户明确说"换工作流/换一个工作流/换模型"时才按规则3重新询问。';
      } catch { }
      if (AGENT_SYS) sys += `\n\n以下是用户对助手的长期设定，始终优先遵守：\n${AGENT_SYS}`;
      if (zipNote) sys += zipNote;
      sys += '\n\n当用户希望把某个做法、配方或提示词模板保存为「技能」时，输出一个 ```skill 围栏代码块，内容为 JSON：{"name":"技能名","desc":"一句话说明","content":"具体做法/模板"}，系统会自动保存进技能库，你只需告知用户已保存；不要再让用户点击确认，普通对话不要输出该代码块。';
      /* 上下文超过预算 90% → 自动把旧对话压缩成摘要，仅保留最近 4 条原文（预算=供应商上下文长度，未知按 12000） */
      const CTX_BUDGET = Number(ap.ctx) > 0 ? Number(ap.ctx) : 12000;
      let ctxMsgs = msgs;
      let summary = null;
      if (msgs.reduce((n, m) => n + m.content.length, 0) > CTX_BUDGET * 0.9 && msgs.length > 4) {
        const convo = msgs.slice(0, -4).map(m => (m.role === 'user' ? '用户：' : '助手：') + m.content.slice(0, 1500)).join('\n').slice(0, 12000);
        try {
          const r2 = await req2(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(ap.key ? { Authorization: 'Bearer ' + ap.key } : {}) },
            body: JSON.stringify({ model: ap.model || 'auto', messages: [{ role: 'system', content: '把下面的对话压缩成简洁摘要（250 字以内），必须保留：用户的偏好与已确定的决定、关键创作内容（提示词原文、参数、风格）、未完成事项。直接输出摘要正文。' }, { role: 'user', content: convo }], max_tokens: 500, temperature: 0.3 }),
          }, 300000);
          const s = r2.json && r2.json.choices && r2.json.choices[0] && r2.json.choices[0].message && r2.json.choices[0].message.content;
          if (r2.status === 200 && s) { summary = String(s).trim(); ctxMsgs = [{ role: 'assistant', content: '【此前对话摘要】' + summary }, ...msgs.slice(-4)]; }
        } catch { /* 压缩失败按原文继续 */ }
      }
      try {
        if (CLI_AGENT.on) {
          const transcript = msgs.map(m => (m.role === 'user' ? '用户：' : '助手：') + String(m.content).slice(0, 1500)).slice(-12).join('\n\n');
          const cliPrompt = '【对话记录】\n' + transcript + '\n\n请直接回复用户的最后一条消息（用对话语言；如需要仍可输出 canvas / wf / skill 代码块，界面会自动渲染执行）。';
          const outp = await runCli(CLI_AGENT.which || 'claude', cliPrompt, sys);
          if (outp && outp.text) return send(res, 200, { ok: true, text: outp.text.replace(/\u0060\u0060\u0060look[\s\S]*?\u0060\u0060\u0060/g, '').trim() });
          return send(res, 200, { ok: false, error: 'CLI ' + ((outp && outp.error) || '调用失败') });
        }
        const apiMsgs = ctxMsgs.map(m => {
          let c = m.content;
          if (m.role === 'user' && Array.isArray(m.skillIds) && m.skillIds.length) { const ns = m.skillIds.map(skName).filter(Boolean); if (ns.length) c = `【本条消息加载技能：${ns.join('、')}】\n` + c; }
          const im = (m.imgs && m.imgs.length ? m.imgs : m.img ? [m.img] : []).filter(Boolean); return im.length ? { role: m.role, content: [{ type: 'text', text: c }, ...im.map(u => ({ type: 'image_url', image_url: { url: u } }))] } : { role: m.role, content: c };
        });
        let sseMode = false;
        const sendFinal = (obj) => { if (!sseMode) return send(res, 200, obj); try { res.write('data: ' + JSON.stringify({ type: 'done', ...obj }) + '\n\n'); return res.end(); } catch { } };
        let text = '', rthink = '', truncated = false;
        const chatBody = { model: ap.model || 'auto', messages: [{ role: 'system', content: sys }, ...apiMsgs], temperature: 0.8, chat_template_kwargs: { thinking: true } };
        if (body && body.stream === true && !CLI_AGENT.on) {
          sseMode = true;
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
          const up = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ap.key ? { Authorization: 'Bearer ' + ap.key } : {}) }, body: JSON.stringify({ ...chatBody, stream: true }) });
          if (!up.ok || !up.body) { const ej = await up.json().catch(() => null); return sendFinal({ ok: false, error: `大模型调用失败（${up.status}${ej && ej.error && ej.error.message ? '：' + ej.error.message : ''}）` }); }
          const dec = new TextDecoder(); let sbuf = '';
          for await (const ch of up.body) {
            sbuf += dec.decode(ch, { stream: true });
            let li;
            while ((li = sbuf.indexOf('\n')) !== -1) {
              const ln = sbuf.slice(0, li).trim(); sbuf = sbuf.slice(li + 1);
              if (!ln.startsWith('data:')) continue;
              const pl = ln.slice(5).trim();
              if (pl === '[DONE]') continue;
              try {
                const j = JSON.parse(pl); const c0 = j.choices && j.choices[0]; if (!c0) continue;
                if (c0.finish_reason === 'length') truncated = true;
                const d = c0.delta || {};
                if (d.reasoning_content) { rthink += d.reasoning_content; res.write('data: ' + JSON.stringify({ type: 'reason', t: String(d.reasoning_content) }) + '\n\n'); }
                if (d.content) { text += d.content; res.write('data: ' + JSON.stringify({ type: 'text', t: String(d.content) }) + '\n\n'); }
              } catch { }
            }
          }
          text = String(text).trim();
          if (!text && !rthink) return sendFinal({ ok: false, error: '大模型无响应' });
        } else {
          const r = await req2(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(ap.key ? { Authorization: 'Bearer ' + ap.key } : {}) },
            body: JSON.stringify(chatBody),
          }, 300000);
          const out = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message && r.json.choices[0].message.content;
          truncated = !!(r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].finish_reason === 'length');
          const rmsg = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message;
          rthink = rmsg ? String(rmsg.reasoning_content || rmsg.reasoning || '').trim() : '';
          if (r.status !== 200 || !out) return send(res, 200, { ok: false, error: `大模型调用失败（${r.status}${r.json && r.json.error && r.json.error.message ? '：' + r.json.error.message : ''}）` });
          text = String(out).trim();
        }
        /* 清理模型偶发泄露的模板控制符（<tool_call>、<|im_start|> 等），think 内容折叠为引用说明 */
        text = text.replace(/<\|[^|>\n]{1,24}\|>/g, '').replace(/<\/?tool_call>/g, '');
        if (!/<think>[\s\S]*?<\/think>/.test(text)) text = text.replace(/<\/?think>/g, '');
        text = text.replace(/^\s+/, '').trim();
        const lookResolve = (target) => {
          const t0 = String(target || '').trim().toLowerCase();
          if (!t0) return null;
          const hist = history.slice(0, 30);
          const pickImg = (e) => { for (const r of (e.results || [])) if (r.kind === 'image' && typeof r.name === 'string') return r; return null; };
          if (t0 === 'last' || t0 === '最近') { for (const e of hist) { const r = pickImg(e); if (r) return r; } return null; }
          if (/^n\d+$/.test(t0)) { try { const cvs = loadCanvas(chatProj.id); const n = ((cvs && cvs.nodes) || []).find(x => x.id === t0); for (const r of ((n && n.out) || [])) if (r.kind === 'image' && typeof r.name === 'string') return r; } catch { } return null; }
          const idx = parseInt(t0, 10);
          if (!isNaN(idx) && hist[idx]) return pickImg(hist[idx]);
          for (const e of hist) { if (String(e.id).toLowerCase().startsWith(t0) || String(e.featureTitle || '').toLowerCase().includes(t0) || (e.results || []).some(y => String(y.name).toLowerCase().includes(t0))) { const r = pickImg(e); if (r) return r; } }
          return null;
        };
        const fetchImg = async (rr) => {
          try {
            const qs = new URLSearchParams({ filename: rr.name, subfolder: rr.subfolder || '', type: 'output' });
            const up = await fetch(`${COMFY}/view?${qs}`, { signal: AbortSignal.timeout(30000) });
            if (!up.ok) return null;
            const buf = Buffer.from(await up.arrayBuffer());
            if (!buf.length || buf.length > 4.5 * 1024 * 1024) return null;
            return `data:${up.headers.get('content-type') || 'image/png'};base64,${buf.toString('base64')}`;
          } catch { return null; }
        };
        const loadedNames = [];
        if (!CLI_AGENT.on) {
          const convo = [{ role: 'system', content: sys }, ...apiMsgs];
          for (let round = 0; round < 4; round++) {
            const blocks = [...text.matchAll(/\u0060\u0060\u0060look\s*\n?([\s\S]*?)\u0060\u0060\u0060/g)];
            const skBlocks = [...text.matchAll(/\u0060\u0060\u0060skillload\s*\n?([\s\S]*?)\u0060\u0060\u0060/g)];
            if (!blocks.length && !skBlocks.length) break;
            if (skBlocks.length) {
              const loaded = [];
              for (const sb of skBlocks.slice(0, 3)) {
                let q = sb[1].trim(); let nm = q; try { const j = JSON.parse(q); nm = j.name || j.id || ''; } catch { }
                const s = allSkills.find(x => x.name === String(nm)) || allSkills.find(x => x.id === String(nm)) || allSkills.find(x => x.name.includes(String(nm)) && String(nm).length >= 2);
                if (s && !convo.some(mm => typeof mm.content === 'string' && mm.content.includes('【已加载技能】' + s.name))) { convo.push({ role: 'user', content: '【系统】已自动加载技能「' + s.name + '」，全文如下，请严格按它的流程与方法立刻继续完成用户的原始请求（不要向用户提及本条注入，也不要再输出 skillload 块）：\n' + String(s.content || '').slice(0, 4000) }); loaded.push(s.name); }
              }
              if (loaded.length) { loadedNames.push(...loaded); log('skillload: ' + loaded.join('、')); const rr2 = await req2(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ap.key ? { Authorization: 'Bearer ' + ap.key } : {}) }, body: JSON.stringify({ model: ap.model || 'auto', messages: convo, temperature: 0.8, chat_template_kwargs: { thinking: false } }) }, 300000); const t2 = rr2.json && rr2.json.choices && rr2.json.choices[0] && rr2.json.choices[0].message && rr2.json.choices[0].message.content; if (rr2.status === 200 && t2) { text = String(t2).trim(); const rm2 = rr2.json.choices[0].message; const rk2 = String((rm2 && (rm2.reasoning_content || rm2.reasoning)) || '').trim(); if (rk2) rthink = (rthink ? rthink + '\n\n' : '') + rk2; continue; } }
              break;
            }
            log(`look: 命中 ${blocks.length} 个 look 块`);
            const parts = [{ type: 'text', text: '【系统】' }];
            let nOk = 0;
            for (const b of blocks.slice(0, 3)) {
              let tg = b[1].trim(); try { const j = JSON.parse(tg); tg = j.target || j.id || ''; } catch { }
              const img = lookResolve(tg);
              const uri = img ? await fetchImg(img) : null;
              if (uri) { parts.push({ type: 'image_url', image_url: { url: uri } }); nOk++; }
              parts.push({ type: 'text', text: (nOk ? '' : `目标「${tg}」未取到图片。`) });
            }
            parts[0] = { type: 'text', text: `【系统】${nOk ? '已附上 ' + nOk + ' 张图片，请基于图片真实内容回答用户的问题，不要再输出 look 块。' : '未取到图片，请如实说明并正常回答，不要再输出 look 块。'}` };
            convo.push({ role: 'assistant', content: text });
            convo.push({ role: 'user', content: parts });
            const r3 = await req2(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ap.key ? { Authorization: 'Bearer ' + ap.key } : {}) }, body: JSON.stringify({ model: ap.model || 'auto', messages: convo, temperature: 0.8 }) }, 300000);
            const out3 = r3.json && r3.json.choices && r3.json.choices[0] && r3.json.choices[0].message && r3.json.choices[0].message.content;
            log(`look: 二轮 status=${r3.status} out=${!!out3} ${r3.status !== 200 ? JSON.stringify(r3.json && r3.json.error || r3.status).slice(0, 200) : ''}`);
            if (r3.status !== 200 || !out3) break;
            text = String(out3).trim();
          }
        } else { text = text.replace(/\u0060\u0060\u0060look[\s\S]*?\u0060\u0060\u0060/g, '').trim(); }
        text = text.replace(/\u0060\u0060\u0060skillload[\s\S]*?\u0060\u0060\u0060/g, '').replace(/^\s+/, '').trim();
        return sendFinal({ ok: true, text, compacted: !!summary, summary, truncated, think: rthink.slice(0, 4000), ...(loadedNames.length ? { loadedSkills: loadedNames } : {}) });
      } catch (e) { return sendFinal({ ok: false, error: '大模型无响应：' + e.message }); }
    }
    if (p === '/api/vram' && req.method === 'POST') {
      const body = await readBody(req);
      const act = body?.action;
      if (!STRATA && !VRAM_FREE_URL) return send(res, 200, { ok: true, strata: false });
      try { if (JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).vramAssist !== true) return send(res, 200, { ok: true, strata: false }); } catch { return send(res, 200, { ok: true, strata: false }); }
      const hdr = { 'Content-Type': 'application/json', ...(STRATA_KEY ? { Authorization: 'Bearer ' + STRATA_KEY } : {}) };
      const RESERVE = Number(process.env.STRATA_RESERVE_MIB || 18000);
      let vramMode = 'elastic'; try { const sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); if (sc.vramMode === 'unload') vramMode = 'unload'; } catch { }
      try {
        if (act === 'check') {
          if (!STRATA) return send(res, 200, { ok: true, strata: true, loaded: true, need_switch: false }); // 仅配置了自定义接口：不做状态探测，手动按钮可用
          const st = await req2(`${STRATA}/v1/status`, { method: 'GET', headers: STRATA_KEY ? { Authorization: 'Bearer ' + STRATA_KEY } : {} }, 8000);
          if (st.status !== 200) return send(res, 200, { ok: false, strata: false, code: st.status });
          if (st.json?.loaded === false) return send(res, 200, { ok: true, strata: true, loaded: false, free_mib: null, need_switch: false });
          const r = await req2(`${STRATA}/metrics`, { method: 'GET', headers: STRATA_KEY ? { Authorization: 'Bearer ' + STRATA_KEY } : {} }, 8000);
          const e = r.json?.engine || {};
          const v = e.vram || {};
          const fm = typeof v.vram_free_mib === 'number' ? v.vram_free_mib : e.vram_free_mib;
          if (r.status !== 200 || typeof fm !== 'number') return send(res, 200, { ok: false, strata: false, code: r.status });
          const reserve = typeof v.reserve_mib === 'number' ? v.reserve_mib : (typeof e.reserve_mib === 'number' ? e.reserve_mib : null);
          const already = reserve !== null ? reserve >= 4000 : fm > 8000;
          return send(res, 200, { ok: true, strata: true, loaded: true, free_mib: fm, need_switch: already ? false : fm < RESERVE - 4000 });
        }
        if (act === 'free') {
          if (VRAM_FREE_URL) {
            const r = await req2(VRAM_FREE_URL, { method: 'POST', headers: hdr, body: '{}' }, 320000);
            return send(res, 200, { ok: r.status === 200, custom: true, code: r.status, ...(r.json && r.json.error ? { error: r.json.error.message || '让位失败' } : {}) });
          }
          if (vramMode === 'unload') {
            const r = await req2(`${STRATA}/v1/unload`, { method: 'POST', headers: hdr, body: '{}' }, 320000);
            return send(res, 200, { ok: r.status === 200, unloaded: true, code: r.status, ...(r.json && r.json.error ? { error: r.json.error.message || '卸载失败' } : {}) });
          }
          const r = await req2(`${STRATA}/v1/vram`, { method: 'POST', headers: hdr, body: JSON.stringify({ reserve_mib: RESERVE }) }, 130000);
          return send(res, 200, { ok: r.status === 200, code: r.status, free_mib: r.json?.vram_free_mib, ...(r.json && r.json.error ? { error: r.json.error.message || '切换失败' } : {}) });
        }
        if (act === 'take') {
          try { await req2(`${COMFY}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }, 60000); } catch { }
          if (VRAM_TAKE_URL) {
            const r = await req2(VRAM_TAKE_URL, { method: 'POST', headers: hdr, body: '{}' }, 320000);
            return send(res, 200, { ok: r.status === 200, custom: true, code: r.status, ...(r.json && r.json.error ? { error: r.json.error.message || '恢复失败' } : {}) });
          }
          if (vramMode === 'unload') {
            const r = await req2(`${STRATA}/v1/load`, { method: 'POST', headers: hdr, body: '{}' }, 320000);
            return send(res, 200, { ok: r.status === 200, loaded: true, code: r.status, ...(r.json && r.json.error ? { error: r.json.error.message || '加载失败' } : {}) });
          }
          const r = await req2(`${STRATA}/v1/vram`, { method: 'POST', headers: hdr, body: JSON.stringify({ reserve_mib: 0 }) }, 130000);
          return send(res, 200, { ok: r.status === 200, code: r.status, free_mib: r.json?.vram_free_mib, ...(r.json && r.json.error ? { error: r.json.error.message || '收回失败' } : {}) });
        }
      } catch (e) { return send(res, 200, { ok: false, strata: false, error: e.message }); }
      return send(res, 400, { ok: false, error: 'unknown action' });
    }
    if (p === '/api/upload' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body?.name || !body?.b64) return send(res, 400, { ok: false, error: '缺 name/b64' });
      const nm = await uploadToComfy(String(body.name).replace(/[^\w.\-一-龥]/g, '_'), body.b64);
      return send(res, 200, { ok: true, name: nm });
    }
    if (p === '/api/wfpref' && req.method === 'POST') {
      const body = await readBody(req);
      const cat = String(body?.cat || ''), feat = String(body?.feat || '');
      if (!WF_CATS[cat]) return send(res, 200, { ok: false, error: '未知类别' });
      const pid = String(body?.id || new URL(req.url, 'http://x').searchParams.get('id') || '');
      const proj = loadProjects().projects.find(x => x.id === pid) || curProject();
      if (!feat) { delete proj.wfPrefs[cat]; persistProjects(); return send(res, 200, { ok: true, workflowPrefs: proj.wfPrefs }); }
      const f = FEATURES.find(x => x.id === feat && x.cat === cat);
      if (!f) return send(res, 200, { ok: false, error: '该类别下无此工作流' });
      proj.wfPrefs[cat] = feat;
      persistProjects();
      return send(res, 200, { ok: true, workflowPrefs: proj.wfPrefs });
    }
    if (p === '/api/canvas' && req.method === 'GET') { const u2 = new URL(req.url, 'http://x'); const pid = String(u2.searchParams.get('id') || ''); const ps = loadProjects(); const hit = ps.projects.find(x => x.id === pid); const cp = hit || curProject(); return send(res, 200, { ok: true, canvas: loadCanvas(hit ? cp.id : undefined), project: { id: cp.id, name: cp.name } }); }
    if (p === '/api/canvas' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body || !Array.isArray(body.nodes) || !Array.isArray(body.links)) return send(res, 400, { ok: false, error: '画布数据格式错误' });
      saveCanvas({ nodes: body.nodes, links: body.links, groups: Array.isArray(body.groups) ? body.groups.slice(0, 40) : [], view: body.view || { x: 0, y: 0, z: 1 }, seq: body.seq || 1 }, new URL(req.url, 'http://x').searchParams.get('id') || undefined);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/projects' && req.method === 'GET') { const ps = loadProjects(); return send(res, 200, { ok: true, current: ps.current, projects: ps.projects.sort((a, b) => b.updated - a.updated) }); }
    if (p === '/api/projects' && req.method === 'POST') {
      const body = await readBody(req);
      const ps = loadProjects();
      const act = body?.action;
      if (act === 'create') {
        const name = String(body?.name || '').trim().slice(0, 30) || '未命名项目';
        const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        ps.projects.push({ id, name, created: Date.now(), updated: Date.now() });
        ps.current = id; persistProjects();
      } else if (act === 'open') {
        if (!ps.projects.some(x => x.id === body?.id)) return send(res, 200, { ok: false, error: '项目不存在' });
        ps.current = String(body.id); persistProjects();
      } else if (act === 'rename') {
        const pr = ps.projects.find(x => x.id === body?.id); if (!pr) return send(res, 200, { ok: false, error: '项目不存在' });
        pr.name = String(body?.name || '').trim().slice(0, 30) || pr.name; persistProjects();
      } else if (act === 'delete') {
        if (ps.projects.length <= 1) return send(res, 200, { ok: false, error: '至少保留一个项目' });
        const idx = ps.projects.findIndex(x => x.id === body?.id); if (idx < 0) return send(res, 200, { ok: false, error: '项目不存在' });
        ps.projects.splice(idx, 1);
        try { fs.unlinkSync(canvasFile(String(body.id))); } catch { }
        if (ps.current === String(body.id)) ps.current = ps.projects[0].id;
        persistProjects();
      } else return send(res, 400, { ok: false, error: '未知操作' });
      return send(res, 200, { ok: true, current: ps.current, projects: ps.projects });
    }
    if (p === '/api/generate' && req.method === 'POST') {
      const body = await readBody(req);
      const f = featById[body.feature];
      if (!f) return send(res, 400, { ok: false, error: '未知功能: ' + body.feature });
      const p2 = body.params || {};
      // 上传文件
      const up = {};
      if (body.uploads) {
        if (body.uploads.image?.b64) up.image = await uploadToComfy(body.uploads.image.name || 'input.png', body.uploads.image.b64);
        if (body.uploads.image2?.b64) up.image2 = await uploadToComfy(body.uploads.image2.name || 'input2.png', body.uploads.image2.b64);
        if (body.uploads.image3?.b64) up.image3 = await uploadToComfy(body.uploads.image3.name || 'input3.png', body.uploads.image3.b64);
        for (let i = 4; i <= 9; i++) {
          if (body.uploads['image' + i]?.b64) up['image' + i] = await uploadToComfy(body.uploads['image' + i].name || `input${i}.png`, body.uploads['image' + i].b64);
        }
        for (const k of ['audio', 'audio2', 'audio3']) {
          if (body.uploads[k]?.b64) up[k] = await uploadToComfy(body.uploads[k].name || `${k}.mp3`, body.uploads[k].b64);
        }
        if (body.uploads.mask?.b64) up.mask = await uploadToComfy('mask_' + (body.uploads.mask.name || 'm.png'), body.uploads.mask.b64);
        for (const k of ['video', 'video2', 'video3']) {
          if (body.uploads[k]?.b64) up[k] = await uploadToComfy(body.uploads[k].name || `${k}.mp4`, body.uploads[k].b64);
        }
      }
      // 画布连线引用：上游输出文件 → 自动登记为输入（refs 覆盖同名 uploads）
      if (body.refs) for (const [slot, ref] of Object.entries(body.refs)) {
        if (ref && ref.name) up[slot] = await resolveRef(ref);
      }
      const builder = BUILD[f.kind];
      if (!builder) return send(res, 500, { ok: false, error: '构建器缺失' });
      if (up.image && !(p2.w > 0 && p2.h > 0)) { const d = await comfyImgDims(up.image); if (d) p2.srcDims = d; }
      const wf = builder(f, p2, up);
      const r = await comfyPost('/prompt', { prompt: wf, client_id: CLIENT_ID }, 30000);
      // 成功响应: {prompt_id, number, node_errors:{}} —— 空对象是正常情况，只有非空才算错误
      const hasNodeErr = r.json && r.json.node_errors && Object.keys(r.json.node_errors).length > 0;
      if (!r.json || !r.json.prompt_id || r.json.error || hasNodeErr || r.status !== 200) {
        // 优先提取 node_errors 里的具体原因（顶层 error.details 常为空串）
        let detail;
        if (hasNodeErr) {
          const msgs = [];
          for (const ne of Object.values(r.json.node_errors)) for (const e of (ne.errors || [])) {
            const cls = ne.class_type ? `[${ne.class_type}] ` : '';
            msgs.push(cls + e.message + (e.details ? `（${e.details}）` : ''));
          }
          detail = msgs.join('；').slice(0, 500);
        } else detail = r.json ? JSON.stringify(r.json.error || r.json).slice(0, 600) : ('HTTP ' + r.status + ' ' + r.text.slice(0, 300));
        return send(res, 502, { ok: false, error: 'ComfyUI 拒绝任务: ' + detail });
      }
      const id = r.json.prompt_id;
      history.unshift({
        id, feature: f.id, featureTitle: f.title, cat: f.cat,
        params: summarizeParams(f, p2), status: 'running', createdAt: now(), results: [],
        ...(body.nodeRef && typeof body.nodeRef === 'object' ? { nodeRef: { proj: String(body.nodeRef.proj || '').slice(0, 40), node: String(body.nodeRef.node || '').slice(0, 16), label: String(body.nodeRef.label || '').slice(0, 40) } } : {}),
      });
      saveHistory();
      return send(res, 200, { ok: true, id });
    }
    if (p === '/api/tasks' && req.method === 'GET') {
      const t0 = Date.now();
      const run = history.filter(e => e.status === 'running').map(e => ({ id: String(e.id).slice(0, 12), title: e.featureTitle, createdAt: e.createdAt, nodeRef: e.nodeRef }));
      const tsOf = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; };
      const rec = history.filter(e => e.status !== 'running' && t0 - tsOf(e.doneAt || e.createdAt) < 3600e3).slice(0, 20).map(e => ({ id: String(e.id).slice(0, 12), title: e.featureTitle, status: e.status, createdAt: e.createdAt, doneAt: e.doneAt, error: e.error ? String(e.error).slice(0, 140) : undefined, nodeRef: e.nodeRef }));
      return send(res, 200, { ok: true, running: run, recent: rec });
    }
    if (p.startsWith('/api/status/') && req.method === 'GET') {
      const id = p.slice(12);
      // 1) 已解析过的结果
      let st = jobState.get(id);
      if (st && st.done && st.results) return send(res, 200, { ok: true, status: st.error ? 'error' : 'done', results: st.results, error: st.error });
      // 2) WS 报错过
      if (st && st.error && !st.results) {
        const e = findEntry(id); if (e && e.status === 'running') { e.status = 'error'; e.error = st.error; e.doneAt = now(); saveHistory(); }
        return send(res, 200, { ok: true, status: 'error', error: st.error });
      }
      // 3) 查 ComfyUI history（权威）
      let recErr = false;
      const rec = await reconcile(id).catch(() => { recErr = true; return null; });
      if (rec && rec.status) {
        jobState.set(id, { done: true, results: rec.results, error: rec.error, ts: Date.now() });
        return send(res, 200, { ok: true, status: rec.status, results: rec.results, error: rec.error });
      }
      // 4) 队列状态 + 进度
      let pos = null, running = false, qok = true;
      try {
        const q = await comfyGet('/queue', 5000);
        const run = (q.json?.queue_running || []).some(i => i[1] === id);
        const idx = (q.json?.queue_pending || []).findIndex(i => i[1] === id);
        running = run; pos = idx >= 0 ? idx + 1 : null;
      } catch { qok = false; /* comfy 暂时不可达 */ }
      const e0 = findEntry(id);
      let age = e0 && e0.createdAt ? Date.now() - new Date(e0.createdAt).getTime() : 0;
      if (!e0) {
        // 服务重启导致本地记录丢失的任务：从首次查询计时，超 15 秒仍不在队列/历史即判丢失
        if (!st || !st.firstSeen) jobState.set(id, { firstSeen: Date.now(), ts: Date.now() });
        else age = Date.now() - st.firstSeen;
      }
      // WS 已报成功、正在等 /history 落库：视为收尾中（超 60s 仍无历史则按丢失处理）
      if (st && st.done && !st.error && age <= 60000) return send(res, 200, { ok: true, status: 'running', progress: 99 });
      const pr = prog.get(id);
      const stale = pr && Date.now() - pr.ts > 30000;
      if ((!pr || stale) && !running && pos === null) {
        // 不在队列也不在历史：刚提交宽容 15 秒；更久判定丢失（被移出队列 / ComfyUI 重启清了历史）
        if (qok && !recErr && age > 15000) {
          const lostMsg = '任务在 ComfyUI 中已丢失（可能被移出队列或 ComfyUI 已重启），请重试';
          jobState.set(id, { done: true, error: lostMsg, ts: Date.now() });
          if (e0 && e0.status === 'running') { e0.status = 'error'; e0.error = lostMsg; e0.doneAt = now(); saveHistory(); }
          return send(res, 200, { ok: true, status: 'error', error: lostMsg });
        }
        return send(res, 200, { ok: true, status: 'queued', progress: 0 });
      }
      return send(res, 200, {
        ok: true, status: running ? 'running' : 'queued',
        progress: pr && pr.max ? Math.round(pr.value / pr.max * 100) : 0,
        pos,
      });
    }
    if (p === '/api/optimize' && req.method === 'POST') {
      const body = await readBody(req);
      const input = String(body?.prompt || '').trim();
      if (!input) return send(res, 400, { ok: false, error: '请先输入要优化的提示词' });
      const ap2 = activeAgent(); if (!ap2) return send(res, 200, { ok: false, error: '未配置对话模型（设置里填 Strata）' });
      const zh = body?.lang === 'zh';
      const sysT = zh
        ? '你是 AI 绘图提示词工程师。把用户的描述改写优化成高质量中文绘图提示词：保留全部意图与专有名词，补充主体细节、风格、材质、光线、构图与画质描述，写成一段连贯可直接使用的提示词。只输出提示词本身，不要任何解释或引号。'
        : "You are an AI image-prompt engineer. Rewrite the user's description into a high-quality English image-generation prompt: keep every intent and proper noun, enrich subject details, art style, medium, lighting, composition and quality tags; 80-160 words, a natural opening sentence followed by comma-separated phrases. Output ONLY the prompt text, no explanations, no quotes.";
      try {
        const base2 = normBase(ap2.url);
        const r2 = await req2(`${base2}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ap2.key ? { Authorization: 'Bearer ' + ap2.key } : {}) }, body: JSON.stringify({ model: ap2.model || 'auto', messages: [{ role: 'system', content: sysT }, { role: 'user', content: input.slice(0, 2000) }], temperature: 0.7, chat_template_kwargs: { thinking: false } }) }, 90000);
        const msg2 = r2.json && r2.json.choices && r2.json.choices[0] && r2.json.choices[0].message;
        let out2 = msg2 && String(msg2.content || '').trim();
        if (r2.status !== 200 || !out2) return send(res, 200, { ok: false, error: '模型无响应，请重试一次' });
        out2 = out2.replace(/^["'`\s]+|["'`\s]+$/g, '').slice(0, 4000);
        if (out2.length < 40) return send(res, 200, { ok: false, error: '模型输出过短，请重试一次' });
        return send(res, 200, { ok: true, text: out2 });
      } catch { return send(res, 200, { ok: false, error: '优化请求失败' }); }
    }
    if (p === '/api/autocheck' && req.method === 'POST') {
      const body = await readBody(req);
      if (CLI_AGENT.on) return send(res, 200, { ok: false, skip: 'CLI 模式' });
      const ap2 = activeAgent(); if (!ap2) return send(res, 200, { ok: false, skip: '未配置模型' });
      const proj2 = loadProjects().projects.find(x => x.id === String(body?.canvasId || '')) || curProject();
      let cvs2 = null; try { cvs2 = loadCanvas(proj2.id); } catch { }
      const parts = [];
      const imgsIn = (body?.images && typeof body.images === 'object') ? body.images : null;
      for (const tid of (Array.isArray(body?.targets) ? body.targets : []).slice(0, 3)) {
        let rr = imgsIn && imgsIn[String(tid)] && imgsIn[String(tid)].name ? { name: String(imgsIn[String(tid)].name), subfolder: String(imgsIn[String(tid)].subfolder || '') } : null;
        if (!rr) {
          const nd = ((cvs2 && cvs2.nodes) || []).find(x => x.id === String(tid));
          rr = nd && (nd.out || []).find(o => o.kind === 'image' && typeof o.name === 'string');
        }
        if (!rr) continue;
        try {
          const qs = new URLSearchParams({ filename: rr.name, subfolder: rr.subfolder || '', type: 'output' });
          const up = await fetch(`${COMFY}/view?${qs}`, { signal: AbortSignal.timeout(30000) });
          if (!up.ok) continue;
          const buf = Buffer.from(await up.arrayBuffer());
          if (!buf.length || buf.length > 4.5 * 1024 * 1024) continue;
          parts.push({ type: 'image_url', image_url: { url: `data:${up.headers.get('content-type') || 'image/png'};base64,${buf.toString('base64')}` } });
        } catch { }
      }
      if (!parts.length) return send(res, 200, { ok: false, skip: '无图片' });
      const ctx = String(body?.context || '').slice(0, 800);
      parts.unshift({ type: 'text', text: `你是图片质检员。用户需求：${ctx || '按提示词出图'}。检查所附生成图片：①人物/手部等结构崩坏 ②文字乱码错字 ③内容与需求不符。只输出一个 JSON（不要代码块、不要其他文字）：没问题输出 {"ok":true}；有问题输出 {"ok":false,"issue":"一句话问题","fix":"修改后的完整绘图提示词"}` });
      const base2 = normBase(ap2.url);
      const r2 = await req2(`${base2}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ap2.key ? { Authorization: 'Bearer ' + ap2.key } : {}) }, body: JSON.stringify({ model: ap2.model || 'auto', messages: [{ role: 'user', content: parts }], max_tokens: 1500, temperature: 0.2, chat_template_kwargs: { thinking: false } }) }, 120000);
      const msgA = r2.json && r2.json.choices && r2.json.choices[0] && r2.json.choices[0].message;
      const out2 = msgA && (String(msgA.content || '').trim() || String(msgA.reasoning_content || '').trim());
      if (r2.status !== 200 || !out2) return send(res, 200, { ok: false, skip: '模型无响应' });
      try {
        const j = JSON.parse(String(out2).match(/\{[\s\S]*\}/)[0]);
        return send(res, 200, { ok: true, result: { ok: !!j.ok, issue: String(j.issue || '').slice(0, 200), fix: String(j.fix || '').slice(0, 2000) } });
      } catch { return send(res, 200, { ok: false, skip: '解析失败' }); }
    }
    if (p === '/api/cliagent' && req.method === 'GET') {
      const avail = {};
      for (const k of ['claude', 'codex', 'dsh']) { try { const sp = cliSpec(k); const r = cp.spawnSync(sp.cmd, sp.args0.concat(['--version']), { timeout: 15000, stdio: 'ignore' }); avail[k] = !r.error && r.status === 0; } catch { avail[k] = false; } }
      return send(res, 200, { ok: true, on: !!CLI_AGENT.on, which: CLI_AGENT.which, model: CLI_AGENT.model || '', available: avail });
    }
    if (p === '/api/cliagent' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body?.on === 'boolean') CLI_AGENT.on = body.on;
      if (['claude', 'codex', 'dsh'].includes(body?.which)) CLI_AGENT.which = body.which;
      if (typeof body?.model === 'string') CLI_AGENT.model = body.model.trim().slice(0, 80);
      let sc = {}; try { sc = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { }
      sc.cliAgent = { on: CLI_AGENT.on, which: CLI_AGENT.which, model: CLI_AGENT.model };
      try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(sc)); } catch { }
      return send(res, 200, { ok: true, on: CLI_AGENT.on, which: CLI_AGENT.which });
    }
    if (p === '/api/voices' && req.method === 'GET') {
      try {
        const r = await fetch(`${COMFY}/object_info/UnifiedTTSTextNode`, { signal: AbortSignal.timeout(30000) });
        const j = await r.json();
        const spec = j && j.UnifiedTTSTextNode && ((j.UnifiedTTSTextNode.input || {}).required || {});
        let list = spec && spec.narrator_voice ? spec.narrator_voice[0] : null;
        if (!Array.isArray(list)) list = [];
        return send(res, 200, { ok: true, voices: list.filter(v => String(v).toLowerCase().endsWith('.wav')) });
      } catch (e) { return send(res, 200, { ok: false, voices: [], error: String(e && e.message || e) }); }
    }
    if (p === '/api/file' && req.method === 'GET') {
      const name = u.searchParams.get('name');
      const sub = u.searchParams.get('subfolder') || '';
      const type = u.searchParams.get('type') || 'output';
      if (!name) return send(res, 400, 'need name');
      const qs = new URLSearchParams({ filename: name, subfolder: sub, type });
      // Range 透传：视频拖动进度条需要 206 分段响应
      const fh = {};
      if (req.headers.range) fh.Range = req.headers.range;
      const upstream = await fetch(`${COMFY}/view?${qs}`, { headers: fh, signal: AbortSignal.timeout(300000) });
      if (!upstream.ok && upstream.status !== 206) return send(res, upstream.status, 'file not found');
      const ct = upstream.headers.get('content-type') || 'application/octet-stream';
      const headers = { 'Content-Type': ct, 'Accept-Ranges': 'bytes', 'Cache-Control': type === 'output' ? 'public, max-age=86400' : 'no-cache' };
      const cl = upstream.headers.get('content-length');
      if (cl) headers['Content-Length'] = cl; // 206 响应必须显式长度（不能用 chunked）
      const cr = upstream.headers.get('content-range');
      if (cr) headers['Content-Range'] = cr;
      if (u.searchParams.get('download')) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(name)}"`;
      res.writeHead(upstream.status, headers);
      const reader = upstream.body.getReader();
      const pump = async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) { res.end(); break; }
          if (!res.write(Buffer.from(value))) await new Promise(r => res.once('drain', r));
        }
      };
      pump().catch(() => res.destroy());
      return;
    }
    if (p.startsWith('/api/cancel/') && req.method === 'POST') {
      const id = p.slice(12);
      // 已完成的任务：直接收下结果，不算取消
      try {
        const rec = await reconcile(id);
        if (rec && rec.status === 'done') {
          jobState.set(id, { done: true, results: rec.results, ts: Date.now() });
          return send(res, 200, { ok: true, alreadyDone: true, results: rec.results });
        }
      } catch { /* comfy 不可达时走正常取消 */ }
      let removed = false;
      try {
        const q = await comfyGet('/queue', 5000);
        const pend = (q.json?.queue_pending || []).find(i => i[1] === id);
        if (pend) { await req2(`${COMFY}/queue`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remove: [id] }) }, 5000); removed = true; }
      } catch { }
      try { await req2(`${COMFY}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: id }) }, 5000); } catch { }
      jobState.set(id, { done: true, error: '已手动取消', ts: Date.now() });
      prog.delete(id);
      const e = findEntry(id);
      if (e && e.status === 'running') { e.status = 'error'; e.error = '已手动取消'; e.doneAt = now(); saveHistory(); }
      return send(res, 200, { ok: true, removed });
    }
    if (p === '/api/history' && req.method === 'GET') {
      const feat = u.searchParams.get('feature');
      const limit = Math.min(+u.searchParams.get('limit') || 60, 200);
      let list = history;
      if (feat) list = list.filter(e => e.feature === feat);
      return send(res, 200, { ok: true, history: list.slice(0, limit) });
    }
    if (p.startsWith('/api/history/') && req.method === 'DELETE') {
      const id = p.slice(13);
      const i = history.findIndex(e => e.id === id);
      if (i >= 0) { history[i].status = 'deleted'; history.splice(i, 1); saveHistory(); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/retry-sweep' && req.method === 'POST') { // 手动对账 running 条目
      const run = history.filter(e => e.status === 'running').slice(0, 20);
      for (const e of run) await reconcile(e.id).catch(() => { });
      return send(res, 200, { ok: true, swept: run.length });
    }

    /* ---------- 静态 ---------- */
    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    let fp = path.normalize(path.join(PUB, p === '/' ? 'index.html' : p));
    if (!fp.startsWith(PUB)) return send(res, 403, 'forbidden');
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) fp = path.join(PUB, 'index.html');
    const ext = path.extname(fp).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(fp).pipe(res);
  } catch (e) {
    const code = e.statusCode || (e.name === 'TimeoutError' ? 504 : 500);
    log('ERR', p, e.message);
    try { send(res, code, { ok: false, error: e.message }); } catch { }
  }
});

/* 启动 */
if (process.env.STUDIO_TEST) { module.exports = { BUILD, FEATURES, featById, parseOutputs }; }
else {
fs.mkdirSync(DATA_DIR, { recursive: true });
loadHistory();
// 启动对账：把 running 状态的历史条目与 ComfyUI 对账
setTimeout(async () => {
  const run = history.filter(e => e.status === 'running').slice(0, 30);
  for (const e of run) await reconcile(e.id).catch(() => { });
}, 2500);
connectWS();
server.listen(PORT, () => log(`Comfy Studio listening on :${PORT} → ${COMFY}`));
}
