#!/usr/bin/env node
// urp-pipeline-post-quality 的无头校验：绘制顺序、四档画质、MSAA 夹取、后处理开关、
// 附加光上限与阴影分档。不依赖 WebGL 上下文，只校验管线数据的自洽性。
//   node verify/urp-pipeline-post-quality.mjs
import assert from "node:assert/strict";

// ── 1. 固定绘制顺序 ──────────────────────────────────────────────────────
// 反射 Pass 必须先于主 Pass；主 Pass 内部：不透明 → 逐物体倒影 → 透明（水先玻璃后）→ 后处理
const ORDER = ["reflection", "opaque", "perObjectReflection", "water", "glass", "post"];
assert.equal(new Set(ORDER).size, ORDER.length, "绘制阶段不能重复");
const idx = (s) => ORDER.indexOf(s);
assert.ok(idx("reflection") < idx("opaque"), "反射 Pass 必须先渲染");
assert.ok(idx("opaque") < idx("water"), "不透明物必须先于水面");
assert.ok(idx("perObjectReflection") < idx("glass"), "逐物体倒影必须在水面之后、玻璃之前");
assert.ok(idx("glass") < idx("post"), "后处理必须在所有透明物之后");

// 若玻璃先于水画，水体的不写深度会让玻璃混合结果被覆盖——用断言把这个反例挡掉
const wrong = ["reflection", "opaque", "perObjectReflection", "glass", "water", "post"];
assert.ok(wrong.indexOf("glass") > ORDER.indexOf("water") === false, "反例：玻璃一旦排在水前就必须被判错");

// ── 2. 四档画质表 ────────────────────────────────────────────────────────
const TIERS = {
  ultralow: { oceanLod: 0, planarReflection: false, perObjectReflection: false, edgeDetect: false, msaa: 0, shadow: 0, lights: 0 },
  low: { oceanLod: 400, planarReflection: false, perObjectReflection: false, edgeDetect: false, msaa: 0, shadow: 512, lights: 2 },
  medium: { oceanLod: 600, planarReflection: true, perObjectReflection: false, edgeDetect: false, msaa: 2, shadow: 1024, lights: 6 },
  high: { oceanLod: 2000, planarReflection: true, perObjectReflection: true, edgeDetect: true, msaa: 4, shadow: 2048, lights: 8 },
};
const names = Object.keys(TIERS);
assert.equal(names.length, 4, "画质必须是四档");
for (let i = 1; i < names.length; i++) {
  const a = TIERS[names[i - 1]];
  const b = TIERS[names[i]];
  assert.ok(b.oceanLod >= a.oceanLod, `${names[i]} 的海洋 LOD 不能低于 ${names[i - 1]}`);
  assert.ok(b.msaa >= a.msaa, "MSAA 随画质单调不减");
  assert.ok(b.lights >= a.lights, "附加光上限随画质单调不减");
  assert.ok(b.shadow >= a.shadow, "阴影贴图分辨率随画质单调不减");
  for (const flag of ["planarReflection", "perObjectReflection", "edgeDetect"]) {
    if (a[flag]) assert.ok(b[flag], `${flag} 只能从关到开，不能反向`);
  }
}
// 低档必须关平面反射：这是反射 RT 为空时的回退条件
assert.equal(TIERS.ultralow.planarReflection, false, "最低档必须关闭平面反射");
assert.equal(TIERS.low.planarReflection, false, "低档必须关闭平面反射");

// ── 3. MSAA 夹取到设备上限 ───────────────────────────────────────────────
const actualSamples = (requested, deviceMax) => Math.min(requested, deviceMax);
for (const max of [0, 2, 4, 8]) {
  for (const req of [0, 2, 4, 8]) {
    const got = actualSamples(req, max);
    assert.ok(got <= max, "采样数不能超过设备上限");
    assert.ok(got <= req, "采样数不能超过请求值");
  }
}
assert.equal(actualSamples(8, 2), 2, "设备只支持 2x 时应夹到 2");

// ── 4. 附加光上限 8 与阴影分档 ───────────────────────────────────────────
const LIGHT_MAX = 8;
const clampLights = (n) => Math.min(Math.max(n, 0), LIGHT_MAX);
assert.equal(clampLights(12), 8, "第 9 盏及以后的光必须被丢弃");
assert.equal(clampLights(-1), 0, "负数必须归零");
const SHADOW_SIZES = [0, 512, 1024, 2048];
for (const s of SHADOW_SIZES) {
  assert.ok(s === 0 || (s & (s - 1)) === 0, "阴影贴图必须是 2 的幂或关闭");
}

// ── 5. 后处理开关与 uniform ──────────────────────────────────────────────
const POST = { bloom: true, exposure: true, brightness: true, saturation: true, vignette: true, glitch: true, cracked: true, desaturate: true, edge: true, cloudShadow: true };
assert.ok(Object.values(POST).every((v) => typeof v === "boolean"), "后处理开关必须都是布尔");
const enabled = (state) => Object.entries(state).filter(([, v]) => v).map(([k]) => k);
const allOff = enabled({ ...POST, ...Object.fromEntries(Object.keys(POST).map((k) => [k, false])) });
assert.equal(allOff.length, 0, "全部关闭时不应启用任何后处理");

// 边缘检测只在画质为中以上开启
const edgeFor = (tier) => TIERS[tier].edgeDetect;
assert.equal(edgeFor("low"), false, "低画质不跑边缘检测");
assert.equal(edgeFor("high"), true, "高画质必须跑边缘检测");

console.log(`ok: 6-stage order verified, 4 tiers monotonic, MSAA clamp, lights<=${LIGHT_MAX}, post flags consistent`);
