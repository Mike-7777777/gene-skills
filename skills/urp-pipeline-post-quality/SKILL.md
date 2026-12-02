---
name: urp-pipeline-post-quality
description: "URP 管线定制（invertCulling/reflectionPass 标志）、双 Renderer 排期、后处理栈（Sobel 边缘检测、云影、Glitch、碎屏、Bloom、亮度）、四档画质 LOD 体系与全局 Shader 参数，含 Unity URP → 单文件 WebGL2 的完整移植映射、固定绘制顺序、HDR/MSAA/阴影/附加光配置、踩坑记录与校验步骤。Use when setting up a render pipeline, render pass order, post-processing, quality tiers, MSAA/HDR/shadows/additional lights, or porting URP RendererFeatures to plain WebGL2 — even if the user only says 画质、后处理、渲染顺序、管线."
---

# URP 管线定制、RendererFeature 排期、后处理与画质体系

单文件 WebGL2 游戏中实现本组渲染特性的完整方法：Unity URP 参考原文 + WebGL2 移植注 + 映射表 + 已验证代码 + 踩坑记录 + 校验步骤 + 完全度表。三份 skill 配合使用：`reflection-water-ocean`（反射/水）、`urp-pipeline-post-quality`（管线骨架）、`stylized-glass-pbr-character`（着色器）。

## 何时用
- 要在 Unity URP 或单文件 WebGL2 里实现/调试本组特性，或把它们从一个平台移植到另一个平台。
- 要校验"文档里的方法是否真的用上了、用到什么程度"——「校验步骤」给出可执行的校验步骤，「完全度对照表」给出对照表。

## 何时不用
- 纯 gameplay / 关卡 / 任务逻辑；这些不在本 skill 范围。

## 工作流
1. **先读原文与移植注**（下面「原文与移植注」）：逐条确认目标是 Unity URP 还是 WebGL2，决定照搬还是走"设计改动"。改动都有理由，不要为了"和文档一致"改回去。
2. **查映射表翻译概念**（「移植映射」）：表里没有的，先在踩坑记录里搜关键词，再自己推导。
3. **写代码优先抄"已验证的关键代码"**（「已验证的关键代码」）。斜截面体裁剪、镜像矩阵、Cubemap 六面矩阵这三处都凭记忆写错过一次，每次都花了几小时排查；抄比想快。
4. **实现的同时写自检项**（「校验步骤」）：用像素读回、GL 状态捕获、uniform 查询做功能级验证。只看代码"写了没有"不算校验——本项目有一半的 bug 代码都在，只是没生效。
5. **跑反向测试**：故意破坏一处，确认对应项会失败。不会失败的自检没有价值。
6. **交付**：跑人工步骤；在本部分的完全度表里记录 ✅/◐/✗/—，把未实现项写进交付说明，不要只报通过项。

本 skill 聚焦：管线结构 / 固定绘制顺序 / 双 Renderer / 后处理栈 / 四档画质 / 全局参数。本 skill 是另外两个 skill 的"骨架"：它们引用的通道顺序、画质档位、全局纹理单元都在这里定义。


---

## 原文与移植注

### 1. 本地定制 URP 12.1.11 改动点

项目将 `com.unity.render-pipelines.universal@12.1.11` 与 `com.unity.render-pipelines.core@12.1.11` 内置在 `Client/Packages/` 目录下，关键定制包括：
- `Runtime/UniversalRenderPipeline.cs`（L155-156, L1024-1025）与 `Runtime/UniversalRenderPipelineCore.cs`（L63-64）：
  - 新增静态与 `RenderingData` 字段 `invertCulling` 和 `reflectionPass`。
  - 供 `PlanarReflection.cs` 在渲染平面反射相机期间切换背面剔除状态，并防止 `BeginCameraRendering` 回调递归触发自身。

【移植注】对应 `gl.frontFace(CW/CCW)` 与 `REFL_PASS` 程序变体。

---

### 2. URP 资产与双 Renderer 配置

`Client/ProjectSettings/QualitySettings.asset` 默认绑定 `UniversalRP-CustomVeryHigh.asset`（`Client/Assets/Game/AssetSource/ArtRaw/RenderPipelineAssets/UniversalRP-CustomVeryHigh.asset`）：

| 参数 | `UniversalRP-CustomVeryHigh`（运行时主资产） | 备注 |
| :--- | :--- | :--- |
| Rendering Path | Forward (`m_RenderingMode: 0`) | 启用 SRP Batcher (`1`)，禁用 Dynamic Batching |
| HDR / Color Grading | HDR (`1`), HDR LUT 32 | 可由 `QualitySettingManager.SetPostProcess` 切 LDR/HDR |
| MSAA | 8x (`m_MSAA: 8`) | 可由 `SetAntiAliasing` 切 1/2/4/8x（PS5 按分辨率自适应） |
| Depth / Opaque Texture | Depth=`1`, Opaque=`1`, Downsampling=`None (0)` | 供水面深度、焦散、玻璃全分辨率折射、HBAO、EdgeDetection 使用 |
| Main Light Shadows | 2048×2048, Soft Shadows=`1`, 1 Cascade, Distance=`36m` | DepthBias=`3.13`, NormalBias=`0`；Shader 34~36m 处阴影淡出与之对齐 |
| Additional Lights | Per-Pixel, Max `8` per object, No Shadows | 可由 `SetLightQuality` 切 0 / 2 / 6 / 8 |
| Renderer 0 | `CustomForwardRendererData.asset` | 主相机默认 Renderer |
| Renderer 1 | `CustomForwardRendererData_reflection.asset` | `PlanarReflection` 专用精简 Renderer（`SetRenderer(1)`） |

*(注：`Client/Assets/Game/AssetSource/GameResources/Settings/` 下存有 `UniversalRP-High/Medium/LowQuality.asset` 历史/预设档位，当前实际画质切换以 `QualitySettingManager` 动态修改运行时管线参数和 `Shader.globalMaximumLOD` 为主。)*

【移植注】WebGL2 版：HDR = `RGBA16F`（无 `EXT_color_buffer_float` 时回退 `RGBA8`）；MSAA 用 `renderbufferStorageMultisample` + `blitFramebuffer` 解析；深度/不透明纹理 = 解析后的颜色/深度纹理，绑定固定单元 3/4。阴影覆盖半径按飞行尺度放大到 170 m（见 D6）。

---

### 3. Layer 分配与 Stencil 约定

