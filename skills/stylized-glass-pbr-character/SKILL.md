---
name: stylized-glass-pbr-character
description: "风格化玻璃（屏幕空间折射+菲涅耳+盒投影反射）、冰面、EnvStylizedFullColor 风格化 PBR（4 阶色阶、55° 屏幕空间排线、阴影边缘染色、Hero Light、附加光）与角色着色（双通道描边、金属菲涅耳、受击闪白闪红），含 Unity URP 原文、WebGL2 移植映射、已验证 GLSL、踩坑记录与校验步骤。Use when writing glass, ice, cel/toon shading, hatching, outlines, hit-flash, stylized PBR or character shaders in Unity URP or WebGL2 — even if the user only says 玻璃、卡通渲染、色阶、排线、描边."
---

# 玻璃、冰面、场景风格化 PBR 与角色着色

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

本 skill 聚焦：风格化玻璃 / 冰面 / 4 阶色阶 + 55° 排线 + 阴影染色 / Hero Light / 角色描边与受击。


---

## 原文与移植注

### 1. 玻璃渲染（两套着色器）

项目中的玻璃均通过 URP 的 **`_CameraOpaqueTexture`**（`UniversalRP-CustomVeryHigh` 中 `m_RequireOpaqueTexture: 1`, `m_OpaqueDownsampling: 0` 全分辨率抓屏）实现屏幕空间折射，结合 **盒投影 Cubemap 反射（`sfLocalReflection`）** 实现环境倒影，不额外消耗独立反射相机。

#### 1.1 通用半透明玻璃：`env/extra/stylizedGlass`
源码：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvExtra/stylizedGlass/stylizedGlass.shader`
- **管线状态**：`Queue="Transparent+70"`，`RenderType="Transparent"`，`Blend SrcAlpha OneMinusSrcAlpha`，`ZWrite Off`，`Cull Back`。
- **折射**：
  ```hlsl
  float3 normalTS = UnpackNormalScale(tex2D(_NormapMap, uv), _NormalStrength);
  float4 opaqueBehind = float4(SHADER_GRAPH_SAMPLE_SCENE_COLOR((grabScreenPosNorm + float4(normalTS * _RefractionWarp, 0)).xy), 1.0);
  ```
- **环境反射 + 掠射角清晰度增强**：
  - 菲涅耳项：`fresnel = pow(1.0 - dot(worldNormal, viewDir), 2.0)`。
  - 光滑度由 `_MainTex.a` 经 `_SmoothnessRemapSlider` 重映射得到，采样环境 Cubemap 时传入粗糙度 `1.0 - saturate(smoothness + fresnel)`，使掠射角反射更清晰锐利。
  - 反射方向经 `sfLocalReflection`（`_BBoxMin` / `_BBoxMax` / `_EnviCubeMapPos` / `_useBoxProjection`）盒投影校正后调用 `GlossyEnvironmentReflection`。
- **透射与反射混合系数 (`o_alpha`)**：
  - 综合 `(1 - MainTex.a)`（玻璃污渍/不透明区域）+ 反射亮度重映射（`_SpecularAlphaSlider`）+ `saturate(fresnel)`，经 `_AlphaMinMaxSlider` 钳制；若开启 `_EMISSIVE_ON` 且启用 `_OpaqueEmissive`，自发光最亮通道也会提升不透明度。
  - 用 `o_alpha` 在折射底色 `opaqueBehind * _Tint` 与受主光漫反射 + 环境反射照亮的玻璃表面色之间做 `lerp`，再由顶点色 `IN.ase_color.a` 控制实体边框过渡。
- **附加光与全局调色**：叠加最多 8 盏 URP 附加光的 Lambert 漫反射与 Blinn-Phong 高光，最后响应全局 `_GlobalTint`、`_GlobalDesaturate` 与低血量去色 `_playerCentric`（可被 `_OverrideGlobalTint` / `_OverrideGlobalDesaturate` 覆盖）。

【移植注】WebGL2 版：全部用一套 GLSL 实现，法线用程序噪声（无法线贴图）；**未实现**附加光循环与着色器内的全局调色（去色在后处理做）；绘制顺序在水面之后（D7）。

#### 1.2 PC 增强毛玻璃：`env/extra/stylizedGlass_PC`
源码：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvExtra/stylizedGlass/stylizedGlass_PC.shader`
- **管线状态**：`LOD 800`，`Queue="Transparent"`，`RenderType="Opaque"`，**`Blend One Zero`，`ZWrite On`**，开启 `#define _ALPHATEST_ON`。
- **为何在透明队列却关闭 AlphaBlend 且开启深度写入？**
  - 玻璃在所有不透明物体渲染并拷贝到 `_CameraOpaqueTexture` 之后执行，直接把抓屏折射底色与表面反射/光照结果相加输出（`Color = _Tint * (opaqueRefract * (1 - coverMask) + _ReflectionColor * stylizedLit)`），既获得正确深度写入避免后方物体排序错乱，又允许用 `clip()` 配合 **4x4 Bayer Dither** 实现遮挡玩家时的透视镂空。
