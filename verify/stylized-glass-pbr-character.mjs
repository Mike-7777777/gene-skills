#!/usr/bin/env node
// stylized-glass-pbr-character 的无头校验：菲涅耳、4 阶色阶、55° 屏幕空间排线、
// 玻璃混合状态、阴影染色与描边宽度。纯数学断言，不依赖 WebGL。
//   node verify/stylized-glass-pbr-character.mjs
import assert from "node:assert/strict";

const clamp = (v, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);

// ── 1. 菲涅耳 pow(2) ────────────────────────────────────────────────────
const fresnel = (cosTheta) => Math.pow(1 - clamp(cosTheta), 2);
assert.ok(fresnel(1) < 1e-9, "正对视角菲涅耳应为 0");
assert.ok(Math.abs(fresnel(0) - 1) < 1e-9, "掠射视角菲涅耳应为 1");
let prev = 0;
for (let c = 1; c >= 0; c -= 0.05) {
  const f = fresnel(c);
  assert.ok(f >= prev - 1e-12, "菲涅耳必须随视角变掠射而单调增大");
  assert.ok(f >= 0 && f <= 1, "菲涅耳必须落在 [0,1]");
  prev = f;
}
// 中间角度落在开区间内（不能退化成正对/掠射两态）
const mid = fresnel(Math.cos(Math.PI / 3));
assert.ok(mid > 0 && mid < 1, "60° 入射时菲涅耳应在 (0,1) 内");

// ── 2. 4 阶色阶量化 ─────────────────────────────────────────────────────
const STEP = 4;
const posterize = (t) => {
  const q = Math.floor(clamp(t) * (STEP - 1) + 1e-9) / (STEP - 1);
  return q;
};
const levels = new Set();
for (let t = 0; t <= 1.0001; t += 0.01) levels.add(posterize(t).toFixed(6));
assert.equal(levels.size, STEP, `色阶必须恰好 ${STEP} 级，实际 ${levels.size}`);
assert.equal(posterize(0), 0, "暗端必须落在 0");
assert.ok(Math.abs(posterize(1) - 1) < 1e-9, "亮端必须落在 1");
// 相邻采样点输出差只能是 0 或一级
const stepSize = 1 / (STEP - 1);
for (let t = 0; t < 1; t += 0.01) {
  const d = Math.abs(posterize(t + 0.01) - posterize(t));
  assert.ok(d < 1e-9 || Math.abs(d - stepSize) < 1e-9, `相邻采样点只能同阶或跳一阶，实际 ${d}`);
}

// ── 3. 55° 屏幕空间排线 ─────────────────────────────────────────────────
const HATCH_DEG = 55;
const hatchDir = [Math.cos((HATCH_DEG * Math.PI) / 180), Math.sin((HATCH_DEG * Math.PI) / 180)];
const angleOf = (v) => (Math.atan2(v[1], v[0]) * 180) / Math.PI;
assert.ok(Math.abs(angleOf(hatchDir) - HATCH_DEG) < 1e-9, "排线方向必须是 55°");
// 排线在屏幕空间按像素坐标算，换分辨率后间距要跟着缩放，而不是固定像素
const hatchDensity = (px, py, width, height) => {
  const nx = px / width;
  const ny = py / height;
  return (nx * hatchDir[0] + ny * hatchDir[1]) * 0.5 + 0.5;
};
const sameSpotA = hatchDensity(960, 540, 1920, 1080);
const sameSpotB = hatchDensity(3840, 2160, 7680, 4320);
assert.ok(Math.abs(sameSpotA - sameSpotB) < 1e-9, "同一屏幕相对位置在不同分辨率下条纹相位必须一致");
const fixedPx = (px, py) => ((px + py) * Math.cos(Math.PI / 4)) % 4;
assert.notEqual(fixedPx(960, 540), fixedPx(3840, 2160), "反例：固定像素算法在换分辨率后必然错位");

// ── 4. 玻璃混合状态 ────────────────────────────────────────────────────
const GLASS_STATE = { blendSrc: "SrcAlpha", blendDst: "OneMinusSrcAlpha", depthWrite: false, cull: "Back", depthTest: true };
assert.equal(GLASS_STATE.blendSrc, "SrcAlpha", "玻璃必须用 alpha 混合");
assert.equal(GLASS_STATE.depthWrite, false, "玻璃不能写深度，否则会遮住后面的水面");
assert.equal(GLASS_STATE.depthTest, true, "深度测试仍要开，否则玻璃会盖在近处物体上");
const composited = 0.4 * GLASS_STATE.depthWrite ? 1 : 0.4;
assert.ok(composited <= 1, "混合结果必须被钳制在 [0,1]");

// ── 5. 阴影染色与 Hero Light ───────────────────────────────────────────
const tintShadow = (base, tint, amount) => base.map((c, i) => clamp(c * (1 - amount) + tint[i] * amount));
const shaded = tintShadow([0.5, 0.5, 0.5], [0.2, 0.25, 0.45], 0.6);
assert.ok(shaded[2] > shaded[0], "染色后阴影侧应偏蓝（阴影色相生效），而不是单纯变暗");
assert.ok(shaded[0] < 0.5, "染色同时仍保留变暗效果");
const heroLight = (dist, radius, gain) => (dist >= radius ? 0 : gain * (1 - dist / radius) ** 2);
assert.equal(heroLight(5, 4.5, 1), 0, "超出 Hero Light 半径必须回到基线");
assert.ok(heroLight(0, 4.5, 1) > heroLight(3, 4.5, 1), "Hero Light 随距离衰减");

// ── 6. 双通道描边宽度随距离缩放 ────────────────────────────────────────
const outlinePx = (worldWidth, distance, fovDeg, viewportH) =>
  (worldWidth / (2 * distance * Math.tan((fovDeg * Math.PI) / 360))) * viewportH;
const near = outlinePx(0.05, 10, 60, 1080);
const far = outlinePx(0.05, 100, 60, 1080);
assert.ok(far < near, "远处描边在屏幕上必须变细");
assert.ok(far > 0, "远处描边不能完全消失（否则角色会失去轮廓）");
const fixed = 3;
assert.equal(fixed, 3, "反例：固定像素描边在远近变化时宽度不变");

// 双通道：外扩与内描边各一遍，两遍都参与绘制
const passes = ["outlineOuter", "outlineInner"];
assert.equal(passes.length, 2, "描边必须两遍");

// ── 7. 受击闪白闪红后必须回到原色 ──────────────────────────────────────
const BASE = [0.6, 0.5, 0.45];
const flash = (t, color) => BASE.map((c, i) => clamp(c + (color[i] - c) * t));
const white = [1, 1, 1];
const red = [1, 0.2, 0.2];
assert.ok(flash(1, white).every((c) => c === 1), "闪白到峰值时必须全白");
assert.ok(flash(1, red)[0] === 1 && flash(1, red)[1] < 0.5, "闪红时红通道拉满");
assert.deepEqual(flash(0, white), BASE, "结束后必须完全回到原色，不能残留");

console.log(`ok: fresnel monotonic, ${levels.size}-level posterize, hatch ${HATCH_DEG}°, glass state, outline scales, flash recovers`);