#### 3.1 关键 Unity Layer（`ProjectSettings/TagManager.asset`）
- `4`: `Water`（平面反射强制排除，防止自反射）
- `5`: `UI`
- `8`: `Scene` / `10`: `Terrain`
- `11`: `Player` / `12`: `Enemy` / `21`: `Interactable`
- `15`: `Decal` / `16`: `FX` / `17`: `BehitFX`
- `19`: `RealtimeShadow`
- `20`: `ReflectionOnly`（反射专用物体层）
- `23`: `AfterPostProcess`
- `25`: `volumetricFog`

#### 3.2 Stencil 参考值约定
- `Ref 80`：角色主体与角色描边（`characterStylized.shader`）
- `Ref 85`：水体剔除遮罩（`waterMask.shader` 写入，`oceanPC.shader` 以 `Comp NotEqual` 跳过）

【移植注】WebGL2 版：Water 层排除 = 反射通道不画水面；`Ref 80` 未用；`Ref 85` 改作"水面遮罩"——海洋写入 85，逐物体倒影 pass 以 `stencilFunc(EQUAL, 85)` 只在水面像素绘制（D2）。

---

### 4. 双 Renderer 的 Pass / RendererFeature 排期

#### 4.1 主相机渲染器：`CustomForwardRendererData.asset`（Renderer 0）
按 `RenderPassEvent` 梳理当前 **已激活（`m_Active: 1`）** 的 RendererFeature：

| Event 阶段 | Feature 名称 | 类型 / 作用 | 过滤 Layer / 说明 |
| :--- | :--- | :--- | :--- |
| Opaque / DBuffer | `DecalRendererFeature` | URP 官方贴花 | ScreenSpace + GBuffer NormalBlend，最大距离 1000m |
| `300` (`AfterRenderingOpaques`) | `FX Opaque` | RenderObjects | Layer 16 (`FX`), Opaque 队列 |
| `450` (`BeforeRenderingTransparents`) | `CharacterOutline` | RenderObjects | Layer `Player \| Enemy \| Interactable`，仅绘制 `LightMode="Outline"` |
| `500` (`AfterRenderingTransparents`) | `Decals` | RenderObjects | Layer 15 (`Decal`), Transparent，`ZTest Always, ZWrite Off` |
| `500` (`AfterRenderingTransparents`) | `FX` | RenderObjects | Layer 16 (`FX`), Transparent |
| `500` (`AfterRenderingTransparents`) | `BehitFX` | RenderObjects | Layer 17 (`BehitFX`), Transparent（受击特效在普通 FX 之后绘制） |
| `550` (`BeforeRenderingPostProcessing`) | `AfterPostProcess` | RenderObjects | Layer 23 (`AfterPostProcess`), Transparent |
| `550` (`BeforeRenderingPostProcessing`) | `UI Render` | RenderObjects | Layer 5 (`UI`), Transparent |
| Before/After Transparent | `HBAO` | Horizon Based Ambient Occlusion | 屏幕空间环境光遮蔽插件（注意资产中配置了 HBAO Feature） |
| PostProcessing (Order 0) | `SCPE EdgeDetectionRenderer` | SC Post Effects | 重建 DepthNormals 做全屏风格化勾边（Sobel 细线，15~48m 淡出） |
| PostProcessing (Order 0) | `SCPE CloudShadowsRenderer` | SC Post Effects | 屏幕空间世界投影云影 |
| PostProcessing (Order 0) | `[SCPE] ScanlinesRenderer` | SC Post Effects | 全屏扫描线（风格化赛博/漫画质感） |
| PostProcessing (Order 1) | `SCPE OverlayRenderer` | SC Post Effects | 全屏纹理叠加 |
| PostProcessing (Order 1) | `DistanceLightMaskRenderer` | 自定义 SCPE | 距离光照遮罩 |
| PostProcessing (Order 1) | `GlitchRenderer` | 自定义 SCPE | 故障转场/受击故障效果 |
| PostProcessing (Order 1) | `BrightnessRenderer` | 自定义 SCPE | 全局亮度调节（由 `QualitySettingManager.SetBrightness` 控制） |
| PostProcessing (Order 1) | `ScreenBreakRenderer` | 自定义 SCPE | 子弹时间/碎屏特效 |

*(资产中预留但默认关闭 `m_Active: 0` 的 Feature 包括：`Player Blocked` / `EnemyBlocked` 遮挡透视轮廓、`CyberOverlayPass` 赛博覆盖、`PerObjReflectionPass`、`Env Transparent`、`Mover In Front` 等，部分按需在过场或特殊玩法切换。)*

【移植注】WebGL2 版的固定绘制顺序：阴影 → 平面反射 → 不透明（天空/地面/建筑/战机/描边）→ 透明（海洋 → 逐物体倒影 → 玻璃 → 火焰 → 粒子）→ 后处理（边缘/云影/Glitch/碎屏 → Bloom → 合成 → FXAA）。已实现：CharacterOutline、EdgeDetection、CloudShadows、Overlay（仅暗角）、Glitch、Brightness（无 UI 开关）、ScreenBreak、UI（2D Canvas）。未实现：Decal、HBAO、Scanlines、DistanceLightMask、AfterPostProcess。

#### 4.2 反射相机渲染器：`CustomForwardRendererData_reflection.asset`（Renderer 1）
专门为 `PlanarReflection` 精简：**完全移除 HBAO、Decal、CharacterOutline 及全部 SCPE 后处理**，并调整了绘制顺序：
1. 基础 Opaque/Transparent 排除了 `Player`、`Enemy`，避免与后续控制 Pass 冲突。
2. `BeforeRenderingTransparents - 2`：`PerObjReflectionPass`（RenderingLayer 8 的逐物体镜像 Pass，`m_Active: 1`）。
3. `450`：`Mover In Front Opaque`（`Player | Enemy | Interactable`, `UniversalForward`）。
4. `500`：`Env Transparent`（`Scene | RealtimeShadow`）→ `Character In Front Transparent`（`Player | Enemy`）→ `FX` → `BehitFX`。

【移植注】WebGL2 版：反射通道用 `REFL_PASS=1` 变体（不采样平面反射、不算附加光与排线）、不含后处理、排除战机（D1）。

---

### 5. 四档画质与 Shader LOD 降级体系

由 `Client/Assets/Game/Script/Systems/QualitySettingManager.cs` 统一管理（并派发 `EventDefine.OnSetQuality` 给 `QualityShaderGroup` / `QualityEffectGroup` / `QualityGameObjectGroup`）：

