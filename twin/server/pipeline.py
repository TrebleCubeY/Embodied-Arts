"""数据通路中间那几环：播放时钟、零位标定、模式调度。

    library.sample(播放时钟)  → 六关节角(度)   ← 动作库当前姿态，即"实机"
    calibrator.apply(raw)     → 度             ← 加零位偏移
    scheduler.step(actual)    → (target, mode, blend)

本期 ModeScheduler 做跟随与反向。无关运动（MODE_IDLE）仍是空分支。
"""

import time

import config


class PlayClock:
    """播放时钟。暂停就是冻结它，恢复后从原处继续。

    注意它和状态帧里的 t 是两回事：t 是后端单调时钟、暂停也不停，
    这样前端"丢弃更旧的帧"的规则和延迟统计不会因为暂停而失效。
    """

    def __init__(self):
        self.t = 0.0
        self.paused = False
        self._last = None

    def tick(self, now: float) -> float:
        if self._last is None:
            self._last = now
            return self.t
        dt = now - self._last
        self._last = now
        if not self.paused:
            self.t += max(0.0, dt)
        return self.t

    def pause(self):
        self.paused = True

    def resume(self):
        self.paused = False


class Calibrator:
    """零位偏移 + 夹爪值域换算。

    本期零位偏移全是 0：动作库本来就是数字层空间的角度，没有"实机原始读数"这回事。
    等接了串口，offsets 才是从实机标定算出来的（技术方案第 4.1 节），
    这一步没做完之前数字层姿态会整体偏几十度，所以别跳。
    """

    def __init__(self, offsets=None):
        self.offsets = list(offsets) if offsets else [0.0] * 6

    def apply(self, raw: list) -> list:
        return [v + o for v, o in zip(raw, self.offsets)]

    def to_grip(self, gripper_deg: float) -> float:
        """夹爪角度（度）→ LeRobot 0-100。只用于 grip 字段显示。

        方向 2026-09-24 实测：URDF -10° 闭合、100° 张开。
        实机电机零位尚未核对，所以前端不得拿这个值驱动关节（技术方案第 4.2 节）。
        """
        lo, hi = config.GRIP_DEG_CLOSED, config.GRIP_DEG_OPEN
        if hi == lo:
            return 0.0
        v = (gripper_deg - lo) / (hi - lo) * 100.0
        return max(0.0, min(100.0, v))


def _smoothstep(u: float) -> float:
    u = min(1.0, max(0.0, u))
    return u * u * (3.0 - 2.0 * u)


class ModeScheduler:
    """跟随 / 反向 / 无关运动 + 过渡插值。

    反向只在"观众遥操"这一档发生，而且只改 target —— actual 永远是实机读数。
    观众看到的相悖感就来自这一条：屏幕上那条臂的角度与实物对不上，可读数本身是真的。

    进入与退出都由档位事件驱动（`on_drive`），不是随机、不是按比例：
    第 1 次进入遥操 = 同步，第 2 次 = 反向，第 3 次 = 同步……

    反向有两套写法，见 config 里那两条注释：
      - MIRROR_JOINTS      绝对镜像 target = -actual（底座回转）
      - MIRROR_REL_JOINTS  增量反向 target = 2*anchor - actual（肘 + 腕部俯仰）
    增量反向的 anchor 在切进反向那一帧采下来，所以起点不跳、幅度和实机一致 ——
    人手掰多少度，屏幕就往反方向走多少度。夹爪永远不参与。
    """

    def __init__(self, verbose: bool = True):
        # 目标状态（要不要反）与当前混合量（0 跟随 … 255 完全反向）分开：
        # 切档之后有一段时间两者不一致，那就是过渡。
        self.mirror = False
        self.blend = 0
        self.verbose = verbose
        # 进过几次遥操档。奇数次进 = 同步，偶数次 = 反向
        self.entries = 0
        # 增量反向的锚点：切进反向那一刻的实机姿态。None 表示等下一帧去采
        self.anchor = None
        self._target_blend = 0
        self._from_blend = 0
        self._ramp_at = None

    # ------------------------------------------------------------ 档位

    def on_drive(self, msg: dict):
        """桥报上来的档位。只认"从别的档切进/切出遥操"，幂等重复点击不算。"""
        prev = msg.get("prev")
        mode = msg.get("mode")
        # prev 缺失的是暂停回报（Drive.set_paused）和 hello 里的状态快照，
        # 它们不是"切换"，照着翻一次就会让重连改掉数字层的行为。
        if not prev or prev == mode:
            return

        if mode == config.DRIVE_TELEOP:
            self.entries += 1
            self.mirror = self.entries % 2 == 0
            why = f"第 {self.entries} 次进遥操档"
        elif prev == config.DRIVE_TELEOP:
            # 离开遥操档：预设动作和停住讲的是"它自己在动"，数字层必须如实显示
            self.mirror = False
            why = "离开遥操档"
        else:
            return

        self._start_ramp()
        # 锚点每切一次都重新采：退出再进来，起点应该是那时候的实机姿态，不是上一次的
        self.anchor = None
        if self.verbose:
            print(
                f"  数字层 → {'反向' if self.mirror else '跟随'}"
                f"（{why}，{config.MIRROR_RAMP_SEC:g}s 过渡）"
            )

    def _start_ramp(self):
        self._from_blend = self.blend
        self._target_blend = 255 if self.mirror else 0
        self._ramp_at = time.perf_counter()

    # ------------------------------------------------------------ 每帧

    def _advance_blend(self, now: float):
        if self._ramp_at is None:
            return
        u = (now - self._ramp_at) / max(1e-3, config.MIRROR_RAMP_SEC)
        span = self._target_blend - self._from_blend
        self.blend = int(round(self._from_blend + span * _smoothstep(u)))
        if u >= 1.0:
            self.blend = self._target_blend
            self._ramp_at = None

    def mirrored(self, actual: list) -> list:
        """反向后的目标角。

        底座回转是绝对镜像（关于零位翻到对侧），肘和腕部俯仰是增量反向
        （以切入反向那一刻的姿态为锚点，实机往哪走、屏幕就往反方向走同样的幅度）。
        """
        ref = self.anchor if self.anchor is not None else actual
        target = list(actual)
        for i in config.MIRROR_JOINTS:
            target[i] = -actual[i]
        for i in config.MIRROR_REL_JOINTS:
            name = config.JOINT_ORDER[i]
            lo, hi = config.JOINT_LIMITS_DEG[name]
            target[i] = min(hi, max(lo, 2.0 * ref[i] - actual[i]))
        target[5] = actual[5]
        return target

    def step(self, actual: list, now: float = None):
        if now is None:
            now = time.perf_counter()
        # 锚点在第一帧（blend 还是 0 的时候）就采，别等过渡走起来才采 ——
        # 那样起点就差几十毫秒的动作量
        if self.mirror and self.anchor is None:
            self.anchor = list(actual)
        self._advance_blend(now)

        if self.blend <= 0:
            return list(actual), config.MODE_FOLLOW, 0

        want = self.mirrored(actual)
        s = self.blend / 255.0
        target = [a + (w - a) * s for a, w in zip(actual, want)]
        return target, config.MODE_MIRROR, self.blend
