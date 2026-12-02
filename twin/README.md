# 数字层 · Digital Layer

课程项目「一臂三身」里屏幕那一侧。装置由三层组成：真实机械臂（SO-ARM101）＋屏幕左半的数字层（3D 数字孪生）＋屏幕右半的代码面板。

这个仓库是**数字层**：一个 Python 后端按 30 Hz 广播六个关节角，一个零构建的浏览器前端把它渲染成随动的机械臂，并把这条数据通路本身显示在屏幕右半。硬件侧在 `../robot/`——一个常驻进程独占串口，三种驱动档（遥操 / 预设动作 / 停住）在它里面切。

演示时两块外接屏各开一个窗口：`?view=twin` 只有数字层，`?view=code` 只有代码层。`?view=both`（默认）是一块屏上并排两块，本机单屏验证用这个。展览模式（`?mode=exhibition`）是启动脚本的默认：屏上只剩机械臂和一段代码，操作者入口不生成节点。要带标题条的普通观众页，URL 去掉 `mode=exhibition`，或启动脚本加 `-NoExhibition`。

一键起全套见 [`../scripts/README.md`](../scripts/README.md)。

## 快速开始

需要 **Python 3.12+** 和 **Node 22+**（Node 只在跑自检与探测脚本时用到，它们依赖 Node 内置的 `WebSocket`）。前端零构建，不需要 npm。

```bash
git clone <repo> && cd <repo>

python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r twin/requirements.txt

python twin/tools/fetch_assets.py  # 第一次必跑：拉 three / urdf-loader / SO-101 的 URDF 与 STL
python twin/server/main.py         # 起服务
```

浏览器打开 `http://127.0.0.1:8000/`。

`fetch_assets.py` 是**唯一需要外网的一步**。它同时做四层校验：文件存在与大小、vendor 的 import 闭包完整、URDF 能解析、URDF 引用的网格都在。缺什么直接报出来，不会等到页面白屏才发现。

### 常用开关

```bash
python twin/server/main.py --http-port 8080 --ws-port 8081   # 换端口
python twin/server/main.py --no-record                       # 不写 JSONL 留档
python twin/server/main.py --quiet                           # 不每 5 秒打一行进度
python twin/server/main.py --source remote --remote-url ws://localhost:8765   # 接实机（桥进程见 ../robot/README.md）
python twin/tools/serve.py                                   # 纯静态服务，页面停在零位
python twin/server/library.py --check                        # 只校验三个动作文件，不起服务
```

页面参数：`?view=twin|code|both` 选视图（默认 both），`?mode=exhibition` 展览模式（无调参入口），`?preset=exhibition|classic|paper|wire|blue|mono` 换配色（默认 exhibition；`classic` 是改版前那套白纸黑臂），`?op=1` 强制显示操作者入口，`?panel=0` 不要手动控制抽屉，`?plate=0|1|2` 钉住代码层里的某一块，`?diag=1` 左下角打印实时状态，`?ws=0` 不连后端只看静态模型，`?ws=ws://...` 换状态帧地址。

配色与场景参数也能直接写在 URL 上（`?twin=paper&code=dark&body=solid&fill=70&spacing=8&scroll=220`），操作者入口里有同一组控件，可以命名保存、导出/导入 JSON。这些只影响表现层。

**操作台改完参数，两块观众屏会立刻跟着变**（同源跨窗口广播），刷新也会保留上一次的设置。要钉死某个窗口的配色就在它的 URL 上写 `?preset=...`，那样它不再跟随操作台。

驱动档在代码层最上面三个按钮，键盘 `1` 遥操跟随 / `2` 自动·预设 / `3` 停住 / `0` 暂停继续。三个入口发的都是同一条 WS 控制消息，后端转给 `../robot/robot_bridge.py`。

## 开源来源

本项目的形态不是从零设计的，几个关键结构来自上游：