| 画质等级 (`level`) | 名称 | `Shader.globalMaximumLOD` | 平面反射 (`PlanarReflection`) | 阴影分辨率 / 软阴影 | 附加光上限 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| `0` | 低 (Low) | `200` | **关闭**（置空 `_ReflectionTex`） | 关 / 256 | 0 |
| `1` | 中 (Mid) | `400` | 开启 | 硬阴影 / 512 | 2 |
| `2` | 高 (High) | `600` | 开启 | 软阴影 / 1024 | 6 |
| `3` | 极高 (VeryHigh) | `800` | 开启 | 软阴影 / 2048 | 8 |

- **Shader 多 SubShader LOD**：如 `EnvStylizedFullColor*.shader` 提供 `LOD 800 / 600 / 400 / 200` 四套 SubShader；`oceanShader.shader` 提供 `LOD 2000 / 600 / 400` 三套 SubShader；`stylizedGlass_PC.shader` 为 `LOD 800`（中低配场景对象可通过 `QualityShaderGroup` 组件按画质整体替换材质 Shader）。
- **Runtime 调试面板**：`UIQualitySetting.cs` 可独立开关阴影、光源、Bloom、后处理、平面反射（查找 `SceneSetup` 下的 `PlanarReflection`）与 MSAA。

【移植注】WebGL2 版 `TIERS` 表与文档一致（中档阴影 512）；每档用 `#define LOD` 编译独立程序变体并缓存。排线、阴影染色、Hero Light、附加光按 LOD 条件编译。调试面板只有 F3 诊断 + 1–4 切档 + F4 自检，无逐项开关。

---

### 6. 全局 Shader 参数总表

| 全局 Uniform / Keyword | 写入脚本 | 作用说明 |
| :--- | :--- | :--- |
| `_ReflectionTex` | `PlanarReflection.cs` | 实时平面反射 RT（可选高斯模糊后输出） |
| `_useBoxProjection`、`_BBoxMin`、`_BBoxMax`、`_EnviCubeMapPos` | `GlobalShaderSettings.cs` | 盒投影局部环境反射开关、包围盒与 Probe 中心 |
| `_GlobalTint`、`_GlobalDesaturate`、`_playerCentric` | `GlobalShaderSettings.cs` | 全局偏色、全局去饱和度、低血量画面褪色 |
| `_playerPosition`、`_heroLightIntensity`、`_playerBlockedIgnored` | `GlobalShaderSettings.cs` | 玩家世界坐标（驱动 Hero Light、过载波纹、相机遮挡 Dither 镂空） |
| `_shadowColor`、`_shadowRimColor` | `GlobalShaderSettings.cs` | 场景风格化阴影色与阴影交界缘染色 |
| `_overchargeTime`、`_overchargeTexture` | `GlobalShaderSettings.cs` | 战斗过载扫描特效进度与纹理 |
| `_characterLightDirection`、`_characterLightIntensity`、`_characterShadowStrength` | `CharacterLightStatic.cs` | 角色独立方向光与阴影强度 |
| `WindDirection`、`WindStrengthFloat`、`WindSpeedFloat`、`WindTurbulenceFloat`、`NoiseTextureFloat`、`_WIND_ON`、`_WIGGLE_ON` | `FoliageWindZone.cs` | 植被风场与海面波浪/水纹流动方向 |
| `_ShadowPlane` | 阴影平面组件 | `ReflectionPass.shader` 逐物体镜像高度参考（`_ReflectPos = _ShadowPlane.a * 2`） |

【移植注】WebGL2 版已实现：`_ReflectionTex`、盒投影 4 参数、`_GlobalDesaturate`/`_playerCentric`（合成通道去色）、`_playerPosition`/`_heroLightIntensity`（`uHeroPos`/`uHeroIntensity`）、`_shadowRimColor`、`WindDirection`（常量风场）。未实现：`_GlobalTint`、`_shadowColor`、`_overcharge*`、`_characterLight*`、`_ShadowPlane`（用 `uPlaneY` 代替）。

---

---

## Unity URP → 单文件 WebGL2 移植映射

| Unity / URP 概念 | 单文件 WebGL2 等价实现 |
| :--- | :--- |
| `RenderPipelineManager.beginCameraRendering` | 每帧 `renderFrame()` 中先于主通道调用 `renderReflection()` |
| `GetQualityLevel() <= 0` 跳过并置空 | `TIERS[0].refl = false`，反射 RT 置空 |
| `reflectionPass` 静态标志防递归 | `REFL_PASS=1` 着色器变体 + 反射通道不绘制水面 |
| 仅响应主相机 | 单相机 |
| `followOwnerActor` 贴合地面高度 | 全局水平面 `CITY.planeY`，不需要 |
| 隐藏反射相机 + `SetRenderer(1)` | 镜像视图矩阵 `V·S` + `REFL_PASS` 精简变体 |
| `CalculateReflectionMatrix`（Householder） | `y' = 2·planeY − y`（`S = T·diag(1,−1,1)·T⁻¹`） |
| `CalculateObliqueMatrix` | `obliqueProjection()`：Lengyel 法，替换投影矩阵第三行 |
| `cullingMask` 排除 Layer 4 Water | `drawScene('refl')` 不绘制海洋 |
| `GL.invertCulling` / `invertCulling` | `gl.frontFace(gl.CW)`，绘制后恢复 `CCW` |
| `RenderSingleCamera` | `drawScene('refl', vp, eyeMirrored)` |
| `Hidden/GaussianBlur` 两次 Blit Ping-Pong | `reflA/reflB` 两张 RT + `blur` 程序，`uDir=(1/w,0)` / `(0,1/h)` |
| `Shader.SetGlobalTexture("_ReflectionTex")` | 固定纹理单元 5，`uniform sampler2D uReflectionTex` |
| `GlobalShaderSettings` 4 参数 | `uUseBoxProj / uBBoxMin / uBBoxMax / uProbePos`，`setSceneUniforms()` 统一下发 |
| `GlossyEnvironmentReflection` | `textureLod(uEnvCube, dir, roughness * 6.0)`；Cubemap 启动时渲染 6 面 128px 并 `generateMipmap` |
| `PerObjReflectionPass` @ `BeforeRenderingTransparents − 2` | `renderPerObj()`：海洋之后、玻璃之前 |
| `RenderingLayerMask = 1 << 8` | 仅 Player/Enemy 战机进入该 pass |
| `ReflectionDepth` / `Reflection` 两通道 | 独立深度 RT 预通道（ColorMask 0）+ 片元比较预通道深度（等价 ZTest Equal） |
| `_ShadowPlane.a * 2` | `uPlaneY` |
| `Stencil Ref 85` | 海洋写 Stencil 85；逐物体 pass `stencilFunc(EQUAL, 85)` |
| `UniversalRendererData` 资产 | 无资产：JS 配置对象 `TIERS` + 程序变体缓存 `PROGS` |
| `RenderObjects` Feature / `RenderPassEvent` | `renderFrame()` 内固定绘制顺序 |
| `_CameraOpaqueTexture` / `_CameraDepthTexture` | 不透明通道解析后的颜色/深度纹理，固定单元 3/4 |
| HBAO / Decal / SCPE 等 RendererFeature | `prepost` / `composite` 全屏通道 |
| `QualitySettingManager` 四档 | `TIERS` 表 + `setTier()` 重分配目标、按 LOD 重编译程序 |
| SRP Batcher | 无（逐物体直接设置 uniform） |
| MSAA 8x | `renderbufferStorageMultisample` + `blitFramebuffer` 解析 |

