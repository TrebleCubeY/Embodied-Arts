// 代码面板的内容。
//
// 这里的每一行都对应 twin/ 里真实存在的变量或调用点，改名要同步这里 ——
// 代码层是观众用来对齐现实的锚点，编出来的代码会让整块屏失去意义。
//
// 两种读数：
//   `lines`   调试用完整函数体（18–20 行，带 docstring / 空行 / 缩进）。
//             只在操作者入口（both 视图 / ?op=1）出现。
//   `exhibit` 展览用精简段（10–12 行）。一屏只有这一块，等宽字、留白足，
//             观众站在正常距离能读清。**内容不是另编的**，是从 `lines` 里
//             剪出与当前动作真正相关的那几行：采样、插值、或本次动作的关键帧。
//
// 每行带一个 key，高亮规则在 console.js。规则只用真实状态
// （暂停、模式、目标与实际之差、视图状态），不引入定时器或随机数。
// key 为 null 的行只是上下文，不参与高亮。

export const PLATES = [
  {
    id: 'pipeline',
    title: '通路',
    source: 'twin/server/main.py',
    exhibit: [
      { key: null, code: 'async def run(src, sched, clock, cast):' },
      { key: null, code: '    """One frame: clock, sample, schedule, broadcast."""' },
      { key: null, code: '    while True:' },
      { key: 'clock', code: '        playhead = clock.tick(now)' },
      { key: 'sample', code: '        raw = src.sample(playhead)' },
      { key: null, code: '        actual = calib.apply(raw)' },
      { key: 'schedule', code: '        target, mode, blend = sched.step(actual)' },
      { key: null, code: '        frame = protocol.pack_frame(' },
      { key: null, code: '            t=playhead, seq=seq, actual=actual,' },
      { key: null, code: '            target=target, mode=mode, blend=blend,' },
      { key: null, code: '        )' },
      { key: 'broadcast', code: '        await cast.broadcast(frame)' },
    ],
    lines: [
      { key: null, code: 'async def run(src, sched, clock, cast, hz=30.0):' },
      { key: null, code: '    """One frame: clock, sample, schedule, broadcast."""' },
      { key: null, code: '    while True:' },
      { key: 'clock', code: '        playhead = clock.tick(now)' },
      { key: 'sample', code: '        raw = src.sample(playhead)' },
      { key: null, code: '        actual = calib.apply(raw)' },
      { key: 'schedule', code: '        target, mode, blend = sched.step(actual)' },
      { key: null, code: '' },
      { key: null, code: '        frame = protocol.pack_frame(' },
      { key: null, code: '            t=playhead, seq=seq,' },
      { key: null, code: '            actual=actual, target=target,' },
      { key: null, code: '            mode=mode, blend=blend,' },
      { key: null, code: '            grip=calib.to_grip(actual[5]),' },
      { key: null, code: '        )' },
      { key: 'broadcast', code: '        await cast.broadcast(protocol.pack_frame(...))' },
      { key: null, code: '        rec.write(frame)' },
      { key: null, code: '        seq = (seq + 1) & 0xFFFFFFFF' },
      { key: null, code: '        await asyncio.sleep(1.0 / hz)' },
    ],
  },
  {
    id: 'motion',
    title: '动作',
    // 运行时换成当前动作的文件名
    source: 'twin/server/motions/*.json',
    lines: [],
    dynamic: true,
  },
  {
    id: 'render',
    title: '渲染',
    source: 'twin/web/src/main.js',
    // 默认停在发展览的那一块：插值是"它为什么会动"最直接的一段
    default: true,
    exhibit: [
      { key: null, code: 'const INTERP_LAMBDA = 15' },
      { key: null, code: '' },
      { key: null, code: 'function tick(dt) {' },
      { key: 'decode', code: '  frame = decodeStateFrame(buf)' },
      { key: 'view', code: '  view = FOLLOW | OVERRIDE | FROZEN' },
      { key: null, code: '  if (view !== FOLLOW) return render()' },
      { key: 'interp', code: '  k = 1 - Math.exp(-INTERP_LAMBDA * dt)' },
      { key: null, code: '  for (const name of JOINT_ORDER) {' },
      { key: null, code: '    const cur = readJointAngle(robot.joints[name])' },
      { key: 'follow', code: '    joint.setJointValue(cur + (target - cur) * k)' },
      { key: null, code: '  }' },
      { key: null, code: '  renderer.render(scene, camera)' },
    ],
    lines: [
      { key: null, code: 'const INTERP_LAMBDA = 15' },
      { key: null, code: '' },
      { key: null, code: 'function tick(dt) {' },
      { key: 'decode', code: '  frame = decodeStateFrame(buf)' },
      { key: null, code: '  if (!buf || buf.byteLength !== 68) return' },
      { key: null, code: '' },
      { key: 'view', code: '  view = FOLLOW | OVERRIDE | FROZEN' },
      { key: null, code: '  if (view !== FOLLOW) return render()' },
      { key: null, code: '' },
      { key: 'interp', code: '  k = 1 - Math.exp(-INTERP_LAMBDA * dt)' },
      { key: null, code: '  for (let i = 0; i < JOINT_ORDER.length; i += 1) {' },
      { key: null, code: '    const joint = robot.joints[JOINT_ORDER[i]]' },
      { key: null, code: '    const cur = readJointAngle(joint)' },
      { key: 'follow', code: '    joint.setJointValue(cur + (target[i] - cur) * k)' },
      { key: null, code: '  }' },
      { key: null, code: '' },
      { key: 'manual', code: '  joint.setJointValue(slider.value)' },
      { key: null, code: '  block.update(dt, { gripDeg: applied[5] })' },
      { key: null, code: '  controls.update()' },
      { key: null, code: '  renderer.render(scene, camera)' },
      { key: null, code: '}' },
      { key: null, code: 'requestAnimationFrame(tick)' },
    ],
  },
  {
    id: 'schedule',
    title: '调度',
    source: 'twin/server/pipeline.py',
    exhibit: [
      { key: null, code: 'class ModeScheduler:' },
      { key: null, code: '    """follow / mirror / unrelated + blend."""' },
      { key: null, code: '' },
      { key: null, code: '    def step(self, actual):' },
      { key: null, code: '        if self.mode == config.MODE_FOLLOW:' },
      { key: null, code: '            return list(actual), config.MODE_FOLLOW, 255' },
      { key: null, code: '' },
      { key: null, code: '        # mirror: reflect q inside [lo, hi]' },
      { key: null, code: '        # the gripper is left untouched' },
      { key: null, code: '        lo, hi = config.JOINT_LIMITS_DEG[:5]' },
      { key: null, code: '        mirrored = [lo[i] + hi[i] - q' },
      { key: null, code: '                    for i, q in enumerate(actual[:5])]' },
      { key: null, code: '        target = [*mirrored, actual[5]]' },
      { key: null, code: '        return target, config.MODE_MIRROR, self.blend' },
    ],
    lines: [
      { key: null, code: 'class ModeScheduler:' },
      { key: null, code: '    """follow / mirror / unrelated + blend."""' },
      { key: null, code: '' },
      { key: null, code: '    def step(self, actual):' },
      { key: null, code: '        if self.mode == config.MODE_FOLLOW:' },
      { key: null, code: '            return list(actual), config.MODE_FOLLOW, 255' },
      { key: null, code: '' },
      { key: null, code: '        # mirror: reflect q inside [lo, hi]' },
      { key: null, code: '        # the gripper is left untouched' },
      { key: null, code: '        lo, hi = config.JOINT_LIMITS_DEG[:5]' },
      { key: null, code: '        mirrored = [lo[i] + hi[i] - q' },
      { key: null, code: '                    for i, q in enumerate(actual[:5])]' },
      { key: null, code: '        target = [*mirrored, actual[5]]' },
      { key: null, code: '        return target, config.MODE_MIRROR, self.blend' },
      { key: null, code: '' },
      { key: null, code: '    def retreat(self, target, actual):' },
      { key: null, code: '        """The arm moved on its own: step back, do not chase."""' },
      { key: null, code: '        delta = max(abs(t - a) for t, a in zip(target, actual))' },
      { key: null, code: '        if delta < config.IDLE_DEG:' },
      { key: null, code: '            self.hold += 1' },
      { key: null, code: '        return self.hold > config.IDLE_FRAMES' },
    ],
  },
  {
    id: 'protocol',
    title: '协议',
    source: 'twin/server/protocol.py',
    exhibit: [
      { key: null, code: 'import struct' },
      { key: null, code: '' },
      { key: null, code: 'FRAME_SIZE = 68' },
      { key: null, code: '_FRAME = struct.Struct("<dI6f6fBB2xf")' },
      { key: null, code: 'assert _FRAME.size == FRAME_SIZE' },
      { key: null, code: '' },
      { key: null, code: 'def pack_frame(*, t, seq, actual, target,' },
      { key: null, code: '               mode, blend, grip):' },
      { key: null, code: '    return _FRAME.pack(' },
      { key: null, code: '        float(t), int(seq) & 0xFFFFFFFF,' },
      { key: null, code: '        *[float(v) for v in actual],' },
      { key: null, code: '        *[float(v) for v in target],' },
      { key: null, code: '        int(mode) & 0xFF, int(blend) & 0xFF,' },
      { key: null, code: '        float(grip),' },
      { key: null, code: '    )' },
    ],
    lines: [
      { key: null, code: 'import struct' },
      { key: null, code: '' },
      { key: null, code: 'FRAME_SIZE = 68' },
      { key: null, code: '_FRAME = struct.Struct("<dI6f6fBB2xf")' },
      { key: null, code: 'assert _FRAME.size == FRAME_SIZE' },
      { key: null, code: '' },
      { key: null, code: '' },
      { key: null, code: 'def pack_frame(*, t, seq, actual, target,' },
      { key: null, code: '               mode, blend, grip):' },
      { key: null, code: '    if len(actual) != 6 or len(target) != 6:' },
      { key: null, code: '        raise ValueError("actual / target must be six joint angles")' },
      { key: null, code: '' },
      { key: null, code: '    return _FRAME.pack(' },
      { key: null, code: '        float(t),' },
      { key: null, code: '        int(seq) & 0xFFFFFFFF,' },
      { key: null, code: '        *[float(v) for v in actual],' },
      { key: null, code: '        *[float(v) for v in target],' },
      { key: null, code: '        int(mode) & 0xFF,' },
      { key: null, code: '        int(blend) & 0xFF,' },
      { key: null, code: '        float(grip),' },
      { key: null, code: '    )' },
    ],
  },
];