- **单次采样磨砂模糊折射（Noisy Blur Refraction）**：
  - 使用两张法线贴图：高频噪声法线 `_NoiseBlurNormal`（强度 `_NoisyBlur`）与玻璃表面法线 `_Normal`（强度 `_NormalScale * 0.05`），叠加后一次性偏移屏幕 UV 采样 `_CameraOpaqueTexture`，以极低开销模拟磨砂玻璃/水雾玻璃的模糊折射质感。
- **覆盖层与统一风格化光照**：
  - `_CoverTex` × `_CoverAmount` 控制表面窗框/冰霜/污渍覆盖度；玻璃区（`1 - coverMask`）同时作为 Metallic 与 Smoothness 驱动高反射，并完整复用项目的场景风格化 PBR 子图（含 4 阶 Cel、55° 阴影排线、Hero Light、过载脉冲与遮挡角色 Dither 镂空）。

【移植注】WebGL2 版**未实现**（One Zero / ZWrite On / Bayer 镂空 / 双法线磨砂 / CoverTex）。

---

### 2. 冰面着色器：`EnvStylizedFullColor_ice`

源码：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvStylizedFullColorSet/EnvStylizedFullColor_ice.shader`
- **低开销随机化三平面采样（Dithered Triplanar）**：当开启 `_TriPlannarSample` 时，不用传统 3 次贴图采样的三平面混合，而是根据世界法线绝对值权重与 4x4 Bayer Dither 阈值在 XY / ZY / XZ 三组 UV 之间做单像素择一选择，实现 **1 次采样完成三平面映射**。
- **内部冰层视差（Ice Parallax）**：在切线空间计算 `Offset = ase_tanViewDir.xy * _IceParallaxScale + uv`，用偏移 UV 采样 `_EmissionMap` 模拟冰块内部裂纹与层次深度。
- **双层菲涅耳发光（`_iceGlow`）**：边缘菲涅耳（`_IceRimGlowScale`）与中心次表面散射内发光（`pow(1 - fresnel, _IceInnerPower) * _IceInnerGlowScale`）叠加并在深蓝与亮青色之间插值，叠加到自发光通道。

【移植注】WebGL2 版**未实现**（游戏内无冰面）。

---

### 3. 场景通用风格化 PBR 光照体系

项目场景材质主要有两套体系：
1. **ASE 节点化主力材质集**：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvStylizedFullColorSet/`（共 17 个 Shader，含 `EnvStylizedFullColor`、`triPlanar`、`worldUpBlend`、`planarReflection`、`waterBlend`、`cyberFloor`、`ice`、`interactable` 等），内置 4 档 SubShader LOD（`800 / 600 / 400 / 200`）。
2. **自定义 HLSL 光照库**：`Client/Assets/Game/AssetSource/ArtRaw/Shader/CustomHlsl/CustomLighting.hlsl`（`EnvStylizePBR`、`MoblieGGXBased`、`MoblieGGXLite`、`SimpleLight`），被 `StylizedPBR_Main`、`oceanShader` 等使用。

#### 3.1 `EnvStylizedFullColor` 核心视觉特征（高配 LOD 800）
1. **4 阶色阶化主光漫反射（Cel Diffuse）**：
   - 将 `saturate(NdotL)` 重映射至 `[0, 0.5]`，取三次方曲线后再按 4 档量化：`floor((1 - t^3) * 4) / 4`，使亮暗过渡兼具手绘色阶与柔和体积感。
2. **GGX 主光高光 + 多点光源 + 盒投影环境反射**：
   - 主光采用简化 Cook-Torrance GGX 高光；附加光逐像素计算 Lambert 与 Blinn-Phong 高光；间接漫反射支持 Lightmap/SH 混合（`MixRealtimeAndBakedGI`），间接镜面采样盒投影 `GlossyEnvironmentReflection`。