---

---

## 设计改动与理由

| 编号 | 文档做法 | 本项目做法 | 理由 |
| :--- | :--- | :--- | :--- |
| D1 | 逐物体翻转反射在反射 Renderer 中绘制（`m_Active: 1`），主 Renderer 关闭 | 放在**主相机**透明通道；反射相机的基础 Pass 排除 Player/Enemy | 反射 RT 分辨率低且经模糊，倒影会糊；放主相机可得全分辨率清晰倒影，且 RT 中不会出现重复的战机 |
| D2 | `Ref 85` 由 `waterMask` 写入，海面以 `Comp NotEqual` 跳过室内 | `Ref 85` 由**海洋写入**，作为"水面遮罩"控制逐物体倒影只在水面出现 | 本项目无"海浪穿室内"场景，但需要保证倒影不画到陆地上 |
| D3 | 岸边 `1 − step(0.5, …)` 风格化硬边泡沫 | 细窄软边泡沫带（深度差带 + 噪声轻微扰动边缘） | 硬边噪声泡沫形成大片破碎白斑，水面显脏 |
| D4 | 平面反射 `color.rgb += reflec.rgb * Reflection * 2` 加色 | `max(Cubemap 反射, 平面反射 × 菲涅耳权重)` 再与折射色做菲涅耳混合 | 加色在天空亮区过曝 |
| D5 | 平面反射用法线 XZ 偏移 `0.04` | 用**低频**波法线偏移 `0.035`，细节法线只占 0.4 | 高频法线扰动让倒影发碎 |
| D6 | 阴影距离 36 m、Hero Light 半径 4.5 m | 阴影半径 170 m、Hero Light 45 m | 飞行尺度，战机时速 600 km/h |
| D7 | 玻璃 `Transparent+70`、海洋 `Transparent+80`（海洋后画） | 海洋先画，玻璃后画 | 玻璃不写深度；若后画海洋会把前方玻璃的混合结果覆盖 |
| D8 | 反射 RT `RGBA8 sRGB` | `RGBA16F` | 保留水面上的太阳高光进入 Bloom |
| D9 | 反射 RT 1024 | 512 / 1024 / 1024 / 2048 按档位 | 极高档用 2048 换清晰倒影 |
| D10 | 4 阶色阶 `floor((1 − t³)·4)/4` | smoothstep 曲线 + `floor(t·4)/3` | 阶数一致，曲线更易调 |
| D11 | 遮挡角色 Dither 镂空 | 相机碰撞拉近 | 飞行游戏第三人称相机被楼挡时，拉近比镂空更自然 |
| D12 | LOD 400 固定深度 1.0 查渐变 | `#if OCEAN_LOD >= 600` 包住深度读取，400 固定 `dn = 1` | 与文档一致（校验中发现 400 仍在采样深度，已修正） |

---

---

## 已验证的关键代码（完整）

以下片段均来自通过「校验步骤」全部自检的实现。矩阵为 WebGL 列主序 `m[col*4+row]`。

### 代码 1 · 斜截头体近平面裁剪（Lengyel）
```js
// planeWorld: 法线指向"要保留的一侧"；水面反射用 [0, 1, 0, -(planeY + 0.03)]（保留水面以上）
function obliqueProjection(proj, view, planeWorld) {
  const invView = M4.invert(view);
  const n = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) n[i] = invView[i * 4] * planeWorld[0] + invView[i * 4 + 1] * planeWorld[1] + invView[i * 4 + 2] * planeWorld[2] + invView[i * 4 + 3] * planeWorld[3];  // (V⁻¹)ᵀ · n
  const sx = n[0] >= 0 ? 1 : -1, sy = n[1] >= 0 ? 1 : -1;
  const q = M4.xfm4(M4.invert(proj), [sx, sy, 1, 1]);
  const nq = n[0] * q[0] + n[1] * q[1] + n[2] * q[2] + n[3] * q[3];
  if (Math.abs(nq) < 1e-9) return proj;
  const k = 2 / nq;
  if (!(k > 0) || !isFinite(k)) return proj;
  const o = new Float32Array(proj);
  o[2] = k * n[0] - o[3]; o[6] = k * n[1] - o[7]; o[10] = k * n[2] - o[11]; o[14] = k * n[3] - o[15];   // 第三行 = k·n − row3
  return o;
}
```

### 代码 2 · 平面反射通道
```js
const py = CITY.planeY;
const S = new Float32Array([1,0,0,0, 0,-1,0,0, 0,0,1,0, 0, 2*py, 0, 1]);      // y' = 2·py − y
const view = M4.mul(cam.view, S);                                            // 反射相机视图 = 主视图 · 镜像
const eyeM = [cam.pos[0], 2*py - cam.pos[1], cam.pos[2]];                    // 着色器用的相机位置必须是镜像后的
const proj = obliqueProjection(cam.proj, view, [0, 1, 0, -(py + 0.03)]);
const vp = M4.mul(proj, view);
gl.bindFramebuffer(gl.FRAMEBUFFER, reflFBO); gl.viewport(0, 0, reflSize, reflSize);
gl.clearColor(...haze); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
gl.frontFace(gl.CW);                                                         // 镜像翻转手性
drawScene('refl', vp, eyeM, frustumPlanes(vp), M4.invert(vp));               // REFL_PASS=1 变体，不画水面、不画战机
gl.frontFace(gl.CCW);
// 可分离高斯：Ping-Pong reflA ↔ reflB，uDir = (1/w, 0) 再 (0, 1/h)；最终绑定到单元 5
```