/** 展览时一屏只放得下这么多行关键帧（外加源码外壳） */
export const EXHIBIT_POSES = 8;

/** 把后端给的关键帧数组格式化成面板里的行。缺字段就返回空数组，由 console 兜底。
 *
 * compact 是给展览用的：把 `Pose(move=…, hold=…, joints=[…])` 收成
 * `Pose(0.8, 0.1, [0, 0, …])` —— 位置参数顺序与 motions/*.json 的字段顺序一致。
 * 不收的话一行 78 个字符，在竖屏上必然折行，折行之后行号与视觉行对不上，
 * 高亮会盖住"两行"，读起来像排版坏了。
 */
export function motionLines(poses, limit = Infinity, { compact = false } = {}) {
  if (!Array.isArray(poses) || !poses.length) return [];
  return poses.slice(0, limit).map((p, i) => {
    const joints = Array.isArray(p.joints) ? p.joints : [];
    const body = compact
      ? `Pose(${fmt1(p.move)}, ${fmt1(p.hold)}, [${joints.map(fmtInt).join(', ')}]),`
      : `Pose(move=${fmt(p.move)}, hold=${fmt(p.hold)}, joints=[${joints.map(fmt).join(', ')}]),`;
    return {
      key: `pose-${i}`,
      // 字段名照抄 motions/*.json（紧凑写法是位置参数，顺序相同）
      code: `    ${body}`,
      index: i,
    };
  });
}

/** 动作块的外壳：把关键帧包成一段能读的源码，而不是孤零零十几行数字 */
export function motionShell(title, poseCount, total = poseCount) {
  return {
    head: [
      { key: null, code: `title = ${JSON.stringify(title ?? 'untitled')}` },
      { key: null, code: `loop  = True   # ${total} keyframes, first == last` },
      { key: null, code: '' },
      { key: null, code: 'poses = [' },
    ],
    tail: [
      { key: null, code: poseCount < total ? `    ...  # ${total - poseCount} more` : ']' },
      ...(poseCount < total ? [{ key: null, code: ']' }] : []),
    ],
  };
}

function fmt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '?';
  return (Math.round(v * 10) / 10).toFixed(1);
}

/** 一位小数，但整数就不带 `.0`（紧凑写法用） */
function fmt1(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '?';
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** 关节角取整（紧凑写法用）—— 关键帧本身就是一位小数或整数 */
function fmtInt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '?';
  const r = Math.round(v);
  return String(r === 0 ? 0 : r);
}