3. **屏幕空间 55° 漫画排线阴影（Screen-Space Hatching）**：
   - 计算片元 NDC 与物体原点 NDC 的相对坐标（校正屏幕宽高比），旋转 55° 后按高频条纹（80×1）配合 `fwidth` 抗锯齿生成排线遮罩 `HatchLine`，在主光阴影区叠加斜线阴影纹理。
4. **阴影边缘染色（`_shadowRimColor`）与距离淡出**：
   - 在 `shadowAttenuation` 接近 `0.5` 的明暗交界带叠加上 `_shadowRimColor * albedo`，并在相机距离 `34m ~ 36m`（对齐 URP `m_ShadowDistance = 36`）处平滑淡出阴影，消除阴影截断硬边。
5. **玩家跟随补光（Hero Light）**：
   - 以全局 `_playerPosition + (0, 1, 0)` 为中心、半径 `4.5m` 的暖白点光源（受 `_heroLightIntensity` 控制），为玩家周围地面与墙壁提供实时漫反射和镜面高光，提升暗场景可读性与角色存在感。
6. **战斗过载脉冲特效（Overcharge Effect）**：
   - 由 `_overchargeTime` 驱动，以玩家位置为中心向外扩散橙色冲击波光环，扫描过的区域叠加基于世界坐标 `0.5m` 网格的地面点阵与 `ddx/ddy` 屏幕导数边缘高亮。
7. **遮挡角色自动透视镂空（Player Blocked Dither Cutout）**：
   - 构建从相机指向玩家（`_playerPosition + (0,1,0)`）的锥形视域体；当场景几何体位于相机与玩家之间且高度高于玩家 `1.5m` 时，使用 4x4 Bayer 矩阵执行 `AlphaTest` 抖动半透镂空（可通过 `GlobalShaderSettings.playerBlockedIgnored` 关闭）。
8. **全局氛围控制**：统一接入 `_GlobalTint`、`_GlobalDesaturate`、`_playerCentric`（低血量去饱和）与 `_envBlackOut`（战斗/技能压暗背景）。

【移植注】WebGL2 版（建筑/地面共用一套着色器）：
- 4 阶色阶：`t = smoothstep 曲线(NdotL·shadow)`，`floor(t·4)/3` 再钳制，输出 ∈ {0, ⅓, ⅔, 1}，边缘用 `fwidth` 抗锯齿。曲线与文档不同，阶数一致。
- 高光用 Blinn-Phong 高次幂代替 GGX。
- 55° 排线：`cos(55°)·x − sin(55°)·y`，频率 90/单位（文档 80），`fwidth` 抗锯齿；只在 `shadowAttenuation` 低区叠加。**必须用 `#if LOD >= 600` 包住**，LOD 200 不编译（否则低档白耗性能）。
- 阴影染色：`1 − smoothstep(0, 0.18, |shadow − 0.5|)` 带；距离淡出改为阴影贴图边缘淡出（未按 34~36 m）。
- Hero Light 半径 45 m（D6）。Overcharge / 遮挡镂空 / `_envBlackOut` 未实现（遮挡用相机碰撞拉近代替）。
- 排线锚点用片元 NDC 与实例中心 NDC 的相对坐标，中心 NDC 从顶点着色器 `clip.xy / clip.w` 传入。

#### 3.2 `CustomLighting.hlsl` 中的 `EnvStylizePBR`
- 使用 `MoblieGGXBased`（`NdotL = smoothstep(0.00, 0.01, NdotL)` 硬明暗交界 + 移动端优化 GGX 高光）与 `MoblieGGXLite`（附加光 `smoothstep(0.4, 0.6, NdotL)` 卡通硬光斑）。
- 通过材质宏 `_IFHIGHLIGHT_OFF`、`_IFENVTEX_OFF`、`_IFTERRIAN_ON`、`_MLMODE_OFF` 灵活裁剪高光、环境图、地形法线与多光源开销。

【移植注】WebGL2 版**未实现**该光照库，用上条自写色阶函数。

---

### 4. 角色着色与描边体系

核心文件：
- `Client/Assets/Game/AssetSource/ArtRaw/Shader/Character/characterStylized.shader`（及变体：`cyberFade`、`frozen`、`overheat`、`gradientMapped`、`ghost`、`spawn`、`CharacterBlocked`）
- `Client/Assets/Game/AssetSource/ArtRaw/Shader/Character/characterOutline.shader`
- `Client/Assets/Game/Script/ShaderScripts/CharacterLightStatic.cs`

关键设计：
1. **角色独立主光（`CharacterLightStatic`）**：
   - 每帧写入全局 `_characterLightDirection`、`_characterLightIntensity`、`_characterShadowStrength`，将角色打光与场景主光解耦，确保角色在任意场景光照角度下都保持清晰立体感。
