import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
// urdf-loader 是 default export，不是具名的
import URDFLoader from 'urdf-loader';
import { JOINT_ORDER } from './frame.js';

// 同一个 STL 会被多个 link 引用（SO-101 的 17 处 visual 只用到 13 个文件），
// 而 urdf-loader 给每个 mesh 都新建一个 STLLoader，也就是每次都重新取一遍。
// 这里自己按解析后的路径缓存几何，13 个文件各取一次。
const geometryCache = new Map();

function installMeshCache(loader) {
  const fallback = URDFLoader.prototype.defaultMeshLoader;
  loader.loadMeshCb = (path, manager, material, done) => {
    if (!/\.stl$/i.test(path)) {
      fallback.call(loader, path, manager, material, done);
      return;
    }

    const makeMesh = (geom) => new THREE.Mesh(geom, material || new THREE.MeshPhongMaterial());

    const cached = geometryCache.get(path);
    if (cached) {
      done(makeMesh(cached));
      return;
    }

    new STLLoader(manager).load(
      path,
      (geom) => {
        geometryCache.set(path, geom);
        done(makeMesh(geom));
      },
      null,
      (err) => done(null, err),
    );
  };
}

/**
 * 加载 URDF。
 *
 * 两条纪律：
 *  - onComplete 只代表 XML 解析完，此时网格还在加载。改材质 / 算包围盒 / 取景
 *    一律走 onReady（由 LoadingManager.onLoad 触发）。
 *  - workingPath 不要手动设，urdf-loader 会从 load(url) 自己推导出 URDF 所在目录，
 *    URDF 里写的相对路径 assets/xxx.stl 就是照这个目录解析的。
 */
export function loadRobot(scene, url, { onReady, onError }) {
  const manager = new THREE.LoadingManager();
  const loader = new URDFLoader(manager);
  // parseCollision 默认 false，只加载 13 个 visual 网格，不会翻倍
  installMeshCache(loader);

  let robot = null;
  let fired = false;
  let managerDone = false;

  const fire = (r) => {
    if (fired) return;
    fired = true;
    onReady(r);
  };

  // 兜住两种到达顺序：网格先加载完、或 URDF 回调先到
  manager.onLoad = () => {
    managerDone = true;
    if (robot) fire(robot);
  };

  loader.load(
    url,
    (r) => {
      robot = r;
      // Z-up → Y-up：只转根节点，逐个网格补旋转会把模型拆散
      r.rotation.set(-Math.PI / 2, 0, 0);
      scene.add(r);
      if (managerDone) fire(r);
    },
    undefined,
    (err) => {
      console.error('[twin] URDF 加载失败', err);
      onError?.(err);
    },
  );

  return { loader, manager };
}

/** 读一个关节当前的角度（弧度）。jointValue 在 urdf-loader 里是数组，
 *  为了兼容可能的标量实现，两种都认。 */
export function readJointAngle(joint) {
  const v = joint?.jointValue;
  if (typeof v === 'number') return v;
  if (Array.isArray(v) && v.length) return Number(v[0]) || 0;
  return 0;
}

/** 按 JOINT_ORDER 取出受驱动关节及其限位（弧度） */
export function listJoints(robot) {
  const out = [];
  for (const name of JOINT_ORDER) {
    const joint = robot.joints?.[name];
    if (!joint || joint.jointType === 'fixed') continue;
    const lower = Number.isFinite(joint.limit?.lower) ? joint.limit.lower : -Math.PI;
    const upper = Number.isFinite(joint.limit?.upper) ? joint.limit.upper : Math.PI;
    out.push({ name, joint, lower, upper });
  }
  return out;
}

/** 数一下真的加载到几个网格 —— 13 个零件才对 */
export function countMeshes(root) {
  let n = 0;
  root.traverse((o) => {
    if (o.isMesh) n += 1;
  });
  return n;
}

