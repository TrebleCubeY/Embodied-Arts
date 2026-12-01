// 屏幕右半：代码层。
//
// 四段，从上到下：模式 / 关节角 / 代码轮转 / 事件。
//
// 这一块是观众用来对齐现实的锚点，所以里面每个数都来自真实状态，
// 没有装饰性的假数据。唯一允许的"设计"是措辞与排版。
//
// 高亮规则（代码面板）只依赖真实信号：暂停、模式、目标与实际的差、视图状态。
// 规则写在 litKeyFor() 里，一眼能看完，加状态时一起改。

import {
  JOINT_HINT,
  MODE_NAMES,
  RAD2DEG,
  DRIVE_MODES,
  DRIVE_LABELS,
  DRIVE_HINT,
} from './frame.js';
import { OVERRIDE, FROZEN, VIEW_STATE_SHORT } from './view-state.js';
import { showPanel } from './stage.js';
import { PLATES, EXHIBIT_POSES, motionLines, motionShell } from './code-plates.js';

// 面板是给人读的，不必每帧刷 DOM。60Hz 写文本纯属浪费，也看不清。
const SYNC_INTERVAL_MS = 100;
// 代码块自己轮转的间隔。真要盯着看，点一下标题就钉住。
// 五块轮转。11 秒一块：短到能看出"在换"，长到够读完一屏
const ROTATE_MS = 11000;
const TRACE_MAX = 80;
// 目标与实际差多少算"在动"。0.5° 是渲染插值肉眼可辨的量级。
const MOVING_DEG = 0.5;
// 目标角和某个关键帧的角差在这个容差内就算"停在那一帧上"。
// 后端在 hold 段返回的就是关键帧原值（float32 取整），所以这个比较是精确的，
// 不是靠"看它有没有停住"去猜 —— 猜法在 0.1s 的 hold 上会漏掉整帧。
const POSE_TOL_DEG = 0.05;

const CAPTION = {
  clock: '播放时钟已冻结，后端不再推进姿态',
  sample: '动作库按播放时刻取出六关节角',
  sampleGap: '动作之间的停顿，输出中性姿态',
  schedule: '模式调度器正在改写数字层的目标角',
  broadcast: '每秒定频发出 30 帧状态帧',
  decode: '解码 68 字节状态帧',
  view: '断流，冻结在最后一帧',
  interp: '这一帧的插值系数：越接近 1 追得越快',
  follow: '按指数插值追向目标角',
  manual: '面板写关节角，渲染循环不介入',
  noPoses: '后端没有报关键帧数据',
};

const MODE_SENTENCE = {
  0: '数字层显示实机的关节角。',
  1: '数字层把实机的关节角做镜像映射。',
  2: '数字层在播与实机无关的运动。',
};