2. **模板标记（`Stencil Ref 80`）**：
   - `characterStylized.shader` 的 `Forward` 与 `Outline` Pass 均写入 `Stencil { Ref 80, Comp Always, Pass Replace }`，供后续特效、遮挡或后处理区分角色区域。
3. **双通道描边机制**：
   - **几何背面外扩描边**：`characterStylized.shader` 内置 `Tags { "LightMode"="Outline" }` Pass（支持 `_outlineMultiplier`、`_outLineColor` 与顶点色控制线宽 `_VertColorOutline`），由 `CustomForwardRendererData` 中的 `CharacterOutline` RenderObjects Feature 在 `Event: 450`（`BeforeRenderingTransparents`）针对 `Player | Enemy | Interactable` 层统一触发绘制。
   - **全屏深度/法线边缘检测描边**：由 `SCPE EdgeDetectionRenderer`（见 `pipeline-and-quality.md`）提供全场景风格化细线勾边（带 `15m ~ 48m` 距离淡出）。
4. **角色战斗视觉状态**：内置金属菲涅尔（`_MetalFresnelColor`）、受击闪白/闪红（`_flash` / `_FlashRed`）、出生闪烁（`_spawnFlash`）、溶解（`_dissolveValue` / `_edgeColor1`）与闪避残影/顶点偏移（`_DodgeStrength` / `_vertOffset`）。

【移植注】WebGL2 版：双通道描边（背面外扩 `Cull Front` + Sobel 边缘检测）、金属菲涅耳、受击闪白/闪红已实现；角色独立主光、`Stencil Ref 80`、出生闪烁、溶解、闪避残影**未实现**。注意顶点色 alpha 通道复用为自发光掩码（导航灯）。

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

## 已验证的关键代码

以下片段均来自通过「校验步骤」全部自检的实现。矩阵为 WebGL 列主序 `m[col*4+row]`。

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

### 自动自检（游戏内 F4，玻璃与角色 12 项，约 0.2 秒）

本 skill 只负责玻璃、冰面、风格化 PBR 与角色着色，自检项只覆盖这部分；水面与反射见 `reflection-water-ocean`，管线与画质见 `urp-pipeline-post-quality`。判据都可用像素读回、GL 状态捕获或 uniform 查询得到，不需要人工看图。

| ID | 校验内容 | 判据（实测） | 文档条目 |
| :-- | :-- | :-- | :-- |
| C1 | 玻璃混合状态 | Blend SrcAlpha OneMinusSrcAlpha、ZWrite Off、Cull Back 均已设置；深度测试仍未关闭 | 3-1 |
| C2 | 屏幕空间折射 | 玻璃后方目标与其在 `_CameraOpaqueTexture` 中的采样坐标不一致，偏移随法线变化 | 3-1 |
| C3 | 菲涅耳 pow(2) | 视线越掠射，菲涅耳项越接近 1；正对时接近 0；中间角度落在 (0,1) | 3-1 |
| C4 | 光滑度重映射 + 掠射更清晰 | 同一粗糙度下掠射角反射占比高于正视，且不超过设定上限 | 3-1 |
| C5 | 盒投影被玻璃共享 | 玻璃材质读取到 4 个盒投影 uniform，探针处反射方向与盒内位置一致 | 1-3, 3-1 |
| C6 | 4 阶色阶量化 | 输出亮度只落在 4 个台阶上；相邻像素亮度差为 0 或恰好一个台阶 | 3-2 |
| C7 | 55° 屏幕空间排线 | 排线方向与屏幕 55° 一致（±2°）；换分辨率后排线间距随屏幕比例缩放而非固定像素 | 3-2 |
| C8 | 阴影边缘染色 | 阴影侧像素色相相对受光侧偏移，偏移方向取自配置色而不是简单乘暗 | 3-2 |
| C9 | Hero Light | 强光区半径内亮度提升；离开半径后回到基线 | 3-2 |
| C10 | 附加光 8 盏上限 | `uLightCount ≤ 8`；第 9 盏不影响着色结果 | 3-3.1 |
| C11 | 双通道描边 | 外扩描边与内部描边两遍都在绘制；描边宽度随距离缩放，不会在远处消失或糊成一片 | 3-4 |
| C12 | 受击闪白闪红 | 受击瞬间输出色向白色与红色各插值一次；结束后回到原色，不残留 | 3-4 |

### 反向测试（证明自检有效，每次改自检后必跑）

