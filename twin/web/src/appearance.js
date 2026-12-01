// 外观：配色、场景、版式的唯一来源。
//
// 为什么单独一个模块：屏幕上有两份"同一件事"的表述（数字层 / 代码层），
// 颜色和几何参数必须一次改到位。这套东西同时被 CSS（body 上的 data-*）、
// three.js（读 CSS 自定义属性拿网格三色）和操作者面板读写。
//
// 三条纪律：
//  1. 预设只影响表现层，不碰任何状态帧、驱动档、播放时钟。
//  2. 颜色不在这里存第二份 —— CSS 是唯一权威，3D 用 getComputedStyle 读。
//  3. 展览模式下操作者入口不渲染（不是 visibility 隐藏），所以这里不负责"藏"，
//     只负责把参数落到 DOM 上。
//
// 默认配色是 V4 的深灰网格（exhibition）。原来那套「白纸黑臂 + 黑底代码」
// 保留成 classic 预设 —— 它不是被替换掉，是变成可选项。

const KEY = 'one-arm-three-bodies.appearance.v1';
// 操作台最后一次应用的**完整**配置。观众屏刷新时先读它 —— 这就是
// "在操作台调完，两块观众屏刷新一下就跟着变"的那份东西。
const LIVE_KEY = 'one-arm-three-bodies.appearance.live';
// 同源跨窗口广播。storage 事件是兜底（老浏览器 / BroadcastChannel 不可用）。
const CHANNEL_NAME = 'one-arm-three-bodies.appearance';

let channel = null;
try {
  channel = new BroadcastChannel(CHANNEL_NAME);
} catch {
  channel = null;
}

/** 预设。数组里每个都是完整的一份，方便导出后逐字段比对。 */
export const PRESETS = {
  exhibition: {
    label: '展览 · 深灰网格',
    note: 'V4 默认：两块屏同一个深灰底，红色强调关闭',
    backdrop: 'dark',
    twin: 'charcoal',
    code: 'dark',
    accent: 'none',
    body: 'grid',
    spacing: 8,
    lineWidth: 66,
    fill: 82,
    lighting: 83,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    scroll: 160,
    grid: true,
    cube: true,
    shadow: false,
  },
  classic: {
    label: '经典 · 白纸黑臂',
    note: '改版前那一套：左屏白纸、右屏终端',
    backdrop: 'dark',
    twin: 'paper',
    code: 'dark',
    accent: 'none',
    body: 'solid',
    spacing: 8,
    lineWidth: 66,
    fill: 82,
    lighting: 96,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    grid: true,
    cube: true,
    shadow: true,
  },
  paper: {
    label: '双白 · 纸',
    note: '两块屏都是浅色，房间也调亮',
    backdrop: 'light',
    twin: 'paper',
    code: 'paper',
    accent: 'none',
    body: 'grid',
    spacing: 6,
    lineWidth: 108,
    fill: 88,
    lighting: 60,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    grid: true,
    cube: true,
    shadow: true,
  },
  wire: {
    label: '线框 · 透明',
    note: '只留网格线，没有受光面',
    backdrop: 'black',
    twin: 'wire',
    code: 'dark',
    accent: 'none',
    body: 'grid',
    spacing: 8,
    lineWidth: 128,
    fill: 0,
    lighting: 83,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    grid: true,
    cube: true,
    shadow: false,
  },
  blue: {
    label: '蓝网格 · 深',
    note: '冷色网格，展签类场合能压住现场暖光',
    backdrop: 'dark',
    twin: 'blue',
    code: 'dark',
    accent: 'none',
    body: 'grid',
    spacing: 6,
    lineWidth: 108,
    fill: 84,
    lighting: 83,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    grid: true,
    cube: true,
    shadow: false,
  },
  mono: {
    label: '单色 + 红',
    note: '只把红点在代码行的细线和行号上',
    backdrop: 'dark',
    twin: 'paper',
    code: 'dark',
    accent: 'red',
    body: 'grid',
    spacing: 8,
    lineWidth: 66,
    fill: 82,
    lighting: 96,
    lamp: -125,
    azimuth: -62,
    elevation: 16,
    zoom: 112,
    grid: true,
    cube: true,
    shadow: false,
  },
};

export const DEFAULT_PRESET = 'exhibition';