// 机身配色（纯色退路）：**黑的主体 + 白的夹爪**，和桌上那台实物一致。
//
// URDF 里只有两个材质：
//   3d_printed = rgba 1.0 0.82 0.12（黄）—— 3D 打印件
//   sts3215    = rgba 0.1 0.1 0.1（黑灰）—— 舵机
// 光靠这两个材质名分不出"主体"和"夹爪"，所以按 link 名再切一刀：
//   gripper_link / moving_jaw_so101_v1_link 上的打印件 = 白（颚片）
//   其余打印件 = 磨砂黑（臂体）
//   舵机始终是深色（实物就是黑色塑料壳）
//
// 默认走网格材质（见 makeGridMaterial）；纯色这套留着给 ?solid=1 与
// "看轮廓/对实物"时切换 —— 现场灯光乱的时候，纯色比网格更容易判断姿态。
const BODY_COLOR = new THREE.Color('#1a1b1f');
const SERVO_COLOR = new THREE.Color('#0d0e10');
// 夹爪要「更白」：白到接近纯白，但不能和纸底撞色 —— 纸是 #f3f1ec（暖），
// 这里偏冷一点点（同亮度、蓝通道略高），靠冷暖差而不是明度差把两片颚从背景里分出来。
const JAW_COLOR = new THREE.Color('#fbfcfa');

/** 往上找最近的 URDF link 名。夹爪判定靠它，不靠网格文件名 */
function linkNameOf(obj) {
  let p = obj;
  while (p) {
    if (p.isURDFLink) return p.name || '';
    p = p.parent;
  }
  return '';
}

const isJawLink = (name) => /^(gripper|moving_jaw)/i.test(name);

/** 三个共享材质，全模型最多三份，减少 draw call 与状态切换 */
function makePalette() {
  const mk = (kind, color, roughness, metalness) =>
    new THREE.MeshStandardMaterial({
      name: `twin-${kind}`,
      color,
      roughness,
      metalness,
      side: THREE.DoubleSide,
    });
  return {
    body: mk('body', BODY_COLOR, 0.54, 0.16),
    servo: mk('servo', SERVO_COLOR, 0.36, 0.46),
    jaw: mk('jaw', JAW_COLOR, 0.66, 0.02),
  };
}

// ───────────────────────────────────────── 网格材质
//
// 展览的视觉基准（V4）不是"给模型上色"，而是**用网格线把它量出来**：
// 表面是一层很淡的受光面，网格线按三个轴向的三平面投影画在上面，
// 轮廓再勾一档 rim。远看是灰的、有体积；近看能看出每一块是由坐标量出来的。
//
// 三平面而不是 UV：STL 没有 UV，逐个零件展 UV 既慢又会接缝对不齐。
// 用局部坐标直接切三个方向的网格，接缝天然落在零件边界上，读起来反而像制图。
//
// 参数都由 appearance.js 的配置驱动，颜色从 CSS 读（配色只写在 styles.css 一处）。