| 用途 | 来源 | 说明 |
|---|---|---|
| 3D 渲染 | [three.js](https://github.com/mrdoob/three.js) `r186` | MIT |
| URDF 解析 | [urdf-loader](https://github.com/gkjohnson/urdf-loader) `0.13.1` | Apache-2.0 |
| 机器人模型 | [TheRobotStudio/SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100) 的 `Simulation/SO101/` | URDF 与 STL，许可以上游为准 |
| 关节命名与量纲 | [LeRobot](https://github.com/huggingface/lerobot) | 六个关节名与 `use_degrees=True` 的顺序照它来 |

两个前端依赖**故意不用 CDN**，以本地文件形式放在 `web/vendor/`。演示现场在教室，网络不可靠，这是整个项目唯一对外网有依赖的地方，用本地副本把它摘掉。版本与文件清单见 [`web/vendor/SOURCES.md`](web/vendor/SOURCES.md)。

## 目录

```
requirements.txt      Python 侧依赖（只有 websockets）
server/               后端
  main.py             入口：装配各环、起两个 listener、按 30Hz 推进
  config.py           可调参数集中一处（端口、频率、动作顺序）
  protocol.py         状态帧打包/解包。与 web/src/frame.js 是一对，改一边必须改另一边
  library.py          动作库：加载、按时间采样、--check 校验
  sources.py          数据源。MotionLibrarySource（默认）/ RemoteStateSource（连 WSL 里桥进程读实机）
  pipeline.py         播放时钟、零位标定、模式调度
  broadcast.py        状态帧广播、上行控制、JSONL 留档
  static.py           静态文件服务，tools/serve.py 与它共用这一份
  motions/            三个动作的关键帧 JSON
web/                  静态根，后端直接 serve 这个目录
  index.html          importmap + 页面骨架
  src/                全部前端代码，零构建。console.js 是屏幕右半，code-plates.js 是它显示的内容
  vendor/             第三方依赖本地副本（脚本下载，不入库）
  models/so101/       官方 URDF 与 13 个 STL（同上）
tools/
  cdp.mjs             无头 Chrome + CDP 的共用部分
  fetch_assets.py     下载 + 校验资产
  serve.py            纯前端开发用的静态服务器
  selftest.mjs        端到端自检
  probe.mjs           对着活页面跑一段 JS，量数据用
run/                  JSONL 留档，只保留最近 5 个（--no-record 可关）
```

## 当前实现的功能

![实况](live.png)

屏幕上并排着两块屏，中间隔开一段、各有边框和标题条：左边是机械臂的像，右边是它的代码。

**左屏 · 数字层** 是白纸上的一台黑机械臂，夹爪是白的 —— 和桌上那台实物一致。相机自动取景，可拖拽旋转、滚轮缩放、右键平移，手臂按后端发来的 30 Hz 状态帧做指数插值跟过去。白底上有一层极淡的印刷网点，模型在网格上投下柔和的影子。标题条上是模式读数（跟随 / 反向 / 无关运动），偏离发生时整块左屏勾红。

右下角有一个**关节角**菜单，点一下展开：六个关节的当前角度、行程尺、滑块都在里面。滑块拨了就是接管，和代码层那个抽屉是同一个组件、同一份数值。

那个红色方块**平时不存在**：只有当前在演夹取动作、夹爪合拢到能罩住它、咬合点也确实落在那个位置时，才以淡入的方式出现在夹爪里；松口后停在放下的地方淡出。所以观众看到的是「夹起来的那一下，方块才成立」，而不是地上一直摆着一块砖。

**右屏 · 代码层** 是黑底上的彩色代码，配色按 VS Code Dark+ 来：关键字蓝、控制流紫、函数黄、字符串橙、数字绿。块与块之间每 14 秒换一次，换的时候旧内容往上抽走淡出、新内容从下面浮上来；内容超出时上下边缘渐隐进黑里，当前行跟着高亮往下滚 —— 观众看到的是一直有代码在跑，不是一个静止的列表。高亮由真实状态决定（暂停、模式、目标与实际的差、视图状态），不是定时器在跑。

**驱动档**在右屏最上面：`遥操跟随`（人握着 leader，follower 跟着，屏幕跟着 follower）/ `自动 · 预设`（桥按 `server/motions/*.json` 回放）/ `停住`（不写指令，舵机自己保持）。换档有 2 秒平滑过渡，不会瞬间甩过去，也不会掉扭矩。

**三个动作循环。** 机械臂自己循环做三个动作：挥手 → 夹红色方块 → 鞠躬，动作之间停 1 秒。动作是手编关键帧（`server/motions/*.json`），改完重启后端即可。

**关节角菜单。** 两块屏上各有一个入口：左屏右下角那个胶囊，和代码层最下面的抽屉。展开后是六个关节滑块，拖动能直接摆姿态。拖动即接管——状态帧不再写关节值，按「回到跟随」退出。抽屉里还有三个按钮：**暂停**（冻结后端的播放时钟，不是断开连接）、**记录姿态**（把当前六关节角追加到 `server/motions/_draft.json`）、**回零位**。暂停和接管是两件正交的事：前者管「后端播不播」，后者管「本地谁写关节值」。