/** 全部可调项及其类型。操作者面板与导入校验都按这张表走。 */
export const FIELDS = {
  backdrop: { type: 'enum', values: ['dark', 'light', 'black'] },
  twin: { type: 'enum', values: ['charcoal', 'paper', 'blue', 'wire'] },
  code: { type: 'enum', values: ['dark', 'paper', 'graphite'] },
  accent: { type: 'enum', values: ['none', 'red'] },
  // 机身质感：grid 是三平面网格（新），solid 是改版前的纯色三件套
  // （磨砂黑主体 + 近白夹爪 + 深色舵机）。纯色在灯光乱的现场更容易读轮廓。
  body: { type: 'enum', values: ['grid', 'solid'] },
  spacing: { type: 'number', min: 3, max: 20, step: 1, unit: 'mm', label: '网格疏密' },
  lineWidth: { type: 'number', min: 40, max: 170, step: 1, unit: '%', label: '线宽' },
  fill: { type: 'number', min: 0, max: 100, step: 1, unit: '%', label: '表面' },
  lighting: { type: 'number', min: 0, max: 140, step: 1, unit: '%', label: '受光' },
  lamp: { type: 'number', min: -180, max: 180, step: 1, unit: '°', label: '光向' },
  azimuth: { type: 'number', min: -180, max: 180, step: 1, unit: '°', label: '机位方位' },
  elevation: { type: 'number', min: -10, max: 70, step: 1, unit: '°', label: '机位俯仰' },
  zoom: { type: 'number', min: 55, max: 140, step: 1, unit: '%', label: '缩放' },
  // 展览代码层的滚动速度。观众屏上代码是连续往上流的，太快读者跟不上，
  // 太慢又像卡住 —— 现场按屏幕大小调。
  scroll: { type: 'number', min: 20, max: 340, step: 5, unit: 'px/s', label: '滚动速度' },
  grid: { type: 'bool', label: '地面网格' },
  cube: { type: 'bool', label: '红方块' },
  shadow: { type: 'bool', label: '投影' },
};

function normalize(raw, base = PRESETS[DEFAULT_PRESET]) {
  const out = { ...base };
  for (const [k, spec] of Object.entries(FIELDS)) {
    const v = raw?.[k];
    if (v == null) continue;
    if (spec.type === 'enum') {
      if (spec.values.includes(v)) out[k] = v;
    } else if (spec.type === 'bool') {
      if (typeof v === 'boolean') out[k] = v;
    } else {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = Math.min(spec.max, Math.max(spec.min, n));
    }
  }
  if (raw?.label) out.label = String(raw.label);
  if (raw?.note) out.note = String(raw.note);
  return out;
}

export function presetConfig(name) {
  return normalize(PRESETS[name] ?? PRESETS[DEFAULT_PRESET]);
}

/**
 * 合并优先级：预设 → 本地保存 → URL 显式覆盖。
 * URL 覆盖只认 FIELDS 里的项，写错的值直接丢弃（现场改参数时手误不该把画面搞黑）。
 */
export function readConfig(params, presetName) {
  const name = PRESETS[presetName] ? presetName : (loadSaved()?.preset ?? DEFAULT_PRESET);
  let cfg = presetConfig(name);

  // 操作台最后一次应用的完整配置优先于预设 —— 观众屏刷新时"变过去"靠的就是它。
  // URL 上显式写了 preset 的话就不套用（现场把某个窗口钉死在某个配色时用）。
  // 自检也不套用：断言要在确定的配色下成立，不能被上一个人留在浏览器里的设置带偏
  // （比如有人停在 wire 预设上，画面几乎全是背景，"非背景占比"当场就挂了）。
  const live = !presetName && !params.has('selftest') ? loadLive() : null;
  if (live) cfg = normalize(live, cfg);

  const saved = loadSaved();
  if (!live && saved?.custom && !presetName) cfg = normalize(saved.custom, cfg);

  const over = {};
  for (const [k, spec] of Object.entries(FIELDS)) {
    const v = params.get(k);
    if (v == null) continue;
    if (spec.type === 'enum') over[k] = v;
    else if (spec.type === 'bool') over[k] = v !== '0' && v !== 'false';
    else over[k] = v;
  }
  cfg = normalize(over, cfg);
  cfg.preset = PRESETS[presetName] ? presetName : (live?.preset ?? saved?.preset ?? DEFAULT_PRESET);
  cfg.preset = PRESETS[cfg.preset] ? cfg.preset : DEFAULT_PRESET;
  return cfg;
}

// ───────────────────────────────────────────── 跨窗口同步