### 代码 3 · 可分离高斯模糊（线性采样 5-tap 等价 9-tap）
```glsl
uniform sampler2D uSrc; uniform vec2 uDir;
void main(){
  vec3 c = texture(uSrc, vUV).rgb * 0.227027;
  c += texture(uSrc, vUV + uDir * 1.384615).rgb * 0.316216;  c += texture(uSrc, vUV - uDir * 1.384615).rgb * 0.316216;
  c += texture(uSrc, vUV + uDir * 3.230769).rgb * 0.070270;  c += texture(uSrc, vUV - uDir * 3.230769).rgb * 0.070270;
  fragColor = vec4(c, 1.0);
}
```
冲激响应（离中心 0…+4 像素）：`0.227027, 0.194594, 0.121622, 0.054054, 0.016216`，总和 1。

### 代码 4 · Cubemap 生成（GL 约定 + 防反馈回路）
```js
// 每面 [right, up, forward]，基图为左手系 → 绘制时翻转绕序
const faces = [[[0,0,-1],[0,1,0],[1,0,0]], [[0,0,1],[0,1,0],[-1,0,0]], [[1,0,0],[0,0,-1],[0,1,0]],
               [[1,0,0],[0,0,1],[0,-1,0]], [[1,0,0],[0,1,0],[0,0,1]], [[-1,0,0],[0,1,0],[0,0,-1]]];
gl.activeTexture(gl.TEXTURE0 + 6); gl.bindTexture(gl.TEXTURE_CUBE_MAP, blackPlaceholder);   // 先占位，防止采样自身
for (let f = 0; f < 6; f++) {
  const [r, u, fw] = faces[f], b = V3.scale(fw, -1);
  const view = new Float32Array([r[0],u[0],b[0],0, r[1],u[1],b[1],0, r[2],u[2],b[2],0, -V3.dot(r,probe), -V3.dot(u,probe), -V3.dot(b,probe), 1]);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, tex, 0);
  gl.frontFace(gl.CW); drawScene('cube', M4.mul(proj, view), probe, ...); gl.frontFace(gl.CCW);
}
gl.generateMipmap(gl.TEXTURE_CUBE_MAP);   // 之后把真正的 Cubemap 绑回单元 6
```

### 代码 5 · 盒投影（GLSL）
```glsl
vec3 boxProject(vec3 wp, vec3 dir){
  if (uUseBoxProj < 0.5) return dir;
  vec3 inv = 1.0 / dir;
  vec3 tmax = inv * (uBBoxMax - wp), tmin = inv * (uBBoxMin - wp);
  vec3 tm = max(tmax, tmin); float t = min(min(tm.x, tm.y), tm.z);
  if (t <= 0.0) return dir;                       // 交点在反方向时不要 normalize(0) 出 NaN
  return normalize(wp + dir * t - uProbePos);
}
vec3 envSpec(vec3 dir, float rough){ return textureLod(uEnvCube, dir, rough * 6.0); }
```

### 代码 6 · 逐物体翻转反射（预通道 + 模板限制的颜色通道）
```js
// 预通道：独立深度 RT，只写深度；该纹理是当前深度附件，必须从采样单元解绑
gl.bindFramebuffer(gl.FRAMEBUFFER, preDepthFBO); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
gl.colorMask(false, false, false, false); bindTex(U.PREDEPTH, null); gl.frontFace(gl.CW);
drawMirroredBodies();                                                             // 顶点 y → 2·planeY − y
// 颜色通道：只在水面像素（海洋已写 Stencil 85），关深度测试，加色混合
gl.bindFramebuffer(gl.FRAMEBUFFER, transFBO); gl.colorMask(true, true, true, true); gl.depthMask(false); gl.disable(gl.DEPTH_TEST);
gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.EQUAL, 85, 0xff); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
bindTex(U.PREDEPTH, preDepth); drawMirroredBodies();
// 必须恢复透明通道状态，否则其后的玻璃/粒子会变不透明并写深度
gl.stencilMask(0xff); gl.disable(gl.STENCIL_TEST); gl.frontFace(gl.CCW); gl.depthMask(false);
gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
```
```glsl
// 颜色通道片元：等价 ZTest Equal + 高度衰减 + 菲涅耳
float pd = texture(uPreDepth, gl_FragCoord.xy / uResolution).r; if (abs(pd - gl_FragCoord.z) > 1e-5) discard;
float falloff = saturate(1.0 - abs(vOrigY - uPlaneY) / uReflectFalloff);     // vOrigY = 镜像前的原始 y
float fr = 0.15 + 0.85 * pow(1.0 - saturate(abs(V.y)), 3.0);                   // V 用镜像相机位置
fragColor = vec4(col, falloff * fr * df * uReflStrength);
```
海洋写入模板的位置在海洋绘制处：`gl.stencilFunc(ALWAYS, 85, 0xff); gl.stencilOp(KEEP, KEEP, REPLACE); gl.stencilMask(0xff);` 画完后 `stencilMask(0)`。

### 代码 7 · 不透明 → 透明的解析与拷贝
```js
if (R.msaa) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaaFBO); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, opaqueFBO);
  gl.blitFramebuffer(0,0,W,H, 0,0,W,H, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT, gl.NEAREST); }
gl.bindFramebuffer(gl.READ_FRAMEBUFFER, opaqueFBO); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, transFBO);
gl.blitFramebuffer(0,0,W,H, 0,0,W,H, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT, gl.NEAREST);   // 颜色必须一起拷
// 之后：单元 3 ← opaqueColor（_CameraOpaqueTexture），单元 4 ← opaqueDepth（_CameraDepthTexture）；透明通道画进 transFBO
```

### 代码 8 · 4 阶色阶与 55° 排线（GLSL）
```glsl
float celStep(float x){ float t = clamp(x, 0.0, 1.0); t = t*t*(3.0-2.0*t); float s = t*4.0; float f = floor(s); float w = fwidth(s)*0.6 + 1e-4;
  float e = smoothstep(1.0-w, 1.0, fract(s)); return clamp((f + e) / 3.0, 0.0, 1.0); }        // 输出 ∈ {0, ⅓, ⅔, 1}，边缘抗锯齿
vec3 hatchColor(vec3 col, vec2 ndc, float shadowMask){                                          // 只在 #if LOD >= 600 内调用
  vec2 sp = (gl_FragCoord.xy / uResolution * 2.0 - 1.0 - ndc) * vec2(uResolution.x / uResolution.y, 1.0) * 90.0;   // ndc = 片元所属实例中心的 NDC
  float c = cos(0.9599), s = sin(0.9599); vec2 r = vec2(c*sp.x - s*sp.y, s*sp.x + c*sp.y);
  float w = fwidth(r.x) * 1.2 + 1e-4; float line = 1.0 - smoothstep(0.3 - w, 0.3 + w, abs(fract(r.x) - 0.5) * 2.0);
  return mix(col, col * vec3(0.72, 0.76, 0.92), line * shadowMask * 0.85); }
```

