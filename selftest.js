/* 工作流自检：构建 10 个功能的工作流 + 链接完整性 + 模型名与 ComfyUI 枚举比对（不提交生成任务） */
process.env.STUDIO_TEST = '1';
const { BUILD, FEATURES } = require('/app/server.js');

const COMBO_FIELDS = {
  CheckpointLoaderSimple: 'ckpt_name', UNETLoader: 'unet_name', VAELoader: 'vae_name',
  CLIPLoader: 'clip_name', DualCLIPLoader: ['clip_name1', 'clip_name2'], LoraLoader: 'lora_name',
  LoraLoaderModelOnly: 'lora_name', UpscaleModelLoader: 'model_name', LoadImage: 'image',
  ControlNetLoader: 'control_net_name',
  'PortraitMaster_中文版': ['镜头类型', '性别', '体型', '眼睛颜色', '面部表情', '脸型', '发型', '头发颜色', '胡子', '灯光类型', '灯光方向', '提高照片真实感'],
  QwenImagePromptOptimizer: ['文生图模型', '图生图模型', '视觉模型', '输出语言', '种子模式', '卸载模型'],
  MiniMaxH3ReferenceToVideo: 'ref_image_size',
};

(async () => {
  const oi = await (await fetch((process.env.COMFY_URL || 'http://comfyui:8188') + '/object_info')).json();
  const enums = {};
  for (const [node, fields] of Object.entries(COMBO_FIELDS)) {
    if (!oi[node]) { console.log('!! 节点不存在于 ComfyUI:', node); continue; }
    for (const f of [].concat(fields)) {
      const def = (oi[node].input.required[f] || [])[0];
      if (Array.isArray(def)) for (const v of def) if (typeof v === 'string') (enums[node + ':' + f] ||= new Set()).add(v);
    }
  }
  let fail = 0;
  // 动态组合（COMFY_DYNAMICCOMBO_V3）的条件子输入拍平进合法集（如 TencentImageToModelNode.generate_type→pbr）
  const dynExtras = new Set();
  for (const [cls, def] of Object.entries(oi)) for (const grp of ['required', 'optional']) for (const [k, spec] of Object.entries((def.input || {})[grp] || {})) {
    const opts = Array.isArray(spec) && Array.isArray(spec[1]) === false ? spec[1]?.options : null;
    if (Array.isArray(opts)) for (const opt of opts) if (opt && typeof opt === 'object' && opt.key && opt.inputs)
      for (const kk of Object.keys(opt.inputs.required || {})) dynExtras.add(`${cls}.${kk}`);
  }
  for (const f of FEATURES) {
    if (f.canvasOnly) continue; // 画布专用伪特征（如图片对比）不走生成构建
    const combos = [];
    for (const m of (f.models || [{}])) combos.push({ model: m.v });
    for (const l of (f.loras || [])) combos.push({ lora: l.v, loraStrength: 0.8 });
    if (f.quickLora) combos.push({ quick: true });
    if (f.kind === 'describe') combos.push({ task: 'zh_vision' }, { task: 'caption' });
    if (['h3Video', 'h3T2V', 'h3RefV'].includes(f.kind)) combos.push({ turbo: true }, { turbo: false });
    if (!combos.length) combos.push({});
    for (const extra of combos) {
      const p = {
        model: f.models?.[0]?.v, prompt: 'a test cat', negative: 'bad', w: f.ratios ? f.ratios[0][1] : 1024,
        h: f.ratios ? f.ratios[0][2] : 1024, steps: f.defaults?.steps || 20, cfg: f.defaults?.cfg || 7,
        sampler: f.defaults?.sampler || 'euler', scheduler: f.defaults?.scheduler || 'simple',
        batch: 1, seed: 123, seedFixed: true, frames: f.defaults?.frames || 49, fps: 16,
        scale: f.defaults?.scale || 2, srcW: 800, srcH: 600, guidance: f.defaults?.guidance || 3.5, shift: 3.1, ...extra,
      };
      const up = { image: f.inputs?.image ? 'uploaded_test.png' : undefined, mask: f.inputs?.mask ? 'mask_test.png' : undefined };
      if (typeof f.inputs?.image === 'number' && f.inputs.image >= 2) up.image2 = 'uploaded_test2.png';
      if (typeof f.inputs?.image === 'number' && f.inputs.image >= 3) up.image3 = 'uploaded_test3.png';
      if (f.inputs?.video) up.video = 'uploaded_test.mp4';
      if (f.inputs?.audio) { up.audio = 'uploaded_ref1.mp3'; up.audio2 = 'uploaded_ref2.wav'; up.audio3 = 'uploaded_ref3.mp4'; }
      let wf;
      try { wf = BUILD[f.kind](f, p, up); } catch (e) { console.log(`✗ ${f.id}${extra.lora ? '+lora' : ''}${extra.quick ? '+quick' : ''} 构建失败:`, e.message); fail++; continue; }
      const ids = new Set(Object.keys(wf));
      const errs = [];
      // 链接完整性 + 端口类型匹配 + 枚举校验
      const inSpec = (cls, k) => {
        const io = (oi[cls] || {}).input || {};
        return (io.required && io.required[k]) || (io.optional && io.optional[k]) || null;
      };
      for (const [id, n] of Object.entries(wf)) {
        if (!oi[n.class_type]) errs.push(`节点类型不存在: ${n.class_type}`);
        for (const [k, v] of Object.entries(n.inputs)) {
          const dynOk = (cls, key) => { const dot = key.indexOf('.'); if (dot < 0) return false; const bs = inSpec(cls, key.slice(0, dot)); const s = bs ? JSON.stringify(bs) : ''; return s.includes('AUTOGROW_V3') || s.includes('DYNAMICCOMBO_V3'); };
          if (oi[n.class_type] && !inSpec(n.class_type, k) && !dynOk(n.class_type, k) && !dynExtras.has(n.class_type + '.' + k)) errs.push(`${id}(${n.class_type}) 输入名不存在: ${k}`);
          if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number') {
            if (!ids.has(v[0])) { errs.push(`${id}.${k} 指向不存在的节点 ${v[0]}`); continue; }
            const src = wf[v[0]].class_type;
            if (oi[src] && oi[n.class_type]) {
              const outs = oi[src].output || [];
              const ot = outs[v[1]];
              if (!ot) errs.push(`${id}.${k} 源端口越界: ${src}[${v[1]}] 共 ${outs.length} 个输出`);
              else {
                const spec = inSpec(n.class_type, k);
                const it = spec ? (Array.isArray(spec) ? spec[0] : spec.type || spec[0]) : null;
                if (it) {
                  const itStr = Array.isArray(it) ? '*' : String(it); // 枚举输入接连线视为通配，交由运行时
                  // 新版 ComfyUI 联合类型写成逗号串，如 "MESH,FILE_3D_GLB,..."
                  const okType = itStr === '*' || ot === '*' || itStr === 'COMFY_MATCHTYPE_V3' || (itStr.includes(',') ? itStr.split(',').includes(ot) : itStr === ot);
                  if (!okType) errs.push(`${id}.${k} 类型不匹配: ${ot} → ${n.class_type} 需要 ${itStr}`);
                }
              }
            }
          }
          const ef = enums[n.class_type + ':' + k];
          if (ef && typeof v === 'string' && !['uploaded_test.png', 'mask_test.png', 'uploaded_test2.png', 'uploaded_test3.png', 'uploaded_test.mp4'].includes(v) && !ef.has(v)) errs.push(`${id}.${k} 模型名不在枚举: ${v}`);
        }
      }
      // 终端可达（Save* 或输出型文本节点）
      const isTerm = n => n.class_type.startsWith('Save') || n.class_type === 'VHS_VideoCombine' || n.class_type === 'ShowText|pysssss' || n.class_type === 'WD14Tagger|pysssss';
      const term = Object.values(wf).find(isTerm);
      if (!term) errs.push('没有终端输出节点');
      const used = new Set();
      const walk = (id) => {
        if (used.has(id)) return; used.add(id);
        const visit = (v) => {
          if (Array.isArray(v)) { if (typeof v[0] === 'string') walk(v[0]); }
          else if (v && typeof v === 'object') Object.values(v).forEach(visit); // autogrow 嵌套容器
        };
        for (const v of Object.values(wf[id].inputs)) visit(v);
      };
      Object.keys(wf).filter(k => isTerm(wf[k])).forEach(walk);
      const orphans = [...ids].filter(i => !used.has(i));
      if (orphans.length) errs.push('孤儿节点: ' + orphans.join(','));
      const tag = `${extra.model ? ' [' + extra.model.split('/').pop().slice(0, 24) + ']' : ''}${extra.lora ? ' +LoRA:' + extra.lora.split('/').pop().slice(0, 22) : ''}${extra.quick ? ' +极速' : ''}`;
      if (errs.length) { console.log(`✗ ${f.id}${tag}`); errs.forEach(e => console.log('   -', e)); fail++; }
      else console.log(`✓ ${f.id}${tag}  (${ids.size} 节点)`);
    }
  }
  console.log(fail ? `\n${fail} 项失败` : '\n全部通过');
  process.exit(fail ? 1 : 0);
})();