function loadLive() {
  try {
    const raw = localStorage.getItem(LIVE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

/**
 * 操作台改完参数喊一声，两块观众屏立刻跟着变。
 *
 * 只广播表现层的那份配置；观众屏收到就 applyAppearance，不碰播放状态、
 * 不碰视图状态。**广播只从这里出去** —— applyAppearance 自己不喊，
 * 否则观众屏收到再应用就成环了。
 */
export function publishAppearance(cfg) {
  const payload = { ...cfg };
  try {
    localStorage.setItem(LIVE_KEY, JSON.stringify(payload));
  } catch {
    /* 隐私模式写不进去，广播仍然有效 */
  }
  if (channel) {
    try {
      channel.postMessage({ type: 'appearance', config: payload });
    } catch {
      /* 通道关了就算了 */
    }
  }
}

/** 订阅别的窗口推过来的配置。返回退订函数。 */
export function onAppearance(cb) {
  const onMsg = (e) => {
    if (e?.data?.type === 'appearance' && e.data.config) cb(e.data.config);
  };
  channel?.addEventListener('message', onMsg);

  // 兜底：BroadcastChannel 不可用时靠 storage 事件（同样不会发给自己）
  const onStorage = (e) => {
    if (e.key !== LIVE_KEY || !e.newValue) return;
    try {
      const cfg = JSON.parse(e.newValue);
      if (cfg && typeof cfg === 'object') cb(cfg);
    } catch {
      /* 不是我们写的 */
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    channel?.removeEventListener('message', onMsg);
    window.removeEventListener('storage', onStorage);
  };
}

/** 把参数落到 body 的 data-* 上。CSS 与 3D 都从这里读，不再各存一份。 */
export function applyConfig(cfg) {
  const b = document.body;
  b.dataset.backdrop = cfg.backdrop;
  b.dataset.twinTone = cfg.twin;
  b.dataset.codeTone = cfg.code;
  b.dataset.accent = cfg.accent;
  b.dataset.shadow = cfg.shadow ? 'on' : 'off';
  // 代码层靠这两条判断"至少有一条真实信号该亮"
  b.dataset.grid = cfg.grid ? 'on' : 'off';
  return cfg;
}

/** 3D 用的三个颜色从 CSS 读 —— 配色只写在 styles.css 一处。 */
export function readGridColors(host) {
  const cs = getComputedStyle(host ?? document.body);
  const pick = (name, fallback) => {
    const v = cs.getPropertyValue(name).trim();
    return v || fallback;
  };
  return {
    face: pick('--grid-face', '#77797c'),
    line: pick('--grid-line', '#b6b6b6'),
    rim: pick('--grid-rim', '#d0d0d0'),
    bg: pick('--grid-bg', '#181818'),
  };
}

// ───────────────────────────────────────────── 本地保存

function loadSaved() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    return {
      preset: PRESETS[obj.preset] ? obj.preset : null,
      custom: obj.custom ? normalize(obj.custom) : null,
      named: obj.named && typeof obj.named === 'object' ? obj.named : {},
    };
  } catch {
    return null;
  }
}

function saveSaved(next) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式写不进去，忽略 —— 预设只是现场调色，不该因为存不了就报错 */
  }
}

export function savePreset(cfg, presetName) {
  const prev = loadSaved() ?? {};
  saveSaved({
    ...prev,
    preset: PRESETS[presetName] ? presetName : prev.preset ?? DEFAULT_PRESET,
    custom: cfg,
  });
}

/** 命名保存。名字存在 localStorage 里，导出时一起带走。 */
export function saveNamed(name, cfg) {
  const prev = loadSaved() ?? { named: {} };
  const named = { ...(prev.named ?? {}), [name]: normalize(cfg) };
  saveSaved({ ...prev, named });
  return Object.keys(named);
}

export function namedList() {
  return Object.keys(loadSaved()?.named ?? {});
}

export function loadNamed(name) {
  const n = loadSaved()?.named?.[name];
  return n ? normalize(n) : null;
}

/** 导出成带版本的 JSON —— 换台机器也能重载 */
export function toJSON(cfg, layout) {
  return JSON.stringify(
    {
      schema: 'one-arm-three-bodies/appearance',
      version: 1,
      savedAt: new Date().toISOString(),
      panel: {
        backdrop: cfg.backdrop,
        twin: cfg.twin,
        code: cfg.code,
        accent: cfg.accent,
      },
      scene: {
        spacing: cfg.spacing,
        lineWidth: cfg.lineWidth,
        fill: cfg.fill,
        lighting: cfg.lighting,
        lamp: cfg.lamp,
        azimuth: cfg.azimuth,
        elevation: cfg.elevation,
        zoom: cfg.zoom,
        grid: cfg.grid,
        cube: cfg.cube,
        shadow: cfg.shadow,
      },
      layout: layout ?? null,
    },
    null,
    2,
  );
}

/** 从 JSON 读回。不接受不了的结构就抛，由调用方提示。 */
export function fromJSON(text) {
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object') throw new Error('不是一份预设');
  const merged = { ...(obj.panel ?? {}), ...(obj.scene ?? {}) };
  const cfg = normalize(merged);
  return { config: cfg, layout: obj.layout ?? null };
}