| 故意破坏 | 预期 |
| :-- | :-- |
| 关掉菲涅耳，固定 0.5 | C3 失败：掠射与正视的菲涅耳项相同 |
| 色阶由 4 阶改成连续渐变 | C6 失败：输出亮度出现台阶之外的值 |
| 排线角度 55° 改成 45° | C7 失败：方向偏差超过 ±2° |
| 描边宽度改成固定像素 | C11 失败：远处描边不随距离缩放 |
| 受击闪白后不恢复 | C12 失败：结束后输出色未回到原色 |
| 恢复 | 12/12 |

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

### 第 3 部分：玻璃、风格化 PBR 与角色（34 项：✅14 ◐8 ✗12 —0）

| # | 文档条目 | 状态 | 说明 |
| :-- | :-- | :--: | :-- |
| 69 | 玻璃 _CameraOpaqueTexture 屏幕空间折射 | ✅ | C2 |
| 70 | 玻璃 Queue Transparent+70 | ◐ | D7 |
| 71 | Blend SrcAlpha OneMinusSrcAlpha / ZWrite Off / Cull Back | ✅ | C1 |
| 72 | 法线贴图折射扭曲 | ◐ | 程序噪声法线 |
| 73 | 菲涅耳 pow(2) | ✅ | |
| 74 | 光滑度重映射 + 掠射更清晰 | ✅ | C3 |
| 75 | sfLocalReflection 盒投影 | ✅ | |
| 76 | o_alpha 合成 + 上下限 | ✅ | |
| 77 | 顶点色控制边框 | ✅ | |
| 78 | 最多 8 盏附加光 | ✗ | 玻璃着色器未循环附加光 |
| 79 | _GlobalTint / _GlobalDesaturate / _playerCentric + 覆盖 | ◐ | 仅后处理级去色 |
| 80 | stylizedGlass_PC（One Zero / ZWrite On / alpha test） | ✗ | |
| 81 | 4×4 Bayer 遮挡镂空 | ✗ | |
| 82 | 双法线磨砂折射 / CoverTex | ✗ | |
| 83 | 冰面 Dithered Triplanar | ✗ | 无冰面 |
| 84 | 冰面视差 / 双层菲涅耳发光 | ✗ | |
| 85 | 4 阶色阶化漫反射 | ◐ | D10 |
| 86 | GGX 主光高光 | ◐ | Blinn-Phong 代替 |
| 87 | 附加光 | ✅ | |
| 88 | 盒投影环境反射 | ✅ | |
| 89 | 55° 屏幕空间排线（80/unit，fwidth） | ✅ | C5 |
| 90 | 阴影边缘染色 | ✅ | |
| 91 | 阴影距离淡出 34~36 m | ✗ | 改为阴影贴图边缘淡出 |
| 92 | Hero Light | ◐ | D6 |
| 93 | Overcharge 脉冲 | ✗ | |
| 94 | 遮挡角色 Dither 镂空 | ◐ | D11 |
| 95 | _GlobalTint / _GlobalDesaturate / _playerCentric / _envBlackOut | ◐ | 同 62 |
| 96 | EnvStylizePBR / MoblieGGXBased / MoblieGGXLite | ✗ | |
| 97 | CharacterLightStatic 独立主光 | ✗ | |
| 98 | 角色 Stencil Ref 80 | ✗ | |
| 99 | 双通道描边（背面外扩 + 边缘检测） | ✅ | C6/B5 |
| 100 | 金属菲涅耳 | ✅ | |
| 101 | 受击闪白 / 闪红 | ✅ | C7 |
| 102 | 出生闪烁 / 溶解 / 闪避残影 | ✗ | |

**合计 102 项：✅49（48.0%）　◐26（25.5%）　✗23（22.5%）　—4（3.9%）**

#### 建议补的未实现项（成本低、有画面收益）
- #78 玻璃着色器加附加光（火光照亮窗格）
- #91 阴影 34~36 m 距离淡出
- #62/#95 `_GlobalTint` 全局偏色
- #59 画质逐项开关面板

**合计 102 项：✅49（48.0%）　◐26（25.5%）　✗23（22.5%）　—4（3.9%）**

---

## 交付物
- 可运行的代码（单文件项目为一个 `index.html`，无外部资源）。
- 游戏内自检（本项目为 F4，`__game.selfTest()` 返回 JSON），交付前全部通过，并附反向测试结果。
- 人工校验记录与完全度对照表（✅ 完全 / ◐ 部分或有改动 / ✗ 未实现 / — 不适用），未实现项写入交付说明。