const GRID_VERT = /* glsl */ `
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying vec3 vNormalV;
varying vec3 vNormalW;
void main() {
  vLocal = position;
  vLocalNormal = normal;
  vNormalV = normalize(normalMatrix * normal);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const GRID_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uFace;
uniform vec3 uLine;
uniform vec3 uRim;
uniform vec3 uLamp;
uniform float uSpacing;
uniform float uLineWidth;
uniform float uFill;
uniform float uLighting;
uniform float uOpacity;
uniform bool uGhost;
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying vec3 vNormalV;
varying vec3 vNormalW;

// 一格双线：横纵两组线在同一个 uv 里算，取较大值。
// fwidth 保证线宽在远处不糊成一片灰、近处不变成粗条。
float crossed(vec2 uv) {
  vec2 aa = max(fwidth(uv), vec2(0.0003));
  vec2 dist = abs(fract(uv + 0.5) - 0.5);
  float fade = 1.0 - smoothstep(0.15, 0.48, max(aa.x, aa.y));
  vec2 line = (1.0 - smoothstep(aa * 0.08, aa * uLineWidth, dist)) * fade;
  return max(line.x, line.y);
}

void main() {
  // 用**法线**决定哪两个轴可见（背对镜头的那个平面不投影），坐标仍用局部位置
  vec3 weights = pow(abs(normalize(vLocalNormal)), vec3(7.0));
  weights /= max(dot(weights, vec3(1.0)), 0.001);

  vec3 p = vLocal / max(uSpacing, 0.0005);
  float grid = dot(weights, vec3(crossed(p.yz), crossed(p.xz), crossed(p.xy)));

  // 轮廓：法线越偏离视线越亮。体积感全靠这一道，深色底上尤其明显
  float edge = pow(1.0 - abs(normalize(vNormalV).z), 3.0);
  float diffuse = max(dot(normalize(vNormalW), normalize(uLamp)), 0.0);
  float shade = clamp(1.0 + uLighting * (diffuse - 0.57), 0.34, 1.32);
  vec3 base = clamp(uFace * shade, 0.0, 1.0);
  float ink = clamp(grid * 0.76 + edge * 0.27, 0.0, 1.0);

  if (uGhost) {
    // 只有线、没有面。背面线压到很低，不然里外两层叠在一起读不出前后
    float opacity = grid * (gl_FrontFacing ? 0.70 : 0.14) + edge * (gl_FrontFacing ? 0.22 : 0.045);
    gl_FragColor = vec4(uLine, min(opacity, 0.87) * uOpacity);
  } else {
    float alpha = ink + uFill * (1.0 - ink);
    vec3 edgeInk = mix(uLine, uRim, edge * 0.43);
    vec3 combined = (base * uFill * (1.0 - ink) + edgeInk * ink) / max(alpha, 0.0001);
    gl_FragColor = vec4(combined, alpha * uOpacity);
  }
  #include <colorspace_fragment>
}
`;

function makeGridMaterial() {
  const material = new THREE.ShaderMaterial({
    name: 'twin-grid',
    vertexShader: GRID_VERT,
    fragmentShader: GRID_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    uniforms: {
      uFace: { value: new THREE.Color('#77797c') },
      uLine: { value: new THREE.Color('#b6b6b6') },
      uRim: { value: new THREE.Color('#d0d0d0') },
      uLamp: { value: new THREE.Vector3(-0.3, 0.5, 0.7).normalize() },
      uSpacing: { value: 0.006 },
      uLineWidth: { value: 1.08 },
      uFill: { value: 0.76 },
      uLighting: { value: 0.83 },
      uOpacity: { value: 1 },
      uGhost: { value: false },
    },
  });
  // 网格材质不参与内置光照，深度预渲染要单独给一份，否则默认配置下投影是空的
  material.userData.depth = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    side: THREE.DoubleSide,
  });
  return material;
}

/** 材质：默认网格，?solid=1 退回原来的纯色三件套 */
export function tuneMaterials(robot, { mode = 'grid' } = {}) {
  if (mode === 'solid') {
    const palette = makePalette();
    robot.traverse((o) => {
      if (!o.isMesh) return;
      const jaw = isJawLink(linkNameOf(o));
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const picked = mats.map((m) => {
        if (!m) return m;
        if (m.name === 'sts3215') return palette.servo;
        return jaw ? palette.jaw : palette.body;
      });
      o.material = Array.isArray(o.material) ? picked : picked[0];
      o.castShadow = true;
      o.receiveShadow = true;
    });
    robot.userData.twinMode = 'solid';
    return { mode: 'solid' };
  }

  const grid = makeGridMaterial();
  robot.traverse((o) => {
    if (!o.isMesh) return;
    o.material = grid;
    o.castShadow = true;
    o.receiveShadow = true;
    // ShaderMaterial 默认没有深度材质，投影会整个丢掉
    o.customDepthMaterial = grid.userData.depth;
  });
  robot.userData.twinMode = 'grid';
  robot.userData.gridMaterial = grid;
  return { mode: 'grid', material: grid };
}