const LINK_LABEL = {
  idle: '未连后端',
  connecting: '连接中',
  open: '已连',
  reconnecting: '重连中',
  stopped: '已停止',
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// ───────────────────────────────────────────── 极简分词器
//
// 代码层要读起来像一块真的编辑器，所以按 VS Code Dark+ 的规矩上色。
// 只认九类 token，不做语法分析 —— 这些行是固定的、人能看懂的片段，
// 正则扫一遍就够了。真正的解析器在这里没有价值，只会变慢。

const PY_CONTROL = new Set([
  'if', 'else', 'elif', 'for', 'in', 'while', 'return', 'await', 'async',
  'try', 'except', 'finally', 'raise', 'yield', 'with', 'as', 'lambda',
]);
const PY_KEYWORD = new Set([
  'import', 'from', 'def', 'class', 'and', 'or', 'not', 'is', 'None',
  'True', 'False', 'pass', 'del', 'global', 'nonlocal', 'assert',
  // 渲染那一块是 JavaScript，同一套颜色规则一起认
  'const', 'let', 'var', 'function', 'new', 'this', 'typeof', 'null',
  'undefined', 'true', 'false', 'else',
]);

// 十六进制要单独认：否则 0xFFFFFFFF 会被拆成 0（数字）+ xFFFFFFFF（变量），
// 一半绿一半蓝，看着像漏了色。
const TOKEN_RE =
  /(#[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b0[xX][0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([^\sA-Za-z0-9_]+)/g;

function esc(s) {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
}

/** 一行代码 → 带 span 的 HTML。调用方保证内容来自本仓库的固定字符串。 */
export function highlight(code) {
  if (!code) return '';
  const out = [];
  for (const m of code.matchAll(TOKEN_RE)) {
    const [tok, com, str, num, ident, space, punc] = m;
    if (com) out.push(`<span class="tk-com">${esc(com)}</span>`);
    else if (str) out.push(`<span class="tk-str">${esc(str)}</span>`);
    else if (num) out.push(`<span class="tk-num">${esc(num)}</span>`);
    else if (ident) {
      // 后面紧跟左括号的算调用 —— 比维护一张函数名表可靠
      const next = code.slice(m.index + tok.length).trimStart()[0] ?? '';
      const cls = PY_CONTROL.has(ident)
        ? 'tk-ctrl'
        : PY_KEYWORD.has(ident)
          ? 'tk-kw'
          : next === '('
            ? 'tk-fn'
            : 'tk-var';
      out.push(`<span class="${cls}">${esc(ident)}</span>`);
    } else if (space) out.push(space);
    else if (punc) out.push(`<span class="tk-punc">${esc(punc)}</span>`);
  }
  return out.join('');
}

/**
 * 展览用的分词：**只留两档**（关键字、数字），其余一律同色。
 *
 * 为什么砍掉语法色：观众在三四米外看，九种颜色的代码会变成一片彩色噪点，
 * 反而读不出结构。V4 的参考画面就是这个道理 —— 一屏等宽字，靠字重和留白分层。
 * 调试入口仍然用完整的 highlight()，那是给自己看的。
 */
export function highlightPlain(code) {
  if (!code) return '';
  const out = [];
  for (const m of code.matchAll(TOKEN_RE)) {
    const [tok, com, str, num, ident, space, punc] = m;
    if (com) out.push(`<span class="pk-com">${esc(com)}</span>`);
    else if (str) out.push(`<span class="pk-str">${esc(str)}</span>`);
    else if (num) out.push(`<span class="pk-num">${esc(num)}</span>`);
    else if (ident) {
      const kw = PY_CONTROL.has(ident) || PY_KEYWORD.has(ident);
      out.push(kw ? `<span class="pk-kw">${esc(ident)}</span>` : esc(ident));
    } else out.push(esc(tok));
  }
  return out.join('');
}

/** 关节值 → 行程上的位置（0 到 1，按 URDF 限位） */
function norm(value, lower, upper) {
  if (!(upper > lower)) return 0.5;
  return Math.min(1, Math.max(0, (value - lower) / (upper - lower)));
}

/**
 * 模式读数。它讲的是数字层的行为，所以长在左屏的标题条上，
 * 不放在代码那一侧 —— 偏离发生时红出现在数字层自己那块屏。
 */
export function createModeBar(root) {
  const screen = root.closest('.screen');
  const word = el('b', 'mw', '—');
  const chip = el('span', 'chip', '偏离');
  chip.hidden = true;
  const meter = el('span', 'meter');
  const bar = el('i');
  meter.append(bar);
  root.append(word, chip, meter);

  const last = { word: '', blend: -1, off: null };

  return {
    sync(s) {
      const off = s.mode !== 0;
      if (off !== last.off) {
        last.off = off;
        root.classList.toggle('off', off);
        screen?.classList.toggle('deviating', off);
        chip.hidden = !off;
      }
      const w = MODE_NAMES[s.mode] ?? String(s.mode);
      if (w !== last.word) {
        last.word = w;
        word.textContent = w;
        // 措辞放 title 里，界面上不占地方；要解释的时候鼠标停一下就有
        word.title = MODE_SENTENCE[s.mode] ?? '';
      }
      const pct = Math.round(Math.min(100, Math.max(0, (s.blend / 255) * 100)));
      if (pct !== last.blend) {
        last.blend = pct;
        bar.style.width = `${pct}%`;
      }
    },
  };
}

export function createConsole(root, { joints, modeBar, onDrive, exhibit = false }) {
  // modeBar 仍然收下但不再由这里刷：见下面 sync() 的注释。
  void modeBar;
  root.replaceChildren();
  root.classList.toggle('exhibit', exhibit);

  // ────────────────────────────────────────────── 驱动档
  // 放最上面：演示时最先动的就是它。观众看到的每一行读数都取决于这一档。
  // 档位状态并进标题行（右边那一小段），单独占一行太贵 —— 这块屏的位置要留给代码。
  //
  // **展览模式不建这一块**：驱动档、关节尺、事件流、手动抽屉都是操作者入口的东西，
  // 观众屏上只留代码和"失联"这一行状态提示。
  let driveBlock = null;
  let driveState = null;
  let driveBtns = [];
  if (!exhibit) {
    driveBlock = el('section', 'block drive');
    driveState = el('em', 'drive-state', '等桥上报档位…');
    const h = el('h2', 'block-head');
    h.append(el('span', 'lead', '驱动'), driveState);
    driveBlock.append(h);

    const driveBar = el('div', 'drivebar');
    driveBtns = DRIVE_MODES.map((mode, i) => {
      const b = el('button', 'dbtn');
      b.type = 'button';
      b.append(el('b', null, String(i + 1)), el('span', null, DRIVE_LABELS[mode]));
      b.title = DRIVE_HINT[mode] ?? '';
      b.addEventListener('click', () => onDrive?.(mode));
      driveBar.append(b);
      return b;
    });
    driveBlock.append(driveBar);
  }

  // ────────────────────────────────────────────── 关节角（同上，展览不建）
  let jointBlock = null;
  let jointGrid = null;
  let rows = [];
  if (!exhibit) {
    jointBlock = el('section', 'block');
    const h = el('h2', 'block-head');
    // 列标题并进这一行：六行数据旁边再单开一行「关节 / 行程 / 目标 / 实际」，
    // 挤掉的是代码区的高度，而代码才是这块屏的主角。
    h.append(el('span', 'lead', '关节角'), el('em', null, '目标 / 实际 · 度'));
    jointBlock.append(h);

    // 六行读数放进一个网格里：屏够宽就分两列，高度直接省一半 —— 这块屏的高度
    // 得留给代码，六行单列排下来要吃掉一整屏的五分之一。
    jointGrid = el('div', 'jgrid');
    jointBlock.append(jointGrid);

    rows = joints.map(({ name, lower, upper }) => {
      // listJoints 给的是 URDF 的弧度，这里的读数全是度 —— 先换过来再比，
      // 否则行程尺永远贴在两端（这个换算以前是缺的）。
      const lo = lower * RAD2DEG;
      const hi = upper * RAD2DEG;
      const row = el('div', 'jrow');
      const nameEl = el('span', 'jname', JOINT_HINT[name] ?? name);
      nameEl.title = name;
      const gauge = el('span', 'jgauge');
      const zero = el('i', 'jzero');
      const tgt = el('b', 'jtgt');
      const act = el('u', 'jact');
      gauge.append(zero, act, tgt);
      const tgtNum = el('span', 'jnum', '0.0');
      const actNum = el('span', 'jnum', '0.0');
      row.append(nameEl, gauge, tgtNum, actNum);
      jointGrid.append(row);
      const r = {
        name,
        lower: lo,
        upper: hi,
        tgt,
        act,
        tgtNum,
        actNum,
        last: ['', ''],
        zeroAt: ((0 - lo) / (hi - lo)) * 100,
      };
      zero.style.left = `${r.zeroAt}%`;
      return r;
    });
  }

  // ────────────────────────────────────────────── 代码轮转
  //
  // 展览模式：**一屏只放一块**，没有 tab（tab 是调试入口的东西）。
  // 它占满整块屏并垂直居中 —— 这是观众唯一会读的那一屏字。
  const codeBlock = el('section', exhibit ? 'code-stage' : 'block sec-code');
  const codeTabs = exhibit ? null : el('div', 'tabs');
  const codeSrc = el('em', exhibit ? 'plate-src' : 'src');
  const codeHead = el(exhibit ? 'p' : 'h2', exhibit ? 'plate-head' : 'block-head');
  codeHead.append(
    el('span', exhibit ? 'plate-tag' : 'lead', exhibit ? '代码节选' : '代码'),
    codeSrc,
  );
  codeBlock.append(codeHead);
  if (codeTabs) codeBlock.append(codeTabs);
  const codeList = el('ol', 'code');
  const codeNote = el('p', exhibit ? 'plate-note' : 'note lit-note');
  codeBlock.append(codeList, codeNote);

  let pinned = false;
  let plateIndex = 0;
  let plateTimer = null;
  const tabEls = [];
  if (codeTabs) {
    PLATES.forEach((p, i) => {
      const b = el('button', 'tab', p.title);
      b.type = 'button';
      b.addEventListener('click', () => {
        pinned = true;
        plateIndex = i;
        renderPlate(true);
      });
      codeTabs.append(b);
      tabEls.push(b);
    });
  }

  // ────────────────────────────────────────────── 事件（展览不建）
  let traceBlock = null;
  let traceList = null;
  if (!exhibit) {
    traceBlock = el('section', 'block grow');
    const h = el('h2', 'block-head');
    h.append(el('span', 'lead', '事件'));
    traceBlock.append(h);
    traceList = el('ol', 'trace');
    traceBlock.append(traceList);
  }

  // 失联提示。展览屏上唯一允许出现的状态文字：数据断了要让人看得出来，
  // 但只给一句 —— 现场需要的是"这台机器没坏"，不是诊断信息。
  const linkNote = el('p', 'link-note', '未收到状态帧');
  linkNote.hidden = true;

  if (exhibit) {
    root.append(codeBlock, linkNote);
  } else {
    root.append(driveBlock, jointBlock, codeBlock, traceBlock);
  }

  // 手动控制放最后：它是给操作者用的，观众不需要，默认收起来。
  // ?panel=0 时整块不建 —— 自检脚本靠 #panel button 找按钮，所以这个 id 不能改。
  let panelEl = null;
  if (!exhibit && showPanel) {
    panelEl = el('section', 'block panel');
    panelEl.id = 'panel';
    root.append(panelEl);
  }

  // ────────────────────────────────────────────── 状态

  const t0 = performance.now();
  const state = {
    action: null,
    actionTitle: null,
    poses: null,
    motionSource: PLATES.find((p) => p.dynamic)?.source ?? '',
    litIndex: -1,
    // 动作块的源码外壳占几行。高亮索引要加上它才能对上 DOM 里的行。
    lineOffset: 0,
    // 展览截断后实际列出来的关键帧条数（0 表示没截断）
    shownPoses: 0,
    // 臂当前在第几个关键帧上。用后端给的真实关键帧逐个比目标角得出，
    // 只允许往前走，所以那个"首尾同一个姿态"的闭合约定不会把它拽回第 1 帧。
    arrived: -1,
    matched: false,
  };

  function litKeyFor(s) {
    const plate = PLATES[plateIndex];
    if (plate?.id === 'pipeline') {
      if (s.paused) return 'clock';
      if (s.mode !== 0) return 'schedule';
      if (!state.action) return 'sampleGap';
      return 'broadcast';
    }
    if (plate?.id === 'render') {
      if (s.viewState === FROZEN) return 'view';
      if (s.viewState === OVERRIDE) return 'manual';
      if (s.lag > MOVING_DEG) return 'follow';
      return 'decode';
    }
    return null; // 动作块按关键帧下标高亮，见 renderMotion
  }

  /** 当前该显示哪一串行。展览取精简段，调试取完整函数体。 */
  function currentLines() {
    const plate = PLATES[plateIndex];
    if (!plate) return [];
    if (plate.dynamic) return []; // 动态块的行由后端关键帧现生成，见 renderPlate
    if (!exhibit) return plate.lines;
    return plate.exhibit ?? plate.lines;
  }

  function renderPlate(animate = false) {
    const plate = PLATES[plateIndex];
    tabEls.forEach((b, i) => b.classList.toggle('on', i === plateIndex));
    codeSrc.textContent = plate.dynamic ? state.motionSource : plate.source;

    let lines = currentLines();
    // 动作块：关键帧外面套一层源码外壳（title / loop / poses = [...]），
    // 否则整块就是十几行裸数字，看着像日志不像代码。
    state.lineOffset = 0;
    state.shownPoses = 0;
    if (plate.dynamic) {
      const total = Array.isArray(state.poses) ? state.poses.length : 0;
      // 展览只放得下十行左右：截断到前几个关键帧，尾巴上标"其余 N 帧"。
      // 截断的是**显示**，不是数据 —— 高亮仍然按真实关键帧下标算。
      const poses = motionLines(state.poses, exhibit ? EXHIBIT_POSES : Infinity, {
        compact: exhibit,
      });
      if (poses.length) {
        const shell = motionShell(state.actionTitle, poses.length, total);
        lines = [...shell.head, ...poses, ...shell.tail];
        // 高亮是按 pose 索引给的，DOM 里前面还隔着外壳那几行
        state.lineOffset = shell.head.length;
        state.shownPoses = poses.length;
      } else {
        lines = [];
      }
    }
    codeList.classList.remove('swap-in');
    if (!lines.length) {
      const li = el('li', 'ln empty');
      li.append(el('code', null, CAPTION.noPoses));
      codeList.replaceChildren(li);
      codeNote.textContent = '';
      state.litIndex = -1;
      if (animate) restartSwapIn();
      return;
    }
    const paint = exhibit ? highlightPlain : highlight;
    codeList.replaceChildren(
      ...lines.map((ln, i) => {
        const li = el('li', 'ln');
        li.append(el('span', 'lno', String(i + 1).padStart(2, '0')));
        const code = el('code');
        // 内容是本仓库里的固定字符串，交给分词器上色
        code.innerHTML = paint(ln.code);
        li.append(code);
        return li;
      }),
    );
    state.litIndex = -1;
    // 只有内容真溢出时才渐隐边缘 —— 否则 4 行代码的最后一行会被蒙掉一半
    requestAnimationFrame(() => {
      codeList.classList.toggle('overflowing', codeList.scrollHeight > codeList.clientHeight + 2);
    });
    if (animate) restartSwapIn();
  }

  /** 让淡入重新播一次。用双 rAF 而不是 `void offsetWidth` ——
   *  后者会强制同步重排，配上 mask 与 18 行代码，能卡住主线程两三百毫秒，
   *  30Hz 的帧回调就全堆在那一下。 */
  function restartSwapIn() {
    codeList.classList.remove('swap-in');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => codeList.classList.add('swap-in'));
    });
  }

  // 换块：旧的往上抽走淡出（170ms，与 CSS 一致），再换内容淡入。
  // 观众看到的是"刷了一屏"，不是"点了一个 tab"。
  let swapTimer = null;
  function swapTo(nextIndex) {
    if (swapTimer || nextIndex === plateIndex) return;
    codeList.classList.remove('swap-in');
    codeList.classList.add('swap-out');
    swapTimer = setTimeout(() => {
      swapTimer = null;
      plateIndex = nextIndex;
      codeList.classList.remove('swap-out');
      renderPlate(true);
    }, 170);
  }

  /** 只改 class，不重建节点 —— 高亮每次同步都可能变 */
  function setLit(index) {
    if (index === state.litIndex) return;
    const kids = codeList.children;
    if (state.litIndex >= 0 && kids[state.litIndex]) kids[state.litIndex].classList.remove('lit');
    state.litIndex = index;
    if (index >= 0 && kids[index]) {
      kids[index].classList.add('lit');
      // nearest + auto：只有当前行真被挤出视野时才滚，而且一下就到位。
      // 不要 behavior:'smooth' —— 平滑滚动要占主线程三百毫秒，30Hz 的状态帧回调
      // 会被挡住、堆成一串，自检的"最大帧间隔"就是这么被顶到 300ms 的。
      kids[index].scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }

  function syncCode(s) {
    if (!PLATES[plateIndex]?.dynamic) {
      const key = litKeyFor(s);
      // key 为 null（没有该高亮的真实事件）时不能去 findIndex ——
      // 一堆上下文行的 key 也是 null，会匹配到第 0 行，整块屏第一行无缘无故亮着。
      if (!key) {
        setLit(-1);
        codeNote.textContent = '';
        return;
      }
      const lines = currentLines();
      const i = lines.findIndex((l) => l.key === key);
      setLit(i);
      codeNote.textContent = CAPTION[key] ?? '';
      return;
    }

    // 动作块：高亮臂当前停在 / 正在靠近的那一条关键帧
    if (!state.poses?.length) {
      setLit(-1);
      codeNote.textContent = CAPTION.noPoses;
      return;
    }
    const last = state.poses.length - 1;
    const here = Math.max(state.arrived, 0);
    // 展览时只列了前几个关键帧，臂走到后面几帧时停在最后一条上，别把索引顶出去
    const shown = state.shownPoses ? state.shownPoses - 1 : last;
    // 加上动作块外壳的偏移，否则高亮会落在 title / poses = [ 那几行上
    setLit(state.lineOffset + Math.min(state.matched ? here : here + 1, last, shown));
    codeNote.textContent = state.matched
      ? `停在第 ${here + 1} 个关键帧`
      : `正在移到第 ${Math.min(here + 2, last + 1)} 个关键帧`;
  }

  /** 目标角是不是正落在某个关键帧上 */
  function poseAt(pose, targetDeg) {
    const j = pose?.joints;
    if (!Array.isArray(j)) return false;
    for (let i = 0; i < 6; i += 1) {
      if (Math.abs((j[i] ?? 0) - (targetDeg[i] ?? 0)) > POSE_TOL_DEG) return false;
    }
    return true;
  }

  /**
   * 推进关键帧指针。只往后走一格以内 —— 首尾是同一个姿态（动作库的闭合约定），
   * 不加这个限制的话刚起步就会被认成最后一帧。
   */
  function trackKeyframes(targetDeg) {
    if (!state.poses?.length) {
      state.arrived = -1;
      state.matched = false;
      return;
    }
    const lim = Math.min(state.arrived + 1, state.poses.length - 1);
    for (let i = 0; i <= lim; i += 1) {
      if (poseAt(state.poses[i], targetDeg)) state.arrived = Math.max(state.arrived, i);
    }
    state.matched = state.arrived >= 0 && poseAt(state.poses[state.arrived], targetDeg);
  }

  let lastSync = 0;
  // 驱动档的显示去重：档位与那行状态各记一份，避免每 100ms 写一次 DOM
  const lastDrive = { mode: null, text: '' };
  // 失联提示只在状态翻转时动 DOM，别每帧写 hidden
  let lastLost = null;
  // 最近一次状态快照。动作事件到达时用它立刻刷一次高亮与说明，
  // 否则新动作的关键帧已经列出来了、下面那行说明还停在上一个动作（要等下一个节流刻度）。
  let lastS = null;

  return {
    /** 每帧调用，内部按 SYNC_INTERVAL_MS 自己节流 */
    sync(s) {
      lastS = s;
      // 关键帧指针不受节流影响：hold 段只有 0.1s，100ms 才看一眼会整个漏掉。
      // 它只改两个数字，不碰 DOM。
      trackKeyframes(s.targetDeg ?? [0, 0, 0, 0, 0, 0]);

      const now = performance.now();
      if (now - lastSync < SYNC_INTERVAL_MS) return;
      lastSync = now;

      // —— 驱动档（按钮高亮 + 一行状态）。展览模式没有这一块，跳过
      if (driveBlock) {
        const dm = s.drive?.mode ?? null;
        const dtext = dm
          ? `${DRIVE_LABELS[dm] ?? dm}${s.drive?.paused ? ' · 预设已暂停' : ''}`
          : '等桥上报档位…';
        if (dm !== lastDrive.mode) {
          lastDrive.mode = dm;
          driveBtns.forEach((b, i) => b.classList.toggle('on', DRIVE_MODES[i] === dm));
        }
        if (dtext !== lastDrive.text) {
          lastDrive.text = dtext;
          driveState.textContent = dtext;
          driveBlock.classList.toggle('paused', !!s.drive?.paused);
        }
      }

      // —— 模式读数在左屏标题条上，由 main.js 统一刷（那块屏可能根本没有代码层：
      // ?view=twin 时这个窗口里没有 console，靠它来刷就永远是"—"）

      // —— 失联提示。断流就等于冻结最后一帧，这时候观众该知道画面是停的
      const lost = s.viewState === FROZEN;
      if (lost !== lastLost) {
        lastLost = lost;
        linkNote.hidden = !lost;
      }

      // —— 关节角
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        const t = s.targetDeg?.[i] ?? 0;
        const a = s.appliedDeg?.[i] ?? 0;
        const tn = t.toFixed(1);
        const an = a.toFixed(1);
        if (r.last[0] !== tn) {
          r.tgtNum.textContent = tn;
          r.last[0] = tn;
        }
        if (r.last[1] !== an) {
          r.actNum.textContent = an;
          r.last[1] = an;
        }
        r.tgt.style.left = `${norm(t, r.lower, r.upper) * 100}%`;
        const an0 = norm(0, r.lower, r.upper) * 100;
        const an1 = norm(a, r.lower, r.upper) * 100;
        r.act.style.left = `${Math.min(an0, an1)}%`;
        r.act.style.width = `${Math.abs(an1 - an0)}%`;
      }

      // —— 代码
      syncCode(s);
    },

    /** 动作切换。后端会带上这个动作的真实关键帧，没有就用空表兜底。 */
    setAction(msg) {
      state.action = msg.name ?? null;
      state.actionTitle = msg.title ?? null;
      state.poses = Array.isArray(msg.poses) ? msg.poses : null;
      if (msg.path) state.motionSource = msg.path;
      state.arrived = -1;
      state.matched = false;
      if (PLATES[plateIndex]?.dynamic) renderPlate(true);
      if (lastS) syncCode(lastS);
    },

    /** 往事件流里写一行。kind 只影响左边那道细线的颜色。展览模式没有事件流，直接丢。 */
    push(kind, text) {
      if (!traceList) return;
      const stamp = ((performance.now() - t0) / 1000).toFixed(1);
      const li = el('li', `tr ${kind}`);
      li.append(el('time', null, `+${stamp}`), el('span', null, text));
      traceList.append(li);
      while (traceList.children.length > TRACE_MAX) traceList.firstElementChild.remove();
      traceList.scrollTop = traceList.scrollHeight; // 新的在最下面，自动跟到底
    },

    panelEl,

    start() {
      // 展览默认停在标了 default 的那一块（插值），观众一进场就读到"它为什么会动"
      if (exhibit) {
        const d = PLATES.findIndex((p) => p.default);
        if (d >= 0) plateIndex = d;
      }
      // ?plate=0|1|2|3|4 直接钉住某一块，演示时不用等它自己轮
      const want = new URLSearchParams(location.search).get('plate');
      const i = Number(want);
      if (want !== null && Number.isInteger(i) && i >= 0 && i < PLATES.length) {
        pinned = true;
        plateIndex = i;
      }
      // 自检时不轮转：每 11 秒重建一次 18 行代码（外加动画）会把主线程占住一下，
      // 30Hz 的帧回调就堆在后面，自检里"恢复后末端重新开始移动"这类时序断言会偶发失败。
      if (new URLSearchParams(location.search).has('selftest')) pinned = true;
      renderPlate();
      plateTimer = setInterval(() => {
        if (pinned) return;
        // 走 swapTo：旧内容先抽走淡出，再换新内容淡入
        swapTo((plateIndex + 1) % PLATES.length);
      }, ROTATE_MS);
    },
  };
}