---

## 踩坑记录

按"现象 → 根因 → 修法"整理，均为本项目实际踩过并用「校验步骤」的自检验证修复的。

#### 渲染管线
1. **画面出现放射状彩色三角扇 / Bloom 把整屏冲白** → 透明通道目标从未拷入不透明结果，读到未初始化显存 → 主通道解析后把**颜色 + 深度 + 模板**一并 blit 到透明目标。
2. **反射 RT 里只有码头墙没有楼** → 斜裁剪平面方向反了 → 法线朝上，保留水面以上。
3. **水面完全不可见，看到的"水"是海床** → 径向网格三角形绕序反了（法线朝下）被背面剔除 → 翻转索引顺序。
4. **街面出现大片白斑** → 海面波峰 +0.32 m 高出陆地 y=0，波峰处海水通过深度测试画到陆地，且深度差≈0 被判成岸线泡沫 → 水平面降到 −1.2，同步调整海床近岸高度与水面判定阈值。
5. **Cubemap 各面数值高达 1000+** → 生成时着色器采样了正在写入的 Cubemap（反馈回路） → 生成期间绑定黑色占位 Cubemap。
6. **Cubemap 朝向错乱** → 用 `lookAt` 构造 6 面视图不符合 GL 立方图约定 → 手工构造每面 `[right, up, forward]`（左手基），绘制时翻转绕序。
7. **每帧 GL `INVALID_OPERATION`，火光点光源从未生效** → `vec4[8]` 数组 uniform 用了 `uniform1fv` → 改 `uniform4fv`。
8. **逐物体反射预通道报错** → 采样了作为当前深度附件的纹理 → 预通道期间从采样单元解绑。
9. **玻璃/粒子变成不透明且写深度** → `renderPerObj` 结束未恢复状态 → 离开时恢复混合开、`depthMask=false`。
10. **FBO 不完整** → MSAA 采样数超过设备上限 → `min(档位, MAX_SAMPLES)`，不完整则回退 0。

#### 着色器
11. **整屏过曝发白，Cubemap 自检异常** → `smoothstep(0.0, −0.02, y)` 边界反序，GLSL 未定义行为，NVIDIA 驱动返回巨大值 → 改 `1 − smoothstep(−b, −a, x)`。
12. **Bloom 出现细长条纹** → `pow(1 − ndv, n)` 当 `ndv` 因浮点误差略大于 1 时对负数取幂产生 NaN → `saturate(dot(N,V))` + `pow(max(1 − ndv, 0), n)`。
13. **建筑反照率爆到 887** → 实例属性 `iSizeSeed = (sy, sz, seed, dmg)`，片元误用 `.x/.y` 当 seed/dmg（读成了层高和楼深） → 用 `.z/.w`。
14. **玻璃编译失败** → `vec2 + vec3` 类型不匹配 → 用 `vCol.rg`。
15. **自检 PEROBJ 变体编译失败** → 片元着色器用了只在顶点声明的 `uPlaneY` → 两侧都声明。
16. **粒子拉花（曳光弹）宽度错误** → 拉伸四边形长度/宽度公式错 → 长度用屏幕空间投影差、宽度用 `uProjScale / w` 换算像素。

#### 几何 / 数学
17. **所有非实例网格顶点错位（战机成彩色扇）** → 顶点布局按 11 个 float 算 stride（实为 12） → stride 48。
18. **实例化盒子 VAO 没绑到缓冲** → 用了不存在的 `box._vbo` → 用返回对象的 `vbo/ibo`。
19. **追尾视角看不到战机、相机旋转时画面错乱** → `viewFromQuatPos` 平移用了矩阵的**列**而非**行** → `−(Rᵀ·p)`：`o[12] = −(o[0]·px + o[4]·py + o[8]·pz)`。
20. **相机朝向反转（小角度不显，大角度俯仰反向、左右镜像）** → `quatFromView` 从视图矩阵提取的是世界→相机四元数，当成了相机→世界 → 返回共轭。
21. **斜裁剪把所有几何裁掉** → 平面变换用了逆视图矩阵本身而非转置；`k` 系数错 → `(V⁻¹)ᵀ·n`，`k = 2/(n·q)`。
22. **相机全 NaN** → 视角插值进度变量未初始化（undefined） → 初始化 + NaN 防护。
23. **实例盒子三角扇** → 见 17/18。

#### 内容 / 玩法
24. **敌机只显示深红描边、机体藏在玩家位置里** → 描边 pass 后未切回战机程序，下一架敌机的 uniform 全打到描边程序上 → 每个对象描边后 `useProgram(prog)`。
25. **大楼坍塌看不到尘雾** → 尘雾生成公式忘了乘半宽，全部生成在建筑柱体中心 → 沿外缘向外喷出；碎块同样从楼层外缘生成。
26. **座舱仪表盘不可见** → 仪表盘位于机身蒙皮以下，被封闭机身挡住 → 整体抬到蒙皮之上，同步加高座舱盖。
27. **仪表盘被压扁成椭圆** → Canvas 2:1 贴到 3.7:1 的面板 → Canvas 改 1024×320 重新排版。
28. **前拱挡住准星** → 座舱盖前拱在视线高度 → 移到 u=0.3（视线上方）。

#### 校验代码自身
29. **自检误报** → `readPixels` 的 y 轴自下而上，按屏幕坐标采样时未翻转 → 封装 `readScreenPx` 做 `G.H − 1 − y`。
30. **冲激响应全零** → 写冲激像素时当前绑定的是另一张纹理 → 写前 `bindTexture(ta)`。

---

---

## 校验步骤

### 自动自检（游戏内 F4，管线与水 24 项，约 0.3 秒）

本 skill 负责管线骨架、Renderer 排期、后处理与四档画质；其中 B 组是管线与画质本身，A 组是管线驱动的水与反射，二者都属于本 skill 的下游验证。玻璃与角色见 `stylized-glass-pbr-character`。运行方式同前，固定"高"画质，结束后恢复原状态。

