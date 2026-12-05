/**
 * 程序化 3D Buddy 视图模块 —— 原创机甲风格，非官方授权角色。
 *
 * 加载纪律：本模块只能被 pet.js 的 ensure3D() 动态 import；
 * 默认 2D 启动路径绝不触碰本模块或 three.module.js。
 * Three.js 通过 pet.html 的 import map + 主进程 /vendor 协议别名解析。
 *
 * 造型全部由 Three.js r160 内置几何体拼装（Box / Cylinder / Capsule / Sphere /
 * Torus + Group 关节枢轴），零新增资源文件。所有几何体与材质经 mesh() 注册，
 * dispose() 无需改动即可完整释放。
 */

/**
 * 原创机甲款式预设：配色 × 造型两级变体（与 main/constants.js 的 STYLE3D_IDS 镜像）。
 * 命名只用「先锋 / 突击 / 幻影 / 原型机」，不含任何第三方 IP 词。
 * @type {Readonly<Record<string, object>>}
 */
export const MECH_PRESETS = Object.freeze({
  'vanguard-blue': Object.freeze({
    id: 'vanguard-blue',
    label: '机甲蓝·先锋',
    bodyColor: 0x2f6fed,
    bellyColor: 0xe8f0ff,
    limbColor: 0x1f4fc0,
    coreColor: 0x6fe3ff,
    glowColor: 0x35c8ff,
    visorColor: 0x0d2b66,
    headStyle: 'antenna',
    shoulderStyle: 'plate',
    shape: 'mech'
  }),
  'strike-red': Object.freeze({
    id: 'strike-red',
    label: '烈焰红·突击',
    bodyColor: 0xe5484d,
    bellyColor: 0xffd98a,
    limbColor: 0x9e2733,
    coreColor: 0xffb23e,
    glowColor: 0xff7a1a,
    visorColor: 0x4a1016,
    headStyle: 'visor',
    shoulderStyle: 'blade',
    shape: 'mech'
  }),
  'phantom-black': Object.freeze({
    id: 'phantom-black',
    label: '潜行黑·幻影',
    bodyColor: 0x2b303b,
    bellyColor: 0x596477,
    limbColor: 0x171b23,
    coreColor: 0x68ff9b,
    glowColor: 0x28d97a,
    visorColor: 0x0a0d12,
    headStyle: 'visor',
    shoulderStyle: 'cloak',
    shape: 'mech'
  }),
  'classic-purple': Object.freeze({
    id: 'classic-purple',
    label: '经典·原型机',
    bodyColor: 0x7c8cff,
    bellyColor: 0xdfe6ff,
    limbColor: 0x6f66e8,
    coreColor: 0xc9b6ff,
    glowColor: 0x9a7cff,
    visorColor: 0x4b4a9c,
    headStyle: 'orb',
    shoulderStyle: 'none',
    shape: 'orb'
  })
});

/** 新默认款式：机甲蓝·先锋。 */
export const DEFAULT_STYLE3D = 'vanguard-blue';

/** 经典款兼容配色（旧紫色球造型的底色）。 */
const DEFAULT_OPTIONS = Object.freeze({
  bodyColor: 0x7c8cff,
  bellyColor: 0xdfe6ff,
  limbColor: 0x6f66e8,
  coreColor: 0xc9b6ff,
  glowColor: 0x9a7cff
});

/**
 * 按 opts.style3d 查款式；非法值回落默认款。
 * @param {object} [opts] 创建选项
 * @returns {object} MechPreset
 */
export function resolveMechPreset(opts) {
  const requested = opts && typeof opts.style3d === 'string' ? opts.style3d : DEFAULT_STYLE3D;
  return Object.prototype.hasOwnProperty.call(MECH_PRESETS, requested)
    ? MECH_PRESETS[requested]
    : MECH_PRESETS[DEFAULT_STYLE3D];
}

/**
 * 活跃 3D 实例的控制表（键为画布，dispose 时自动移除）。
 * 用模块级表 + attachRenderControl 挂载方法，保持 createBuddy3D 原有返回签名逐字不变。
 * @type {WeakMap<HTMLCanvasElement, object>}
 */
const RENDER_CONTROLS = new WeakMap();

/**
 * 给实例附加 pause/resume/setPaused 控制接口（仅同一画布的活跃实例有效）。
 * 幂等；桩实例或缺画布时静默返回原对象，便于旧调用方与测试零改动。
 * @param {object|null} instance createBuddy3D 返回的实例
 * @param {HTMLCanvasElement} canvas 创建实例时传入的画布
 * @returns {object|null} 原实例
 */