/** 页头右侧那一行状态：连没连上、多少赫兹、在播还是暂停、谁在写关节值。 */
export function createTopline(root) {
  const mk = (label, cls) => {
    const d = el('div', cls ? `tl ${cls}` : 'tl');
    const dot = el('i', 'dot');
    const val = el('b', null, '—');
    const unit = el('em', null, label);
    d.append(dot, val, unit);
    root.append(d);
    return { d, dot, val, unit };
  };

  const link = mk('状态帧', 'link');
  const hz = mk('Hz');
  const play = mk('');
  const write = mk('');

  const last = { link: '', hz: '', play: '', write: '' };

  return {
    sync(s) {
      const linkText = LINK_LABEL[s.linkState] ?? s.linkState ?? '—';
      if (linkText !== last.link) {
        last.link = linkText;
        link.val.textContent = linkText;
        link.dot.className = `dot ${s.linkState === 'open' ? 'on' : 'off'}`;
      }
      const hzText = s.linkState === 'open' && s.hz ? s.hz.toFixed(0) : '—';
      if (hzText !== last.hz) {
        last.hz = hzText;
        hz.val.textContent = hzText;
      }
      const playText = s.paused ? '已暂停' : '播放中';
      if (playText !== last.play) {
        last.play = playText;
        play.val.textContent = playText;
        play.d.classList.toggle('warn', !!s.paused);
      }
      const writeText = VIEW_STATE_SHORT[s.viewState] ?? s.viewState ?? '—';
      if (writeText !== last.write) {
        last.write = writeText;
        write.val.textContent = writeText;
        write.d.classList.toggle('warn', s.viewState !== 'FOLLOW');
      }
    },
  };
}