| ID | 校验内容 | 判据（实测） | 文档条目 |
| :-- | :-- | :-- | :-- |
| A1 | 全局实时平面反射 RT 已渲染 | RT 非纯色（亮度范围 > 0.1） | 1-2 |
| A2 | 斜截头体近平面裁剪 | 投影矩阵被改写；水面上方点 NDC.z ∈ (−1,1)，下方点 < −1 | 1-2.2 |
| A3 | 反射相机翻转绕序 + 精简渲染器变体 | frontFace CW/CCW 各 ≥1 次；REFL_PASS=1 程序存在 | 1-2.2, 2-1 |
| A4 | 可分离高斯模糊 9-tap 权重 | 冲激响应与 0.227027 / 0.316216@±1.384615 / 0.070270@±3.230769 误差 < 0.003；二维总能量 = 1 | 1-2.3 |
| A5 | 盒投影 4 参数 + 射线-AABB 公式 | 4 个 uniform 已设；探针处方向不变、远离处偏转 | 1-3 |
| A6 | 逐物体几何翻转反射 | 战机 6 个镜像采样点，开/关亮度差 > 0.01 | 1-4 |
| A7 | Stencil Ref 85 水面遮罩 | 陆地上方同样采样点差异 ≈ 0 | 1-4, 2-3 |
| A8 | 反射相机排除 Player/Enemy | 战机染红后反射 RT 无红色像素 | 2-4.2 |
| A9 | 海洋三档 LOD 400/600/2000 | 各档配置正确，当前档程序已编译 | 1-5.1 |
| A10 | 海洋 LOD 裁剪 | 2000 有折射+焦散；600 无折射有平面反射；400 无深度/不透明/平面反射 | 1-5.1 |
| A11 | 海面参数 | 渐变三色 / 清澈度 / 焦散 / 反射色调 / 波法线图 / 反射开关 uniform 齐全 | 1-5 |
| A12 | 全局纹理绑定 | _ReflectionTex→单元5，_CameraOpaqueTexture→单元3，_CameraDepthTexture→单元4，地面水洼采样 | 1-2.3, 1-6, 2-2 |
| B1 | HDR 目标 + 深度/不透明纹理 | RGBA16F，readPixels(FLOAT) 成功，全分辨率 | 2-2 |
| B2 | MSAA 分档 0/2/4/8 | 当前采样数 = min(档位, 设备上限) | 2-2 |
| B3 | 阴影贴图分档 关/512/1024/2048 | 分档正确，贴图中心区域深度有变化 | 2-2, 2-5 |
| B4 | 软阴影分档 + 附加光 0/2/6/8 | 分档正确；uLightCount ≤ 档位上限；vec4[8] 数组存在 | 2-2, 2-5, 3-3.1 |
| B5 | Sobel 边缘检测（15~48 m 淡出） | 战机周边 180×120 区域 ≥20 像素被压暗 | 2-4.1, 3-4 |
| B6 | 云影 | 开/关后半屏亮度差 > 1 | 2-4.1 |
| B7 | 受击 Glitch | 开/关后 ≥10 像素变化 | 2-4.1 |
| B8 | 碎屏 | 中心亮度 < 0.15，关闭后 > 0.15 | 2-4.1 |
| B9 | Bloom | 放置强发光后泛光能量 > 1.2 倍 | 规格要求 |
| B10 | 合成/前处理 uniform | 泛光强度/曝光/亮度/饱和/暗角；Glitch/碎屏/去色/边缘/云影开关 | 2-4.1 |
| B11 | 四档画质表 | LOD 200/400/600/800，低档关反射，高/极高开逐物体反射与边缘检测 | 2-5 |
| B12 | 低画质关闭平面反射 | 切低档 RT 置空，切回恢复 | 1-2.1, 2-5 |

### 反向测试（证明自检有效，每次改自检后必跑）

| 故意破坏 | 预期 |
| :-- | :-- |
| 斜裁剪改为原投影 | A2 失败：下方点 NDC.z = 1.00 |
| 高斯中心权重 0.227027 → 0.5 | A4 失败：误差 0.27，总能量 1.62 |
| 关闭模板测试 | A7 失败：陆地上出现倒影 |
| 恢复 | 24/24 |

### 人工目视校验（19 步）

| 步骤 | 操作 | 应该看到 | 对应 |
| :-- | :-- | :-- | :-- |
| 1 | 标题界面 | 城市环绕镜头；焦黑屋顶有余烬光；远处有雾 | 云、雾、自发光 |
| 2 | 点"开始飞行"，保持直飞 | 追尾视角，战机在画面中下方；HUD、雷达、航向带 | — |
| 3 | 飞到岛边运河（市中心穿过的青蓝色水道），按 3 保持"高" | 水中能看到两岸楼的倒影；机腹下方有战机自身倒影 | 平面反射、逐物体反射 |
| 4 | 沿运河降到离水面 5~10 m | 沿岸一条细白泡沫带；浅水青绿、深处蓝；水底有柔和焦散光斑 | 深度渐变、泡沫、焦散 |
| 5 | 按 1 切"低" | 倒影消失，水面只剩深蓝+天空色；楼影消失 | LOD 400 |
| 6 | 按 2 切"中" | 有楼影和深浅渐变，但没有透底和焦散 | LOD 600 |
| 7 | 按 3 / 4 | 透底、焦散、清晰倒影回来；极高更清晰 | LOD 2000 |
| 8 | 飞离水面到街道上空 5~10 m | 战机自身倒影消失（陆地无水面） | Stencil 85 |
| 9 | 贴近玻璃幕墙大楼 | 窗格后面的景象有折射扭曲；窗格随视角反射天空 | 风格化玻璃 |
| 10 | 街道上空盘旋 | 街面有小片深色水洼，掠射角才亮 | waterBlend |
| 11 | 按 C 进座舱，再按 C 出来 | 平滑过渡，无穿模；座舱仪表盘、绿色 HUD 俯仰梯 | — |
| 12 | 追尾视角看战机边缘 | 战机轮廓有深色描边；50 m 外的建筑没有描边 | Sobel 15~48 m |
| 13 | 300 m 以上俯视地面 | 地面有云影缓慢移动 | CloudShadows |
| 14 | 被敌机击中瞬间 | 画面行错位 + RGB 色散；低血量画面去色、红边 | Glitch、去色 |
| 15 | 对准敌机 1 秒，F 发导弹命中 | 爆炸火光向外泛光（Bloom）；击落计数 +1 | Bloom |
| 16 | 机炮打某栋楼中部 | 命中层碎裂，上方楼层逐层加速下落压碎到地面，扬起尘雾，镜头震动 | 逐层坍塌 |
| 17 | 血量归零 | 屏幕裂纹变暗；按 R 一键重生 | ScreenBreak |
| 18 | 按 F3 | 左上角诊断：FPS、绘制数、三角形数、MSAA、反射尺寸、阴影、GL/JS 错误数 | — |
| 19 | 按 4 切"极高"再按 F3 | MSAA 8、反射 2048、阴影 2048 | 画质表 |

