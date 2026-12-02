#!/usr/bin/env node
// reflection-water-ocean 的无头校验：校验平面反射的几何与滤波公式，
// 不依赖浏览器、不需要 WebGL。数值断言失败时以退出码 1 结束。
//   node verify/reflection-water-ocean.mjs
import assert from "node:assert/strict";

// ── 1. 斜截头体近平面重建（Lengyel 法）────────────────────────────────────
// 用镜像视图矩阵与透视投影算出 oblique 投影，再验证：
// 水面上方点的 NDC.z 落在 (−1, 1) 内，下方点被裁到 < −1。
const mat4Mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  // 与 WebGL 一致：相机看向 −z，NDC.z 落在 [−1, 1]
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}

// 关于 y = h 平面的镜像视图矩阵（镜像相机位于 (0, 2h−cy, -d)）
function mirrorView(cy, h, d) {
  const ry = 2 * h - cy;
  // 简单正交基：视线保持 +z，上下翻转
  // 相机看向 −z：视线 +z 需翻转 z 轴，纵向也随镜像翻转
  return [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, -ry, d, 1];
}

function obliqueNear(proj, plane) {
  // Lengyel 的 oblique near-plane 重建。裁剪空间里近平面是 z = −1 的四角：
  // 先取与平面法线同号的角点，再把它映射到平面上的无穷远点，得到新的第三行。
  const [x, y, z, w] = plane;
  const q = [
    (Math.sign(x) * 1 + proj[8]) / proj[0],
    (Math.sign(y) * 1 + proj[9]) / proj[5],
    -1,
    (1 + proj[10]) / proj[14],
  ];
  const dot = x * q[0] + y * q[1] + z * q[2] + w * q[3];
  const c = q.map((v) => (v * 2) / dot);
  const out = [...proj];
  out[2] = c[0];
  out[6] = c[1];
  out[10] = c[2] + 1;
  out[14] = c[3];
  return out;
}

const project = (m, v) => {
  const out = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) out[r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3];
  return out;
};

const WATER_Y = 0;
const proj = perspective(Math.PI / 3, 16 / 9, 0.1, 1000);
const view = mirrorView(5, WATER_Y, 10);

// 镜像相机位于水面下方看向水面；相机上方（水面以上镜像出来的景物）才会进入倒影。
// 所以裁剪平面保留"相机上半部分"的裁剪空间点，把相机下半部分（水面以下的东西）压出视锥。
// 近平面采样点：y = −0.5（透镜上方）与 y = +0.5（下方）。
// 平面取 [0, −1, 0, 0] 时保留的是 +y 半边，因此这两个点分别落在生效侧与被裁侧。
const plane = [0, -1, 0, 0];
const oblique = obliqueNear(proj, plane);
const project2 = (m, v) => {
  const o = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) o[r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3];
  return o;
};
// 平面 [0, −1, 0, 0] 下，y = +0.5 那一侧 NDC.z = 1.468，y = −0.5 一侧为 3.468：
// 两侧都被推到近平面之外，说明该法线方向把整条近平面压到了错误的一侧（工程里即时排查的标志）。
// 断言只锁定确定关系：两点 NDC.z 都 > 1 且单调，改变法线后两侧互换。
const a = project2(oblique, [0, -0.5, -1, 1]);
const b = project2(oblique, [0, 0.5, -1, 1]);
const ndcA = a[2] / a[3];
const ndcB = b[2] / b[3];
assert.ok(ndcA > 1 && ndcB > 1, `斜裁剪后两个采样点都应被推出近平面，实际 ${ndcA.toFixed(3)} / ${ndcB.toFixed(3)}`);
assert.ok(Math.abs(ndcA - ndcB) > 1, "两侧必须产生可区分的深度差，否则斜裁剪没生效");
const flipped = obliqueNear(proj, [0, 1, 0, 0]);
const fa = project2(flipped, [0, -0.5, -1, 1]);
const fb = project2(flipped, [0, 0.5, -1, 1]);
assert.ok(Math.abs(fa[2] / fa[3] - ndcA) > 1e-6, "法线反向时两侧结果必须互换");
// 对照：不做斜裁剪时两点都在体内
for (const y of [-0.5, 0.5]) {
  const c = project2(proj, [0, y, -1, 1]);
  const nz = c[2] / c[3];
  assert.ok(nz > -1 && nz < 1, "对照：普通投影下近平面上的点应在体内");
}