/** 配色/几何参数落到网格材质上。colors 从 CSS 读，值形如 '#77797c' */
export function updateGridMaterial(robot, colors, cfg) {
  const m = robot?.userData?.gridMaterial;
  if (!m) return;
  const set = (name, hex) => {
    if (hex) m.uniforms[name].value.set(hex);
  };
  set('uFace', colors?.face);
  set('uLine', colors?.line);
  set('uRim', colors?.rim);
  if (!cfg) return;
  m.uniforms.uSpacing.value = cfg.spacing / 1000;
  m.uniforms.uLineWidth.value = cfg.lineWidth / 100;
  m.uniforms.uFill.value = cfg.fill / 100;
  m.uniforms.uGhost.value = cfg.fill <= 0;
  m.uniforms.uLighting.value = cfg.lighting / 100;
  const a = (cfg.lamp * Math.PI) / 180;
  const e = (54 * Math.PI) / 180;
  m.uniforms.uLamp.value
    .set(Math.cos(a) * Math.cos(e), Math.sin(a) * Math.cos(e), Math.sin(e))
    .normalize();
}

/** 把模型落到 y=0 平面上，让网格有意义 */
export function groundModel(robot) {
  robot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(robot);
  if (Number.isFinite(box.min.y)) {
    robot.position.y -= box.min.y;
    robot.updateMatrixWorld(true);
  }
}

/**
 * 自动取景。必须在网格真到位之后调（即 onReady 里），
 * 在 onComplete 里算会得到 (0,0,0)，相机定位全错。
 *
 * 机位用方位/俯仰两支角表示，和操作者面板上的两个滑块是同一套数：
 * 这样"现场觉得偏了"能直接调，不用改代码。zoom 是距离的倍数倒数。
 *
 * 距离不是用"包围球 / sin(fov/2)"估的 —— 那个式子假设物体是球，
 * 而这条臂是斜着伸出去的长条，估出来要么裁掉腕部、要么缩得太小。
 * 这里把包围盒的 8 个角点投到相机坐标系，逐个算"要把它们都装进来需要多远"，
 * 取最大值。横竖两个方向分别算，所以竖屏与横屏用的是同一套逻辑。
 *
 * grow 那 12% 是给**动作范围**留的边：包围盒只包住取景那一刻的姿态，
 * 而臂会挥手、伸臂、去夹方块 —— 那几下伸得比初始姿态远。
 */
export function frameCamera(
  robot,
  camera,
  { azimuth = 52, elevation = 15, zoom = 100, margin = 1.12, grow = 0.12 } = {},
) {
  robot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(robot);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  box.expandByScalar(Math.max(size.x, size.y, size.z) * grow);

  const az = THREE.MathUtils.degToRad(azimuth);
  const el = THREE.MathUtils.degToRad(elevation);
  const dir = new THREE.Vector3(
    Math.cos(az) * Math.cos(el),
    Math.sin(el),
    Math.sin(az) * Math.cos(el),
  ).normalize();

  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();

  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const tanV = Math.tan(vFov / 2);
  const tanH = tanV * Math.max(camera.aspect, 1e-3);

  // 角点 P：相机在 center + dir*dist 上，前向是 -dir。
  // 前向深度 z = dist - (P-center)·dir，横向 x / y 是 P-center 在 right / up 上的投影。
  // 要求 |x| <= z*tanH、|y| <= z*tanV，解出 dist 的下界。
  const corner = new THREE.Vector3();
  let need = 0;
  for (let i = 0; i < 8; i += 1) {
    corner.set(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z,
    );
    const v = corner.sub(center);
    const a = v.dot(dir);
    const x = Math.abs(v.dot(right));
    const y = Math.abs(v.dot(up));
    need = Math.max(need, a + x / tanH, a + y / tanV);
  }

  const dist = Math.max(need, 1e-3) * margin * (100 / Math.max(zoom, 1));

  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(dist / 500, 0.0005);
  camera.far = dist * 200;
  camera.updateProjectionMatrix();
  camera.lookAt(center);

  return { box, size, center, radius: Math.max(size.length() * 0.5, 1e-3), dist };
}