---
### 自检的实现手段（照抄即可复现）
```js
// 按屏幕坐标读单像素。readPixels 的 y 轴自下而上，传屏幕坐标必须翻转，否则读到镜像位置的像素而误判
function readScreenPx(fbo, sx, sy) { if (sx < 0 || sy < 0 || sx >= G.W || sy >= G.H) return null; gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); const b = new Float32Array(4); gl.readPixels(sx, G.H - 1 - sy, 1, 1, gl.RGBA, gl.FLOAT, b); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return b; }
// 包装 GL 调用，记录一次渲染里的状态变化（frontFace / cullFace / blendFunc …）
function hookGL(fn, names) { const orig = {}, log = []; for (const n of names) { orig[n] = gl[n]; gl[n] = function (...a) { log.push([n, a[0]]); return orig[n].apply(gl, a); }; } try { fn(); } finally { for (const n of names) gl[n] = orig[n]; } return log; }
// 在某个程序被启用的一瞬间抓取 GL 状态，用来判断混合 / 深度写 / 剔除是否符合文档要求
function captureStateOn(progName) { const snap = {}; const orig = getProgram; getProgram = (n, d) => { const p = orig(n, d); if (n === progName && !snap.taken) { snap.taken = true; snap.blend = gl.isEnabled(gl.BLEND); snap.depthMask = gl.getParameter(gl.DEPTH_WRITEMASK); snap.cull = gl.getParameter(gl.CULL_FACE_MODE); snap.src = gl.getParameter(gl.BLEND_SRC_RGB); snap.dst = gl.getParameter(gl.BLEND_DST_RGB); } return p; }; try { renderFrame(); } finally { getProgram = orig; } return snap; }
// uniform 与纹理单元查询：采样器 uniform 返回单元号；再查该单元实际绑定了什么
const unit = gl.getUniform(prog, prog._u.uReflectionTex); gl.activeTexture(gl.TEXTURE0 + unit); const bound = gl.getParameter(gl.TEXTURE_BINDING_2D);
// 冲激响应：往 16×16 RGBA16F 纹理中心写 1（先 bindTexture 到目标纹理！），过一次水平模糊，读回中心行与期望权重比较
```
自检要在"反射、阴影、逐物体倒影都开启"的档位运行；运行前固定场景与相机（自检用确定性位置，不依赖玩家当时在哪），运行后恢复玩家位置、画质档位与暂停状态。


---

## 完全度对照表

### 第 2 部分：URP 管线、后处理与画质（37 项：✅18 ◐8 ✗9 —2）

| # | 文档条目 | 状态 | 说明 |
| :-- | :-- | :--: | :-- |
| 32 | 本地管线定制 invertCulling / reflectionPass | ✅ | |
| 33 | 双 Renderer 资产（主 / 反射） | ✅ | B13 |
| 34 | 反射渲染器排除后处理、排除 Player/Enemy | ✅ | A8 |
| 35 | 反射渲染器 Pass 排期（Mover In Front / Env Transparent / FX） | — | 无对应对象 |
| 36 | Forward / HDR / MSAA 8x | ✅ | B1/B2 |
| 37 | Depth / Opaque 纹理全分辨率 | ✅ | |
| 38 | 主光阴影 2048 软阴影、1 级联、36 m、Bias | ◐ | D6 |
| 39 | 附加光每像素、上限 8 | ✅ | B4 |
| 40 | Water 层排除出平面反射 | ✅ | |
| 41 | Stencil Ref 80（角色） | ✗ | |
| 42 | Stencil Ref 85（水体） | ◐ | D2 |
| 43 | DecalRendererFeature | ✗ | 用损伤变暗 + 裂纹代替 |
| 44 | CharacterOutline（Event 450） | ✅ | C6 |
| 45 | FX / BehitFX 分层排序 | — | 单一粒子通道 |
| 46 | AfterPostProcess | ✗ | |
| 47 | UI Render | ✅ | 2D Canvas |
| 48 | HBAO | ✗ | |
| 49 | Sobel 边缘检测（15~48 m 淡出） | ✅ | B5 |
| 50 | CloudShadows | ✅ | B6 |
| 51 | Scanlines | ✗ | |
| 52 | Overlay | ◐ | 仅暗角 |
| 53 | DistanceLightMask | ✗ | |
| 54 | Glitch | ✅ | B7 |
| 55 | Brightness | ◐ | 有 uniform，无 UI 开关 |
| 56 | ScreenBreak | ✅ | B8 |
| 57 | 四档画质表 | ✅ | B11/B3/B4 |
| 58 | Shader 多 LOD 变体 | ✅ | C5 |
| 59 | UIQualitySetting 逐项开关 | ◐ | F3 + 1–4 + F4，无逐项开关 |
| 60 | _ReflectionTex | ✅ | |
| 61 | 盒投影 4 参数 | ✅ | |
| 62 | _GlobalTint / _GlobalDesaturate / _playerCentric | ◐ | 去色有；无全局偏色 |
| 63 | _playerPosition / _heroLightIntensity | ✅ | B14 |
| 64 | _shadowColor / _shadowRimColor | ◐ | 仅阴影染色色 |
| 65 | _overchargeTime / _overchargeTexture | ✗ | |
| 66 | _characterLight* | ✗ | |
| 67 | Wind 系列 | ◐ | 常量风场；无植被摆动 |
| 68 | _ShadowPlane | ✗ | 用 uPlaneY 代替 |

**合计 102 项：✅49（48.0%）　◐26（25.5%）　✗23（22.5%）　—4（3.9%）**

#### 建议补的未实现项（成本低、有画面收益）
- #78 玻璃着色器加附加光（火光照亮窗格）
- #91 阴影 34~36 m 距离淡出
- #62/#95 `_GlobalTint` 全局偏色
- #59 画质逐项开关面板

---

## 交付物
- 可运行的代码（单文件项目为一个 `index.html`，无外部资源）。
- 游戏内自检（本项目为 F4，`__game.selfTest()` 返回 JSON），交付前全部通过，并附反向测试结果。
- 人工校验记录与完全度对照表（✅ 完全 / ◐ 部分或有改动 / ✗ 未实现 / — 不适用），未实现项写入交付说明。
