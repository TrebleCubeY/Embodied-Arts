// 操作者入口。
//
// 只做一件事：把 appearance.js 的字段摊成能现场调的控件，改完立刻生效。
//
// 三条边界：
//  - **展览模式不建这个节点**（调用方决定），不是 hidden、不是 opacity 0。
//    需求原话是"鼠标经过也不显露"，靠 CSS 藏总会有漏网的快捷键和焦点环。
//  - 面板不持有一份自己的参数副本，每次改动都交回调用方，由它统一 apply。
//    两份副本是"改了没反应"和"刷新又变回去"的唯一来源。
//  - 预设文件只影响表现层：导出里没有状态帧、没有驱动档、没有播放时钟。

import {
  PRESETS,
  FIELDS,
  toJSON,
  fromJSON,
  saveNamed,
  namedList,
  loadNamed,
} from './appearance.js';

const TONE_LABEL = {
  charcoal: '炭灰 · 网格面',
  paper: '纸白 · 深线',
  wire: '线框 · 无面',
  blue: '蓝 · 冷网格',
  dark: '炭灰',
  graphite: '石墨',
  grid: '网格 · 三平面',
  solid: '纯色 · 改版前',
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function field(cfg, id, unit) {
  const spec = FIELDS[id];
  return `${cfg[id]}${unit ?? spec.unit ?? ''}`;
}

/**
 * @param host  挂载点（#operator）
 * @param cfg   当前外观配置
 * @param layout 当前版式（both 视图才用）
 * @param onChange(cfg) 配色或场景变了
 * @param onLayout(layout) 版式变了
 */
export function createOperator(host, { cfg, layout, onChange, onLayout }) {
  host.hidden = false;
  host.replaceChildren();

  // 控件的注册表：sync() 要按 id 回写，所以必须先声明再建控件。
  // （放在函数末尾的 return 之后会踩 TDZ —— 建第一个 select 时就报错。）
  const selects = {};
  const ranges = {};
  const checks = {};

  const wrap = el('details', 'op');
  // 默认收起：操作台本身是"看着画面调"，面板铺开会压掉右屏一半。
  // 需要调的时候点一下标题，CSS 会给画面让出宽度（见 styles.css 的 :has 那条）。
  wrap.open = false;

  const head = el('summary', 'op-head');
  head.append(el('b', null, '外观'), el('em', null, '仅影响屏幕'));
  wrap.append(head);

  const body = el('div', 'op-body');

  // ───────────────────────────── 预设
  const presetRow = el('div', 'op-presets');
  const presetBtns = Object.entries(PRESETS).map(([key, p]) => {
    const b = el('button', 'op-pbtn', p.label);
    b.type = 'button';
    b.title = p.note ?? '';
    b.dataset.preset = key;
    b.addEventListener('click', () => {
      onChange?.({ ...cfg, ...p, preset: key }, { fromPreset: key });
    });
    presetRow.append(b);
    return b;
  });
  body.append(section('预设', presetRow));

  // ───────────────────────────── 配色
  const colors = el('div', 'op-grid');
  colors.append(
    select('左屏', 'twin', cfg.twin, FIELDS.twin.values, (v) => commit({ twin: v })),
    select('右屏', 'code', cfg.code, FIELDS.code.values, (v) => commit({ code: v })),
    select('机身', 'body', cfg.body, FIELDS.body.values, (v) => commit({ body: v })),
    select('房间', 'backdrop', cfg.backdrop, FIELDS.backdrop.values, (v) =>
      commit({ backdrop: v }),
    ),
    select('红强调', 'accent', cfg.accent, FIELDS.accent.values, (v) => commit({ accent: v })),
  );
  body.append(section('配色', colors));

  // ───────────────────────────── 场景
  const scene = el('div', 'op-scene');
  for (const id of ['spacing', 'lineWidth', 'fill', 'lighting', 'lamp', 'azimuth', 'elevation', 'zoom']) {
    scene.append(range(id, cfg[id], (v) => commit({ [id]: v })));
  }
  body.append(section('场景', scene));

  const toggles = el('div', 'op-toggles');
  for (const id of ['grid', 'cube', 'shadow']) {
    toggles.append(check(id, FIELDS[id].label, cfg[id], (v) => commit({ [id]: v })));
  }
  body.append(section('显示', toggles));

  // ───────────────────────────── 版式（只在单屏双栏里有效）
  const layoutBox = el('div', 'op-scene');
  const layoutInputs = {};
  if (layout) {
    for (const [id, spec] of Object.entries({
      seam: { label: '中缝', min: 0, max: 220, step: 1, unit: ' px' },
      split: { label: '左屏占比', min: 35, max: 65, step: 1, unit: '%' },
      yawL: { label: '左屏偏航', min: -70, max: 70, step: 1, unit: '°' },
      yawR: { label: '右屏偏航', min: -70, max: 70, step: 1, unit: '°' },
      pitch: { label: '俯仰', min: -48, max: 48, step: 1, unit: '°' },
    })) {
      const wrapRow = rangeRaw(id, spec.label, spec, layout[id], (v) => {
        const next = { ...layout, [id]: v };
        // 镜像联动：左右偏航互为相反数。斜摆的时候两边朝内收才像"一本书"，
        // 同向翻是一块板 —— 现场试一次就知道，默认联动。
        if (next.linked && (id === 'yawL' || id === 'yawR')) {
          next[id === 'yawL' ? 'yawR' : 'yawL'] = -v;
        }
        layoutInputs[id].set(v);
        if (id !== 'split' && id !== 'seam') {
          const other = id === 'yawL' ? 'yawR' : id === 'yawR' ? 'yawL' : null;
          if (other) layoutInputs[other].set(next[other]);
        }
        onLayout?.(next);
      });
      layoutInputs[id] = wrapRow;
      layoutBox.append(wrapRow.node);
    }
    const linkRow = check('linked', '左右镜像联动', !!layout.linked, (v) =>
      onLayout?.({ ...layout, linked: v }),
    );
    layoutBox.append(linkRow);
    layoutInputs.linked = { set() {} };
  }
  if (layout) body.append(section('版式 · 单屏双栏', layoutBox));

  // ───────────────────────────── 预设文件
  const files = el('div', 'op-files');
  const nameInput = el('input', 'op-name');
  nameInput.type = 'text';
  nameInput.placeholder = '预设名';
  nameInput.value = '现场';
  const saveBtn = el('button', 'op-btn', '命名保存');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', () => {
    const list = saveNamed(nameInput.value.trim() || '现场', cfg);
    note.textContent = `已保存：${list.join(' / ')}`;
  });

  const exportBtn = el('button', 'op-btn', '导出 JSON');
  exportBtn.type = 'button';
  exportBtn.addEventListener('click', () => {
    const text = toJSON(cfg, layout);
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `appearance-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    note.textContent = '已导出';
  });

  const importInput = el('input', 'op-file');
  importInput.type = 'file';
  importInput.accept = 'application/json,.json';
  importInput.addEventListener('change', async () => {
    const f = importInput.files?.[0];
    if (!f) return;
    try {
      const { config, layout: lay } = fromJSON(await f.text());
      onChange?.(config, { fromFile: f.name });
      if (lay) onLayout?.(lay);
      note.textContent = `已载入 ${f.name}`;
    } catch (err) {
      note.textContent = `读不了这份预设：${err?.message ?? err}`;
    }
    importInput.value = '';
  });

  const resetBtn = el('button', 'op-btn', '重置');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => {
    onChange?.({ ...PRESETS.exhibition, preset: 'exhibition' }, { fromPreset: 'exhibition' });
    note.textContent = '已回到展览默认';
  });

  // 命名预设的回读：有就列出来，点一下即用
  const named = namedList();
  if (named.length) {
    const row = el('div', 'op-presets');
    for (const name of named) {
      const b = el('button', 'op-pbtn', name);
      b.type = 'button';
      b.addEventListener('click', () => {
        const saved = loadNamed(name);
        if (saved) {
          onChange?.(saved, { fromNamed: name });
          note.textContent = `已载入 ${name}`;
        }
      });
      row.append(b);
    }
    files.append(row);
  }

  const fileRow = el('div', 'op-row');
  fileRow.append(nameInput, saveBtn);
  files.append(fileRow);
  const fileRow2 = el('div', 'op-row');
  fileRow2.append(exportBtn, importInput, resetBtn);
  files.append(fileRow2);
  body.append(section('预设文件', files));

  const note = el('p', 'op-note');
  body.append(note);

  wrap.append(body);
  host.append(wrap);

  // ───────────────────────────── 同步（外部改了参数要回写控件）

  function sync(next) {
    Object.assign(cfg, next);
    presetBtns.forEach((b) => b.classList.toggle('on', b.dataset.preset === cfg.preset));
    for (const [id, node] of Object.entries(selects)) node.value = cfg[id];
    for (const [id, r] of Object.entries(ranges)) r.set(cfg[id]);
    for (const [id, c] of Object.entries(checks)) c.checked = !!cfg[id];
  }

  sync(cfg);
  return { sync, node: wrap };

  // ───────────────────────────── 构件

  function commit(patch) {
    onChange?.({ ...cfg, ...patch, preset: 'custom' });
  }

  function select(label, id, value, values, onPick) {
    const row = el('label', 'op-field');
    row.append(el('span', null, label));
    const s = el('select');
    for (const v of values) {
      const o = el('option', null, TONE_LABEL[v] ?? v);
      o.value = v;
      s.append(o);
    }
    s.value = value;
    s.addEventListener('change', () => onPick(s.value));
    row.append(s);
    selects[id] = s;
    return row;
  }

  function range(id, value, onInput) {
    const spec = FIELDS[id];
    const node = rangeRaw(id, spec.label ?? id, spec, value, onInput);
    ranges[id] = node;
    return node.node;
  }

  function rangeRaw(id, label, spec, value, onInput) {
    const row = el('label', 'op-range');
    const out = el('output', null, `${value}${spec.unit ?? ''}`);
    row.append(el('span', null, label));
    const input = el('input');
    input.type = 'range';
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step ?? 1);
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = input.valueAsNumber;
      out.value = `${v}${spec.unit ?? ''}`;
      onInput(v);
    });
    row.append(input, out);
    return {
      node: row,
      set(v) {
        input.value = String(v);
        out.value = `${v}${spec.unit ?? ''}`;
      },
    };
  }

  function check(id, label, value, onChange_) {
    const row = el('label', 'op-check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = !!value;
    input.addEventListener('change', () => onChange_(input.checked));
    row.append(input, el('span', null, label));
    checks[id] = input;
    return row;
  }
}

function section(title, inner) {
  const box = el('section', 'op-sec');
  box.append(el('h3', null, title), inner);
  return box;
}