export function attachRenderControl(instance, canvas) {
  const control = canvas ? RENDER_CONTROLS.get(canvas) : null;
  if (instance && control) {
    instance.pause = control.pause;
    instance.resume = control.resume;
    instance.setPaused = control.setPaused;
  }
  return instance;
}

/**
 * 创建 3D Buddy。内部按需加载 Three.js 命名空间。
 * @param {HTMLCanvasElement} canvas 渲染画布
 * @param {object} [opts] {style3d} 款式；非法款式回落默认
 * @returns {Promise<object>} {rotateBy, playEmote, dispose, loadGLB, setSize}
 */
export async function createBuddy3D(canvas, opts = {}) {
  if (!canvas) throw new Error('缺少 3D 画布');
  const THREE = await import('three');
  const preset = resolveMechPreset(opts);
  const options = { ...DEFAULT_OPTIONS, ...opts, ...preset };

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0.2, preset.shape === 'mech' ? 5.9 : 5.4);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power'
  });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);

  // —— 灯光：环境光打底 + 主方向光塑形 + 款式色补光营造科技感 ——
  const ambient = new THREE.AmbientLight(0xffffff, 0.72);
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.92);
  keyLight.position.set(3, 4, 5);
  const rimLight = new THREE.PointLight(options.glowColor, 0.85, 20);
  rimLight.position.set(-3, -1, 3);
  scene.add(ambient, keyLight, rimLight);

  /** @type {THREE.Group} 整个 Buddy 的可旋转根节点 */
  const group = new THREE.Group();
  scene.add(group);

  /** @type {Array<THREE.BufferGeometry>} 需在 dispose 时释放的几何体 */
  const geometries = [];
  /** @type {Array<THREE.Material>} 需在 dispose 时释放的材质 */
  const materials = [];

  /**
   * 注册几何体与材质，便于统一释放。
   * @param {THREE.BufferGeometry} geometry 几何体
   * @param {THREE.Material} material 材质
   * @returns {THREE.Mesh} 网格
   */
  function mesh(geometry, material) {
    geometries.push(geometry);
    materials.push(material);
    return new THREE.Mesh(geometry, material);
  }

  /**
   * 标准装甲材质。
   * @param {number} color 颜色
   * @param {number} [roughness] 粗糙度
   * @param {number} [metalness] 金属度
   * @returns {THREE.MeshStandardMaterial} 材质
   */
  function armor(color, roughness = 0.4, metalness = 0.4) {
    return new THREE.MeshStandardMaterial({ color, roughness, metalness });
  }

  /**
   * 自发光材质（能量核心 / 光学眼）。
   * @param {number} color 颜色
   * @param {number} [intensity] 发光强度
   * @returns {THREE.MeshStandardMaterial} 材质
   */
  function glow(color, intensity = 1) {
    return new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: intensity,
      roughness: 0.2,
      metalness: 0.35
    });
  }

  /**
   * 动画所需的可选部件引用；orb 分支只填 core / antennaTips。
   * @returns {object} rig
   */
  function createRig() {
    return {
      headPivot: group,
      core: null,
      belt: null,
      eyes: [],
      antennaTips: [],
      shoulderPivotL: null,
      shoulderPivotR: null,
      baseShoulderZ: 0.12
    };
  }

  /**
   * 经典·原型机：完整保留升级前的紫色球 + 天线 + 能量环造型，老用户零感知。
   * @param {object} p 款式配色
   * @returns {object} rig
   */
  function buildOrb(p) {
    const rig = createRig();
    const body = mesh(new THREE.SphereGeometry(1.22, 40, 28), armor(p.bodyColor, 0.34, 0.16));
    group.add(body);

    const belly = mesh(new THREE.SphereGeometry(0.82, 32, 24), armor(p.bellyColor, 0.55, 0.05));
    belly.scale.set(1, 0.82, 0.42);
    belly.position.set(0, -0.22, 1.02);
    group.add(belly);

    // 胸口环形能量核心
    const core = mesh(new THREE.TorusGeometry(0.34, 0.1, 16, 48), glow(p.coreColor, 0.85));
    core.position.set(0, -0.5, 1.28);
    group.add(core);
    rig.core = core;

    // 环绕身体的能量带
    const belt = mesh(new THREE.TorusGeometry(1.12, 0.045, 12, 64), glow(p.coreColor, 0.45));
    belt.rotation.x = Math.PI / 2.35;
    belt.position.y = -0.12;
    group.add(belt);
    rig.belt = belt;

    // 天线：圆柱 + 发光球
    const antenna = mesh(
      new THREE.CylinderGeometry(0.045, 0.06, 0.72, 12),
      armor(p.limbColor, 0.4, 0.3)
    );
    antenna.position.set(0, 1.52, 0);
    group.add(antenna);

    const antennaTip = mesh(new THREE.SphereGeometry(0.14, 20, 16), glow(p.coreColor, 1.2));
    antennaTip.position.set(0, 1.94, 0);
    group.add(antennaTip);
    rig.antennaTips.push(antennaTip);

    // 手臂：CapsuleGeometry 是 Three.js r160 内置基础几何体
    for (const side of [-1, 1]) {
      const arm = mesh(new THREE.CapsuleGeometry(0.13, 0.46, 6, 14), armor(p.limbColor, 0.42, 0.18));
      arm.position.set(side * 1.26, -0.12, 0.18);
      arm.rotation.z = side * 0.82;
      group.add(arm);

      const eye = mesh(new THREE.SphereGeometry(0.2, 22, 18), armor(0xffffff, 0.25));
      eye.scale.set(0.82, 1, 0.55);
      eye.position.set(side * 0.39, 0.27, 1.08);
      group.add(eye);

      const pupil = mesh(new THREE.SphereGeometry(0.09, 18, 14), armor(p.visorColor, 0.3));
      pupil.scale.set(0.9, 1, 0.5);
      pupil.position.set(side * 0.4, 0.26, 1.2);
      group.add(pupil);
    }

    const mouth = mesh(
      new THREE.TorusGeometry(0.12, 0.028, 10, 24, Math.PI),
      armor(p.visorColor, 0.5)
    );
    mouth.rotation.z = Math.PI;
    mouth.position.set(0, -0.12, 1.26);
    group.add(mouth);
    return rig;
  }

  /**
   * 原创机甲：棱角装甲躯干 + 肩甲枢轴 + 头部面罩 + 光学眼 + 关节腿 + 能量核心。
   * 造型变体：antenna（双天线）/ visor（头冠）；plate / blade / cloak 肩甲。
   * @param {object} p 款式
   * @returns {object} rig
   */
  function buildMech(p) {
    const rig = createRig();

    // 躯干与髋部
    const torso = mesh(new THREE.BoxGeometry(1.3, 1.25, 0.85), armor(p.bodyColor, 0.38, 0.45));
    torso.position.y = -0.05;
    group.add(torso);
    const pelvis = mesh(new THREE.BoxGeometry(0.95, 0.42, 0.7), armor(p.limbColor, 0.4, 0.5));
    pelvis.position.y = -0.82;
    group.add(pelvis);

    // 胸甲（薄片前置）+ 能量核心
    const chest = mesh(new THREE.BoxGeometry(1.02, 0.68, 0.14), armor(p.bellyColor, 0.3, 0.45));
    chest.position.set(0, 0.12, 0.49);
    group.add(chest);
    const core = mesh(new THREE.TorusGeometry(0.26, 0.075, 14, 40), glow(p.coreColor, 1.1));
    core.position.set(0, -0.12, 0.58);
    group.add(core);
    rig.core = core;
    const coreCenter = mesh(new THREE.SphereGeometry(0.13, 18, 14), glow(p.glowColor, 1.4));
    coreCenter.position.set(0, -0.12, 0.6);
    group.add(coreCenter);

    // 头部枢轴：面罩 + 光学眼 + 造型变体
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.95, 0);
    group.add(headPivot);
    rig.headPivot = headPivot;
    const head = mesh(new THREE.BoxGeometry(0.86, 0.66, 0.72), armor(p.bodyColor, 0.32, 0.5));
    headPivot.add(head);
    const visor = mesh(new THREE.BoxGeometry(0.72, 0.24, 0.09), armor(p.visorColor, 0.18, 0.6));
    visor.position.set(0, 0.06, 0.39);
    headPivot.add(visor);
    for (const side of [-1, 1]) {
      const eye = mesh(new THREE.BoxGeometry(0.2, 0.075, 0.05), glow(p.glowColor, 1.2));
      eye.position.set(side * 0.19, 0.06, 0.46);
      headPivot.add(eye);
      rig.eyes.push(eye);
    }
    if (p.headStyle === 'antenna') {
      for (const side of [-1, 1]) {
        const rod = mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.6, 10), armor(p.limbColor, 0.4, 0.5));
        rod.position.set(side * 0.3, 0.62, 0);
        rod.rotation.z = -side * 0.18;
        headPivot.add(rod);
        const tip = mesh(new THREE.SphereGeometry(0.1, 16, 12), glow(p.coreColor, 1.3));
        tip.position.set(side * 0.36, 0.92, 0);
        headPivot.add(tip);
        rig.antennaTips.push(tip);
      }
    } else if (p.headStyle === 'visor') {
      const crest = mesh(new THREE.BoxGeometry(0.1, 0.38, 0.62), armor(p.limbColor, 0.3, 0.6));
      crest.position.set(0, 0.5, 0);
      headPivot.add(crest);
    }

    // 肩甲 / 手臂（可摆动枢轴）+ 腿（髋关节枢轴）
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.85, 0.38, 0);
      group.add(shoulder);
      if (side < 0) rig.shoulderPivotL = shoulder;
      else rig.shoulderPivotR = shoulder;

      const pad = mesh(new THREE.BoxGeometry(0.52, 0.42, 0.64), armor(p.limbColor, 0.32, 0.55));
      pad.position.set(side * 0.02, 0.08, 0);
      shoulder.add(pad);

      if (p.shoulderStyle === 'plate') {
        const plate = mesh(new THREE.BoxGeometry(0.6, 0.12, 0.7), armor(p.bellyColor, 0.3, 0.5));
        plate.position.set(side * 0.06, 0.3, 0);
        shoulder.add(plate);
      } else if (p.shoulderStyle === 'blade') {
        const blade = mesh(new THREE.CylinderGeometry(0.02, 0.16, 0.72, 8), armor(p.coreColor, 0.2, 0.7));
        blade.position.set(side * 0.14, 0.42, -0.05);
        blade.rotation.z = side * 0.5;
        shoulder.add(blade);
      } else if (p.shoulderStyle === 'cloak') {
        const cloak = mesh(new THREE.BoxGeometry(0.6, 0.7, 0.08), armor(p.visorColor, 0.65, 0.15));
        cloak.position.set(side * 0.28, -0.12, -0.34);
        cloak.rotation.z = side * 0.18;
        shoulder.add(cloak);
      }

      const arm = mesh(new THREE.CapsuleGeometry(0.14, 0.5, 6, 14), armor(p.bodyColor, 0.42, 0.35));
      arm.position.set(0, -0.48, 0);
      shoulder.add(arm);
      const forearm = mesh(new THREE.BoxGeometry(0.26, 0.36, 0.3), armor(p.limbColor, 0.38, 0.45));
      forearm.position.set(0, -0.92, 0.04);
      shoulder.add(forearm);

      const hip = new THREE.Group();
      hip.position.set(side * 0.32, -0.98, 0);
      group.add(hip);
      const thigh = mesh(new THREE.BoxGeometry(0.34, 0.6, 0.42), armor(p.bodyColor, 0.42, 0.4));
      thigh.position.y = -0.32;
      hip.add(thigh);
      const knee = mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.16, 12), armor(p.limbColor, 0.35, 0.6));
      knee.rotation.z = Math.PI / 2;
      knee.position.y = -0.64;
      hip.add(knee);
      const shin = mesh(new THREE.BoxGeometry(0.3, 0.5, 0.38), armor(p.limbColor, 0.42, 0.4));
      shin.position.y = -0.92;
      hip.add(shin);
    }
    return rig;
  }

  // 经典款走 orb 分支，其余三款走原创机甲分支。
  const rig = preset.shape === 'orb' ? buildOrb(options) : buildMech(options);

  /** 当前表情及其到期时间（Unix ms） */
  let emote = 'idle';
  let emoteUntil = 0;
  /**
   * 帧节拍（v3.6.1 性能增量）：
   *  - ACTIVE：30fps，表情播放 / 拖拽旋转 / 刚加载时使用，保证反馈跟手；
   *  - IDLE  ：20fps，纯待机时使用，GPU 占用再降约 1/3。
   * 呼吸（sin(clock/620)）、肩甲摆动（sin(clock/780)）本身就是时间驱动，
   * 降帧只降低采样率，不改变节奏与幅度；核心/能量带自转改为按 dt 归一化，
   * 因此角速度与旧实现（30fps × 0.008 rad/帧 = 0.24 rad/s）完全一致。
   */
  const ACTIVE_FRAME_INTERVAL_MS = 1000 / 30;
  const IDLE_FRAME_INTERVAL_MS = 1000 / 20;
  /** 核心 / 能量带的角速度（rad/s），与旧版 30fps × 0.008 逐帧累加等价。 */
  const CORE_SPIN_RAD_PER_SEC = 0.24;
  const BELT_SPIN_RAD_PER_SEC = 0.09;
  /** 表情或旋转交互结束后仍保持高帧率的余量（毫秒）。 */
  const ACTIVE_HOLD_MS = 400;
  /** @type {number} 当前排队的 rAF 句柄，0 表示没有排队 */
  let frame = 0;
  /** @type {number} 上次实际渲染的时间戳（与 rAF 时间戳同源） */
  let lastFrameAt = 0;
  /** @type {number} 最近一次「需要高帧率」的时刻（Unix ms） */
  let lastActiveAt = 0;
  /** @type {boolean} 页面不可见 / 贴边半隐藏时为 true，停止渲染循环 */
  let paused = false;
  let disposed = false;
  let loadedExternal = null;

  /**
   * 读取与 rAF 时间戳同源的当前时间，保证首次手动调用与后续回调可比较。
   * @param {number} [timestamp] rAF 回调时间戳
   * @returns {number} 毫秒时间戳
   */
  function frameTime(timestamp) {
    if (Number.isFinite(timestamp)) return timestamp;
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }

  /** 每帧：待机呼吸 + 肩甲摆动 + 核心自转 + 光学眼脉冲 + 表情映射。 */
  function renderFrame(timestamp) {
    // 回调一进来就清空句柄：任何时刻最多只有一个 rAF 在排队。
    frame = 0;
    if (disposed || paused) return;
    const now = frameTime(timestamp);
    const clock = Date.now();
    const emoteActive = clock < emoteUntil;
    // 表情播放中 / 刚旋转过 → 高帧率；纯待机 → 降帧。
    const wantsHighRate = emoteActive || clock - lastActiveAt < ACTIVE_HOLD_MS;
    const targetInterval = wantsHighRate ? ACTIVE_FRAME_INTERVAL_MS : IDLE_FRAME_INTERVAL_MS;
    if (now - lastFrameAt < targetInterval) {
      // 未到节拍：只重新排队，跳过昂贵的 WebGL 渲染。
      frame = requestAnimationFrame(renderFrame);
      return;
    }
    // dt 用 rAF 时间戳计算（与 lastFrameAt 同源），首帧按一个高帧率间隔兜底。
    const elapsedMs = lastFrameAt > 0 ? Math.min(250, Math.max(0, now - lastFrameAt)) : ACTIVE_FRAME_INTERVAL_MS;
    const dtSeconds = elapsedMs / 1000;
    lastFrameAt = now;
    frame = requestAnimationFrame(renderFrame);
    // 动画相位仍用 Unix ms（与 emoteUntil 同源），帧节流才用 rAF 时间戳。
    const idle = Math.sin(clock / 620) * 0.02;
    const active = emoteActive;

    // 躯干呼吸；happy / surprised 沿用原有缩放语义。
    if (active && emote === 'happy') {
      group.scale.setScalar(1 + Math.abs(Math.sin(clock / 120)) * 0.09);
    } else if (active && emote === 'surprised') {
      group.scale.setScalar(1.11);
    } else {
      group.scale.setScalar(1 + idle);
    }

    // 表情映射：thinking 头部俯仰 + 整体轻摆；idle 归零。
    if (rig.headPivot) {
      rig.headPivot.rotation.x = active && emote === 'thinking'
        ? -0.16 + Math.sin(clock / 220) * 0.03
        : 0;
    }
    group.rotation.z = active && emote === 'thinking' ? Math.sin(clock / 180) * 0.06 : 0;
    if (!active && emote !== 'idle') emote = 'idle';

    // 肩甲待机微摆；surprised 时抖动更明显。
    const sway = Math.sin(clock / 780) * (active && emote === 'surprised' ? 0.16 : 0.05);
    if (rig.shoulderPivotL) rig.shoulderPivotL.rotation.z = rig.baseShoulderZ + sway;
    if (rig.shoulderPivotR) rig.shoulderPivotR.rotation.z = -rig.baseShoulderZ - sway;

    // 自转改为按 dt 归一化：降帧时角速度不变（旧实现 30fps × 0.008 rad/帧）。
    if (rig.core) rig.core.rotation.z += CORE_SPIN_RAD_PER_SEC * dtSeconds;
    if (rig.belt) rig.belt.rotation.z -= BELT_SPIN_RAD_PER_SEC * dtSeconds;

    // 光学眼 / 天线端点脉冲。
    const pulse = active ? 2 : 1.1 + Math.sin(clock / 420) * 0.25;
    for (const eye of rig.eyes) eye.material.emissiveIntensity = pulse;
    for (const tip of rig.antennaTips) tip.material.emissiveIntensity = active ? 1.8 : 1.1;
    renderer.render(scene, camera);
  }

  /**
   * 调整画布尺寸。
   * @param {number} width 宽
   * @param {number} height 高
   */
  function setSize(width, height) {
    if (disposed) return;
    const w = Number(width) > 0 ? Number(width) : 172;
    const h = Number(height) > 0 ? Number(height) : 152;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /**
   * 暂停渲染循环：取消排队的 rAF，暂停期间不占用 GPU。幂等。
   */
  function pause() {
    if (disposed || paused) return;
    paused = true;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  /**
   * 恢复渲染循环：仅在未暂停 / 未释放且无在途 rAF 时重新驱动，杜绝叠加循环。幂等。
   */
  function resume() {
    if (disposed || !paused) return;
    paused = false;
    lastFrameAt = 0;
    if (!frame) frame = requestAnimationFrame(renderFrame);
  }

  /**
   * 设置暂停状态。
   * @param {boolean} next true 暂停，false 恢复
   */
  function setPaused(next) {
    if (next) pause();
    else resume();
  }

  RENDER_CONTROLS.set(canvas, Object.freeze({ pause, resume, setPaused }));
  setSize(canvas.clientWidth, canvas.clientHeight);
  renderFrame();

  /**
   * 按鼠标位移旋转模型（平滑累加，松手后保持角度）。
   * @param {number} dx 水平位移像素
   * @param {number} dy 垂直位移像素
   */
  function rotateBy(dx, dy) {
    if (disposed) return;
    // 旋转是用户直接操纵：立刻切回高帧率，保证跟手。
    lastActiveAt = Date.now();
    group.rotation.y += (Number(dx) || 0) * 0.009;
    const nextX = group.rotation.x + (Number(dy) || 0) * 0.006;
    group.rotation.x = Math.max(-0.7, Math.min(0.7, nextX));
  }

  /**
   * 表情动画（签名不变，pet.js 调用零改动）。
   * @param {'thinking'|'happy'|'surprised'|'idle'} next 表情
   * @param {number} [duration] 持续时间毫秒
   */
  function playEmote(next, duration = 950) {
    if (disposed) return;
    emote = ['thinking', 'happy', 'surprised'].includes(next) ? next : 'idle';
    emoteUntil = emote === 'idle' ? 0 : Date.now() + (Number(duration) > 0 ? Number(duration) : 950);
    // 表情播放期间需要高帧率：刷新活跃时刻（idle 表情本身无动画，不必刷新）。
    if (emote !== 'idle') lastActiveAt = Date.now();
  }

  /**
   * P1 扩展位：从约定目录 userData/models/buddy.glb 加载用户模型。
   * 加载失败一律回退到已构建的程序化形象，不替换任何默认资源。
   * @param {string} url GLB 地址（由调用方解析约定目录）
   * @returns {Promise<boolean>} 成功替换返回 true，失败返回 false
   */
  async function loadGLB(url) {
    if (disposed || typeof url !== 'string' || !url.trim()) return false;
    try {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gltf = await new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
      });
      if (!gltf || !gltf.scene || disposed) return false;
      if (loadedExternal) group.remove(loadedExternal);
      loadedExternal = gltf.scene;
      group.add(loadedExternal);
      // 用户模型出现后隐藏程序化部件，失败回退时仍保持可用。
      for (const child of [...group.children]) {
        if (child !== loadedExternal) child.visible = false;
      }
      return true;
    } catch {
      // 失败回退：移除外部模型并恢复程序化部件可见性。
      if (loadedExternal) {
        group.remove(loadedExternal);
        loadedExternal = null;
      }
      for (const child of group.children) child.visible = true;
      return false;
    }
  }

  /** 释放 GPU 资源与动画帧，切回 2D / 换款式时必须调用。 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    paused = true;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    RENDER_CONTROLS.delete(canvas);
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    renderer.dispose();
    scene.clear();
  }

  return { rotateBy, playEmote, dispose, loadGLB, setSize };
}

export default createBuddy3D;