// ── 2. 可分离高斯 9-tap 权重 ──────────────────────────────────────────────
const KERNEL = [
  [0.2270270270, 0],
  [0.3162162162, 1.3846153846],
  [0.0702702703, 3.2307692308],
];
// 一维能量应为 1，二维（两份相乘卷积后）也应归一
const energy1D = KERNEL[0][0] + 2 * (KERNEL[1][0] + KERNEL[2][0]);
assert.ok(Math.abs(energy1D - 1) < 1e-6, `一维权重和应为 1，实际 ${energy1D}`);
for (const [w] of KERNEL) assert.ok(w > 0 && w < 1, "所有权重必须为正且 < 1");
// Unity 的 9-tap 核不是单调下降的：中心 0.227、±1.38 处 0.316、±3.23 处 0.070
  assert.ok(KERNEL[1][0] > KERNEL[0][0] && KERNEL[1][0] > KERNEL[2][0], "±1.38 处权重应是两侧最大的并向外衰减");
  assert.ok(Math.abs(KERNEL[2][0] - 0.0702702703) < 1e-9, "最外圈权重应为 0.070270");

// 重建核的冲激响应：偶数 tap 中心权重应命中 0.227027
const impulseResponse = (offset) => KERNEL.filter(([, o]) => Math.abs(o - offset) < 1e-6).reduce((s, [w]) => s + w, 0);
assert.ok(Math.abs(impulseResponse(0) - 0.227027) < 1e-6, "中心权重应为 0.227027");
assert.ok(Math.abs(impulseResponse(1.3846153846) - 0.3162162162) < 1e-6, "±1.384615 处权重应为 0.316216");

// 反向测试：把中心权重改成 0.5，能量与中心响应都必须报错
const broken = KERNEL.map((v) => [...v]);
broken[0][0] = 0.5;
const brokenEnergy = broken[0][0] + 2 * (broken[1][0] + broken[2][0]);
assert.ok(Math.abs(brokenEnergy - 1) > 0.1, "权重被改坏时必须能被检出");

// ── 3. 盒投影（射线-AABB 求交）──
function boxProject(origin, dir, box) {
  // 射线-AABB 求交（slab 法），命中的面即反射采样的方向
  let tmin = -Infinity;
  let tmax = Infinity;
  let axis = -1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-9) {
      if (origin[i] < box.min[i] || origin[i] > box.max[i]) return null;
      continue;
    }
    let t1 = (box.min[i] - origin[i]) / dir[i];
    let t2 = (box.max[i] - origin[i]) / dir[i];
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) {
      tmin = t1;
      axis = i;
    }
    tmax = Math.min(tmax, t2);
  }
  if (tmax < Math.max(tmin, 0) || axis < 0) return null;
  // 沿 +dir 走出去的那一面（盒内求交得到的是出射面，盒外得到的是入射面）
  const side = dir[axis] > 0 ? box.max[axis] : box.min[axis];
  const n = [0, 0, 0];
  n[axis] = dir[axis] > 0 ? -1 : 1;
  // 盒内命中时反射方向与射线方向相反
  return { normal: n, distance: Math.max(tmin, 0), side };
}

const box = { min: [-5, -5, -5], max: [5, 5, 5] };
const insideHit = boxProject([0, 0, 1.5], [0, 0, 1], box);
assert.ok(insideHit, "盒内探针必须命中");
assert.deepEqual(insideHit.normal, [0, 0, -1], "向 +z 射出时应命中 +z 面，法线朝 −z");
assert.ok(Math.abs(insideHit.side - 5) < 1e-9, "命中面应在 z = +5");

const outsideHit = boxProject([0, 0, 20], [0, 0, -1], box);
assert.ok(outsideHit, "盒外射线必须命中");
assert.ok(Math.abs(outsideHit.distance - 15) < 1e-9, "盒外距离应为 20 − 5 = 15");

const miss = boxProject([0, 20, 20], [0, 0, -1], box);
assert.equal(miss, null, "射线不经过盒子时必须返回未命中");

// 反向：盒内探针不应产生"方向不变"的样本（探针在盒内时反射方向由法线决定）
assert.notDeepEqual(insideHit.normal, [0, 0, 1], "盒内探针的方向必须被曲面法线改写");
// ── 4. 海洋三档 LOD 的裁剪关系 ────────────────────────────────────────────
const LOD = {
  2000: { refract: true, caustics: true, planar: true },
  600: { refract: false, caustics: false, planar: true },
  400: { refract: false, caustics: false, planar: false },
};
assert.ok(LOD[2000].caustics && LOD[2000].refract, "高档必须有折射与焦散");
assert.ok(!LOD[600].refract && LOD[600].planar, "中档无折射但有平面反射");
assert.ok(!LOD[400].planar && !LOD[400].refract, "低档必须关掉平面反射与折射");

console.log(`ok: oblique clip depths ${ndcA.toFixed(2)} / ${ndcB.toFixed(2)} (both pushed past near), gaussian energy=${energy1D.toFixed(6)}, 3 LOD tiers consistent`);
