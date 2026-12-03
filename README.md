# 一臂三身 · One Arm, Three Bodies

同一个动作，被三种方式承载：一条真实的 SO-ARM101、屏幕上它的数字分身、旁边一直流着的那段驱动代码。港中深 AIE3001《人工智能与人机交互》课程作品。

本文讲数字层（`twin/`）和它两侧的接口，分四部分：整体技术构成、预设动作怎么落到舵机上、遥操怎么实现、屏幕上的几种艺术风格。

[**中文**](#zh) · [English](#en)

---

<a name="zh"></a>

# 数字层技术报告

## 0 装置构成

| | 是什么 | 在哪 |
|---|---|---|
| Ⅰ 实体 | SO-ARM101，leader-follower，可遥操、可跑预设动作 | `robot/` |
| Ⅱ 数字层 | 浏览器里的 3D 分身，唯一允许偏离实机的一层 | `twin/web/` |
| Ⅲ 代码层 | 驱动这一帧的那段代码本身，整屏滚动 | `twin/web/src/code-plates.js` |

三层里只有数字层会偏离。代码层和实体层始终绑在真实状态上，两层真，一层可以假。

## 1 整体技术

### 机械臂模型

SO-ARM101 是 TheRobotStudio 的开源桌面臂，本仓库取 `SO-ARM100` 里 `Simulation/SO101/` 那套。模型是 URDF 加 13 个 STL，17 处 visual 引用复用的就是这 13 个文件。

渲染走 three.js r186 和 urdf-loader 0.13.1。两个依赖都以本地副本放在 `twin/web/vendor/`，没走 CDN，因为演示现场在教室，网络是唯一靠不住的东西。

几处容易出错的地方：

- URDF 是 Z 向上，three.js 是 Y 向上。只转根节点，逐个网格补旋转会把模型拆散。
- 网格几何按解析后的路径缓存。urdf-loader 给每个 mesh 新建一个 STLLoader，不缓存就是每次都重取一遍。
- 包围盒只能在 `onReady` 里算。`onComplete` 只代表 XML 解析完，网格还在加载，此时包围盒是 `(0,0,0)`，相机定位全错。

关节命名和量纲照 LeRobot：六个关节、单位度，夹爪另有一套 0 到 100 的行程。

### 为什么有个 WSL

lerobot 是 Linux 生态，`SO101Follower` 走 Feetech 总线。串口点对点，一个设备同一时间只能被一个进程打开，而遥操、预设动作、推理都想读写同一条 follower。

所以 USB 设备用 `usbipd` 从 Windows 转发进 WSL，串口全归 WSL 管。Windows 那侧只跑显示，不碰硬件。

| 设备 | 用途 |
|---|---|
| `/dev/ttyACM0` | leader，遥操时人握的那条 |
| `/dev/ttyACM1` | follower，真正动的那条 |

### 桥进程

`robot/robot_bridge.py`，WSL 里常驻，独占 follower 串口：

```
get_observation()  ──50 Hz──▶ 换算成数字层六关节度  ──30 Hz──▶ 68 字节帧 ──▶ ws://:8765
   串口读数                     零位 offset + 夹爪映射                  各客户端
```

三档驱动（遥操、预设、停住）在同一个进程里切。以前这三件事各起一个进程，切一次就要杀一次，臂会瞬间失力塌下去；合并之后，串口从头到尾只被打开一次。读失败时冻结在最后一帧继续推，不补零，也不退出。

### 后端与浏览器

`twin/server/main.py` 一个进程两个 listener：

| 端口 | 内容 |
|---|---|
| 8000 | 静态文件（`web/` 目录），标准库的 SimpleHTTPRequestHandler |
| 8001 | 状态帧 WS，30 Hz，68 字节定长二进制 |
| 8765 | 桥进程，另起，在 WSL 里 |

为什么是两个端口：静态文件用标准库最稳，WS 得用 `websockets` 库，标准库没有。两条路各用各的，一个进程起两个 listener 就够。

数据源可插拔（`twin/server/sources.py`）。默认 `motion-library`，拿动作库当实机替身，没有机械臂也能跑完整链路；接实机时 `--source remote` 连桥。前端一行都不用改，字节布局和语义没变。

浏览器侧：解 68 字节帧，每个关节按 `k = 1 - e^(-15·Δt)` 指数逼近目标角，再 `setJointValue()`。指数形式跟帧率无关，掉帧不会让动作变慢。

## 2 预设动作

### 动作是手编关键帧

一个动作一个 JSON，放在 `twin/server/motions/`：

```json
{
  "name": "wave",
  "title": "挥手",
  "poses": [
    { "move": 0.8, "hold": 0.1, "joints": [0, 0, 0, 0, -90, 0] },
    { "move": 0.9, "hold": 0.2, "joints": [0, -55, 35, 0, -90, 45] },
    { "move": 0.32, "hold": 0.04, "joints": [0, -55, 35, -32, -72, 45] },
    ...
  ]
}
```

`joints` 是六个关节角，单位度，顺序固定：底座回转、肩部抬落、肘部弯伸、腕部俯仰、腕部自转、夹爪。`move` 是从上一个姿态走到这个姿态用几秒，`hold` 是到位后停几秒。

校验脚本会拦两种情况：首尾姿态不一致，整段循环接不上；首帧不等于中性姿态 `[0,0,0,0,-90,0]`，动作之间接得生硬。三个动作按 `wave`、`pick_red_block`、`bow` 的顺序循环，中间停 1 秒。

### 采样

`Action.sample(τ)` 把时间轴铺成插值段和停留段交替：

```
τ ──▶ 找落在哪个 pose 的 move 段
      u = (τ − 段起点) / move
      joints = lerp(prev, pose, u²(3−2u))
```

smoothstep 两端速度为 0，每个关键帧前后都不会生出折角。挥手那几下只给 0.32 秒，换成线性插值，每一下都像被硬拽。

### 谁在播

桥自己播，后端不算每一帧再发指令给机械臂。

`robot/motions.py` 的 `Keyframes` 直接复用 `twin/server/library.py` 的 `Action` 和 `MotionLibrary`，只挪了播放时钟。复用而不是复制，是因为代码面板判断是否停在某个关键帧用的是 0.05° 容差，两份实现差一点，面板就永远显示对不上。

### 怎么落到舵机上

桥的 Reader 线程 50 Hz 转一圈，先按当前档位写，再读回来出帧：

```
Drive.tick(now)
   ├ teleop    → leader.get_action()              实机空间，直接透传
   ├ keyframes → kf.advance(dt) → sample()        数字层空间，六度
   │             → twin_to_raw6()                 减 offset，转实机空间
   └ hold      → None，这一档不写指令
          ↓
   切档后 2 秒内，与切换那一刻的实际位置做 smoothstep 混合
          ↓
   action_from_raw6() → SerialRobot.send_action() → Feetech 总线
          ↓
   立刻 get_observation() → 68 字节帧 → :8765
```

容易讲混的一点：数字层显示的角度和实机真正到达的角度是两件事。发出去的是目标，推给屏幕的是读回值。屏幕跟读回值，臂没跟上时屏幕也不会假装跟上。

### 单位换算

两个方向都要过一遍：写之前 `twin_to_raw6()` 减零位 offset，读回来 `to_twin_deg()` 加回来。夹爪单独一套，LeRobot 用 0 到 100 行程，URDF 用 −10° 到 100°，`grip_to_deg()` 线性映射。

offsets 必须实测量（`--capture-zero`），不能按公式推。腕部那一项正常是 −87° 左右，不是 0：数字层的 −90° 对应实机读数 0，差的 90° 就落在这个 offset 里。推错了整体偏几十度，动作再顺也是假的。

### 暂停与切档

暂停只冻结关键帧时钟，输出停在当前采样值并继续写。臂是停住，不是松劲。

切档有 2 秒 smoothstep 过渡。没有它，从蜷缩姿态进预设会直接甩到零位，看着像故障。

## 3 遥操

桥开两个串口，leader 在 ACM0，follower 在 ACM1。每圈读 leader 的 `get_action()` 写给 follower。官方 `lerobot-teleoperate` 就是这个做法，leader 的读数本身就在实机空间，不用换算。

遥操档和其他两档共用同一条写路径，区别只在目标来源。切档不重启进程，也不断扭矩。

默认不加档位时桥是只读的，连上之后立刻断掉 follower 扭矩。否则舵机使能着，臂硬得像焊住，根本掰不动。要让它自己撑住姿态，加 `--keep-torque`。

### 反向（顺带一提）

只在遥操档发生。

- 第 N 次进遥操档，奇数次同步，偶数次反向
- 反向的是三个关节：底座回转、肘、腕俯仰。规则是 `target = 2×零位 − 实机角`，夹爪不参与
- 过渡 1 秒 smoothstep

改的只是状态帧里的 `target`。`actual` 永远是实机读数值，所以屏幕上的臂和实物对不上，读数本身却是真的。偏差是可解释的，不是信号坏了。

## 4 艺术风格

数字层的视觉基准是拿网格线把模型量出来：表面一层很淡的受光面，网格按三个轴向做三平面投影，轮廓再勾一道 rim。远看是灰的、有体积，近看能看出每一块是由坐标量出来的。

不用 UV 是实际原因：STL 没有 UV，逐个零件展 UV 又慢、接缝也对不齐。用局部坐标直接切三个方向，接缝天然落在零件边界上，读起来像制图。

```glsl
vec3 weights = pow(abs(normalize(vLocalNormal)), vec3(7.0));
vec3 p = vLocal / spacing;
float grid = dot(weights, vec3(crossed(p.yz), crossed(p.xz), crossed(p.xy)));
```

法线决定哪两个轴可见，背对镜头的平面不投影。`pow(..., 7.0)` 让过渡集中在 45° 附近：正对一个面时几乎只有那一个面的网格，转到棱角时两个面交叉。

风格由两个正交的维度组合出来：

| 维度 | 取值 | 效果 |
|---|---|---|
| 机身质感 `body` | `grid` / `solid` | 三平面网格；或磨砂黑主体加近白夹爪、深色舵机，改版前那套 |
| 填充度 `fill` | 0–100 | 100 是实心受光面；0 只剩线，着色器切到 ghost 分支，背面线压到 0.14 保持前后可读 |

在此之上是场景参数：网格疏密 3 到 20 mm、线宽 40% 到 170%、受光强度、光向、机位方位与俯仰、缩放、代码滚动速度。

六个预设：

| 预设 | 机身 | 什么时候用 |
|---|---|---|
| 展览 · 深灰网格 | grid, fill 82 | 默认。两块屏同一个深灰底，红色强调关闭 |
| 经典 · 白纸黑臂 | solid, fill 82 | 改版前那套。现场灯光乱时，纯色比网格更容易判断姿态 |
| 双白 · 纸 | grid, fill 88 | 两块屏都浅色，房间也要调亮 |
| 线框 · 透明 | grid, fill 0 | 只有线，没有面 |
| 蓝网格 · 深 | grid, fill 84 | 冷色压得住现场的暖光 |
| 单色 + 红 | grid, accent red | 只把红点留在代码行的细线上，其余全灰 |

颜色只写在 CSS 一处，3D 用 `getComputedStyle` 读，所以不会出现面板改了 3D 没改这种半生效状态。参数都在操作台上，改完通过后端 WS 推给两块观众屏。它们各自是独立的 Chrome profile，`localStorage` 和 `BroadcastChannel` 在它们之间不互通。

## 5 跑起来

需要 **Python 3.12+**，前端零构建、不需要 npm。

```bash
pip install -r twin/requirements.txt
python twin/tools/fetch_assets.py   # 第一次必跑，唯一需要外网的一步
python twin/server/main.py          # http://127.0.0.1:8000/
```

不接机械臂时默认用动作库当替身，三个动作自己循环。接实机：WSL 里先起桥，再 `--source remote`。

Windows 一键起全套：

```bat
scripts\start_demo.cmd              rem 展览模式，两块屏全屏
scripts\start_demo.cmd -NoRobot     rem 不接机械臂，只演屏幕
```

| 窗口 | 地址 |
|---|---|
| 数字层 | `http://127.0.0.1:8000/?view=twin&mode=exhibition` |
| 代码层 | `http://127.0.0.1:8000/?view=code&mode=exhibition` |
| 操作台 | `http://127.0.0.1:8000/?view=both` |

### 目录

| 目录 | 内容 |
|---|---|
| `robot/` | 桥进程：独占串口、三种驱动档、预设动作播放器 |
| `twin/server/` | 后端：`protocol.py` 帧契约、`pipeline.py` 时钟与偏离调度、`sources.py` 数据源 |
| `twin/web/src/` | 前端零构建：`robot.js` 加载与材质、`main.js` 渲染循环、`block.js` 抓取、`console.js` 代码层 |
| `twin/tools/` | `fetch_assets.py` 取资产、`selftest.mjs` 自检 |
| `scripts/` | 启停脚本 |
| `preparation/` | 课程文档：提案、技术方案、时间线 |

### 开源来源

| 用途 | 来源 | 许可 |
|---|---|---|
| 3D 渲染 | [three.js](https://github.com/mrdoob/three.js) r186 | MIT |
| URDF 解析 | [urdf-loader](https://github.com/gkjohnson/urdf-loader) 0.13.1 | Apache-2.0 |
| 机器人模型 | [TheRobotStudio/SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100)，`Simulation/SO101/` | 以上游为准 |
| 关节命名与量纲 | [LeRobot](https://github.com/huggingface/lerobot) | Apache-2.0 |

课程演示用，不是生产件。

---

<a name="en"></a>

# Digital Layer — Technical Report

## 0 The installation

| | What | Where |
|---|---|---|
| Ⅰ Physical | SO-ARM101, leader–follower, teleoperable, plays preset motions | `robot/` |
| Ⅱ Digital | The 3D double in the browser, the only layer allowed to diverge | `twin/web/` |
| Ⅲ Code | The code driving this very frame, scrolling full screen | `twin/web/src/code-plates.js` |

Only the digital layer diverges. The code panel and the physical arm stay bound to real state: two true, one allowed to lie.

## 1 Technology

### The arm model

SO-ARM101 is TheRobotStudio's open desktop arm. This repo takes the `Simulation/SO101/` set from `SO-ARM100`. The model is a URDF plus 13 STL files, with 17 visual references reusing those 13.

Rendering is three.js r186 with urdf-loader 0.13.1. Both are vendored locally under `twin/web/vendor/` instead of loaded from a CDN, because the venue is a classroom and the network is the one thing you cannot rely on.

A few places that go wrong easily:

- URDF is Z-up, three.js is Y-up. Rotate the root only; patching rotation per mesh tears the model apart.
- Mesh geometry is cached by resolved path. urdf-loader creates a fresh STLLoader per mesh, so without a cache every reference refetches.
- The bounding box can only be computed in `onReady`. `onComplete` means the XML is parsed while meshes are still loading, so the box reads `(0,0,0)` and the camera lands nowhere.

Joint naming and units follow LeRobot: six joints, degrees, and a separate 0–100 range for the gripper.

### Why there is a WSL

lerobot is a Linux stack and `SO101Follower` talks over a Feetech bus. Serial ports are point-to-point, so one device is open to one process at a time, while teleoperation, preset playback and inference all want to read and write the same follower.

USB devices are therefore forwarded from Windows into WSL with `usbipd`, and the serial ports live entirely on the WSL side. Windows only renders; it never touches hardware.

| Device | Role |
|---|---|
| `/dev/ttyACM0` | leader, the one a human holds |
| `/dev/ttyACM1` | follower, the one that moves |

### The bridge process

`robot/robot_bridge.py`, resident in WSL, owning the follower port:

```
get_observation()  ──50 Hz──▶ six joint angles in digital space  ──30 Hz──▶ 68-byte frame ──▶ ws://:8765
   serial reads                 zero offsets + gripper mapping                     clients
```

Three drive modes (teleop, preset, hold) switch inside one process. These used to be three separate processes; every switch meant killing one, and a killed process drops torque, so the arm collapses. Merged, the port is opened exactly once. On a read failure the bridge freezes on the last frame and keeps pushing. It never substitutes zeros and never exits.

### Backend and browser

`twin/server/main.py` runs two listeners in one process:

| Port | Content |
|---|---|
| 8000 | Static files (`web/`), stdlib `SimpleHTTPRequestHandler` |
| 8001 | State frames over WS, 30 Hz, 68-byte fixed-length binary |
| 8765 | The bridge, separate, in WSL |

Why two ports: stdlib is the most reliable option for static files, and WS needs the `websockets` library because stdlib has none. Each path uses its own tool, and one process hosts both.

The data source is pluggable (`twin/server/sources.py`). `motion-library` is the default: the keyframe library stands in for the arm, so the whole chain runs without hardware. To read the bridge, pass `--source remote`. The frontend changes nothing either way, since the byte layout and its semantics stay put.

In the browser: decode 68 bytes, move each joint toward its target by `k = 1 - e^(-15·Δt)`, then `setJointValue()`. The exponential form is frame-rate independent, so a dropped frame never slows the motion.

## 2 Preset motions

### Hand-authored keyframes

One JSON per action, in `twin/server/motions/`:

```json
{
  "name": "wave",
  "title": "Wave",
  "poses": [
    { "move": 0.8, "hold": 0.1, "joints": [0, 0, 0, 0, -90, 0] },
    { "move": 0.9, "hold": 0.2, "joints": [0, -55, 35, 0, -90, 45] },
    { "move": 0.32, "hold": 0.04, "joints": [0, -55, 35, -32, -72, 45] },
    ...
  ]
}
```

`joints` holds six angles in degrees, always in this order: base pan, shoulder lift, elbow flex, wrist flex, wrist roll, gripper. `move` is the seconds spent travelling from the previous pose to this one; `hold` is the seconds spent resting there.

The validator rejects two things: first and last pose disagreeing, which leaves the cycle open, and a first pose that is not the neutral pose `[0,0,0,0,-90,0]`, which makes transitions between actions jerky. The three actions loop as `wave`, `pick_red_block`, `bow`, with a one-second gap.

### Sampling

`Action.sample(τ)` lays the timeline out as alternating interpolate and hold segments:

```
τ ──▶ find the pose whose move segment contains it
      u = (τ − segment start) / move
      joints = lerp(prev, pose, u²(3−2u))
```

`smoothstep` has zero velocity at both ends, so no keyframe produces a corner. The swings in the wave get 0.32 s each; with linear interpolation every one of them looks yanked.

### Who plays it

The bridge plays it itself. The backend does not compute frames and stream commands to the arm.

`robot/motions.py` reuses `Action` and `MotionLibrary` from `twin/server/library.py`, only relocating the playhead. Reuse rather than copy, because the code panel checks "resting on keyframe N" with a 0.05° tolerance, and two implementations that differ even slightly leave the panel permanently out of sync.

### How it reaches the servos

The bridge's reader thread runs at 50 Hz: write according to the current mode first, then read back to produce a frame.

```
Drive.tick(now)
   ├ teleop    → leader.get_action()              already hardware space, passed through
   ├ keyframes → kf.advance(dt) → sample()        digital space, six degrees
   │             → twin_to_raw6()                 subtract offsets, to hardware space
   └ hold      → None, this mode writes nothing
          ↓
   for 2 s after a mode change, smoothstep-blend from the position at the switch
          ↓
   action_from_raw6() → SerialRobot.send_action() → Feetech bus
          ↓
   get_observation() → 68-byte frame → :8765
```

Easy to muddle when presenting: the angle the digital layer displays and the angle the arm actually reaches are two different things. What goes out is a target; what goes to the screen is a read-back. The screen follows the read-back, so when the arm falls behind the screen does not pretend otherwise.

### Unit conversion

Both directions go through it: `twin_to_raw6()` subtracts zero offsets before writing, `to_twin_deg()` adds them back on read. The gripper has its own mapping, since LeRobot uses a 0–100 range and the URDF uses −10° to 100°, with `grip_to_deg()` interpolating between them.

Offsets must be measured (`--capture-zero`), never derived. The wrist entry comes out around −87°, not 0: digital −90° corresponds to a hardware reading of 0, and the 90° difference belongs in that offset. Derive it wrong and the whole figure sits tens of degrees off. Smooth motion, still a lie.

### Pause and mode changes

Pause only freezes the keyframe clock. Output holds at the current sample and keeps being written, so the arm stops moving without going limp.

Mode changes blend over 2 seconds with smoothstep. Without it, switching from a curled pose into a preset snaps straight to neutral, which reads as failure.

## 3 Teleoperation

The bridge opens two ports, leader on ACM0 and follower on ACM1. Each cycle it reads `leader.get_action()` and writes it to the follower. That is what the official `lerobot-teleoperate` does: leader readings are already in hardware space and need no conversion.

Teleop shares the same write path as the other two modes; only the target source differs. Switching never restarts the process or drops torque.

By default the bridge is read-only and disables follower torque immediately on connect. Otherwise the servos stay energised and the arm is as stiff as welded, impossible to pose by hand. Add `--keep-torque` when it should hold a pose on its own.

### Mirroring, briefly

It happens only in teleop mode.

- On the n-th entry into teleop, odd entries sync and even entries mirror
- Three joints mirror: base pan, elbow, wrist pitch. The rule is `target = 2 × neutral − hardware angle`, and the gripper never participates
- The change blends over 1 second with smoothstep

Only `target` in the frame is altered. `actual` is always the hardware reading, so the on-screen arm disagrees with the object in front of you while the numbers stay true. The divergence is explained, not a broken signal.

## 4 Visual styles

The visual premise is measuring the model with grid lines: a faint lit surface, a grid projected triplanar along three axes, and a rim term along the silhouette. Grey and volumetric at a distance, and up close you can see each part comes out of coordinates.

No UVs, for a practical reason. STL has none, and unwrapping each part is slow with seams that never line up. Slicing the grid along three local axes puts seams exactly on part boundaries, which ends up looking like technical drawing.

```glsl
vec3 weights = pow(abs(normalize(vLocalNormal)), vec3(7.0));
vec3 p = vLocal / spacing;
float grid = dot(weights, vec3(crossed(p.yz), crossed(p.xz), crossed(p.xy)));
```

The normal decides which two axes are visible; planes facing away from the camera do not project. `pow(..., 7.0)` concentrates the blend near 45°, so a face-on view shows mostly one plane's grid and an edge-on view shows two crossing.

Styles come from two orthogonal dimensions:

| Dimension | Values | Effect |
|---|---|---|
| Body `body` | `grid` / `solid` | Triplanar grid; or matte black body with near-white jaws and dark servos, the pre-revision look |
| Fill `fill` | 0–100 | 100 is a solid lit surface. 0 leaves lines only, switching the shader to its ghost branch with back faces at 0.14 so front and back stay readable |

Scene parameters sit on top: grid spacing 3 to 20 mm, line width 40% to 170%, lighting strength, light direction, camera azimuth and elevation, zoom, and code scroll speed.

Six presets:

| Preset | Body | When to use |
|---|---|---|
| Exhibition · charcoal grid | grid, fill 82 | Default. Both screens on the same charcoal ground, red accent off |
| Classic · paper and black | solid, fill 82 | The pre-revision look. Under messy venue lighting, solid reads pose faster than grid |
| Paper · both white | grid, fill 88 | Both screens light, and the room has to be brightened too |
| Wireframe · transparent | grid, fill 0 | Lines only, no surfaces |
| Blue grid · dark | grid, fill 84 | Cool cast that holds up against warm venue light |
| Mono + red | grid, accent red | Red kept only on code rule lines, everything else grey |

Colours are written in CSS once and read back by the 3D layer through `getComputedStyle`, so there is no half-applied state where the panel changed and the model did not. Every parameter lives on the operator console and is pushed to both audience screens over the backend WS. Each screen is a separate Chrome profile, and `localStorage` and `BroadcastChannel` do not cross between them.

## 5 Running it

Requires **Python 3.12+**. The frontend has no build step and needs no npm.

```bash
pip install -r twin/requirements.txt
python twin/tools/fetch_assets.py   # first run only; the only step needing network
python twin/server/main.py          # http://127.0.0.1:8000/
```

Without hardware, the keyframe library stands in and the three actions loop on their own. With hardware: start the bridge in WSL first, then pass `--source remote`.

One-command startup on Windows:

```bat
scripts\start_demo.cmd              rem exhibition mode, both screens fullscreen
scripts\start_demo.cmd -NoRobot     rem no arm, screens only
```

| Window | URL |
|---|---|
| Digital | `http://127.0.0.1:8000/?view=twin&mode=exhibition` |
| Code | `http://127.0.0.1:8000/?view=code&mode=exhibition` |
| Console | `http://127.0.0.1:8000/?view=both` |

### Layout

| Path | Contents |
|---|---|
| `robot/` | Bridge: owns the serial port, three drive modes, keyframe player |
| `twin/server/` | Backend: `protocol.py` frame contract, `pipeline.py` clock and divergence scheduling, `sources.py` data sources |
| `twin/web/src/` | Build-free frontend: `robot.js` loading and materials, `main.js` render loop, `block.js` grasping, `console.js` code panel |
| `twin/tools/` | `fetch_assets.py` asset fetch, `selftest.mjs` self-test |
| `scripts/` | Start/stop scripts |
| `preparation/` | Course documents: proposal, tech plan, timeline |

### Upstream

| Use | Source | Licence |
|---|---|---|
| 3D rendering | [three.js](https://github.com/mrdoob/three.js) r186 | MIT |
| URDF parsing | [urdf-loader](https://github.com/gkjohnson/urdf-loader) 0.13.1 | Apache-2.0 |
| Robot model | [TheRobotStudio/SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100), `Simulation/SO101/` | per upstream |
| Joint naming and units | [LeRobot](https://github.com/huggingface/lerobot) | Apache-2.0 |

Course demo, not production.
