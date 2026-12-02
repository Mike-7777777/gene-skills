---
name: reflection-water-ocean
description: "三套反射机制（实时平面反射+可分离高斯模糊、盒投影 Cubemap 局部反射、逐物体几何翻转反射）与水面/海洋着色器（三档 LOD、深度渐变、泡沫、焦散）及地面水洼倒影，含 Unity URP 原文、WebGL2 移植映射、已验证代码、踩坑记录与校验步骤。Use whenever building or debugging water, ocean, sea, reflections, mirrors, cubemap probes, oblique frustum clipping, wet ground or puddles in Unity URP or WebGL2 — even if the user only says 水面、海水、倒影、反射、湿地面."
---

# 反射系统、水面与海洋渲染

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

本 skill 聚焦：平面反射 / 盒投影 / 逐物体翻转反射 / 海洋着色器 / 地面水洼。


---

## 原文与移植注

### 1. 三套反射机制对比

项目中同时存在三套互补的反射方案，分别面向不同性能预算与视觉需求：

| 机制 | 核心实现 | 输出/采样方式 | 典型适用场景 | 性能开销 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 全局实时平面反射** | `PlanarReflection.cs` + `CustomForwardRendererData_reflection.asset` | 渲染整张屏幕空间反射 RT → 全局 `_ReflectionTex` | 写实/风格化水面（`oceanShader`）、大面积光滑地板（`planarReflection`、`cyberFloor`）、雨后水洼（`waterBlend`） | 高（每帧额外 1 次场景 Pass + 可选高斯模糊；低画质 `<=0` 自动关闭） |
| **2. 盒投影局部 Cubemap 反射** | `GlobalShaderSettings.cs` + `sfLocalReflection.asset` | `GlossyEnvironmentReflection`（视差校正反射向量采样 `unity_SpecCube0`） | 玻璃（`stylizedGlass`/`_PC`）、海洋（`oceanPC`）、全场景金属/光滑物体及平面反射的兜底回退 | 低（仅片元内少量向量运算 + 1 次 Cubemap 采样） |
| **3. 逐物体几何翻转反射** | `PerObjReflectionPass.cs` + `ReflectionPass.shader` | 在反射相机 Renderer 中按 RenderingLayer 8 额外绘制翻转网格 | 特定需要逐物体控制高度衰减倒影的对象（当前主 Renderer 关闭，仅在反射 Renderer 中启用） | 中低（按需逐物体重绘几何体） |

【移植注】WebGL2 版三套全部实现。第 3 套放在**主相机**而非反射相机（见「设计改动与理由」 D1）。

---

### 2. 实时平面反射（`PlanarReflection`）完整流水线

源码：`Client/Assets/Game/Script/ShaderScripts/PlanarReflection.cs`

#### 2.1 触发条件与动态平面跟踪
- 通过 `RenderPipelineManager.beginCameraRendering += BeginCameraRendering` 挂载到 URP 相机渲染前回调。
- **跳过条件**：
  - `QualitySettingManager.GetQualityLevel() <= 0`（最低画质置空 `_ReflectionTex` 并直接返回）。
  - `UniversalRenderPipeline.reflectionPass == true`（防止反射相机再次触发自身造成死循环）。
  - 仅响应 `camera == MainCamera.main`（跳过 UI 相机、辅助相机与未激活的 SceneCamera）。
- **动态对齐玩家地面高度 (`followOwnerActor`)**：在 `Update()` 中，利用 `NavMesh.SamplePosition(ownerPos, out hit, 20, WalkableAreaMask)` 将反射平面对象的 `transform.position.y` 实时贴合到玩家脚下可行走高度，解决多层地形/高低台面共享同一全局平面反射的问题。

【移植注】对应实现：每帧 `renderFrame()` 中先于主通道调用 `renderReflection()`；低档 `TIERS[0].refl=false` 时 RT 置空；防递归用 `REFL_PASS=1` 着色器变体 + 反射通道不绘制水面；单相机无需过滤。全局水平面（`CITY.planeY`）场景不需要 `followOwnerActor`。

#### 2.2 反射相机配置与矩阵推导
1. **相机初始化（`CreateMirrorObjects`）**：
   - 创建隐藏临时相机 `Constant.ReflectionCamera`，禁用 `enabled`、`allowHDR`、`allowMSAA`、`useOcclusionCulling`。
   - 通过 `go.AddComponent<UniversalAdditionalCameraData>().SetRenderer(1)` 指定使用精简渲染器 `CustomForwardRendererData_reflection.asset`。
2. **反射平面与镜像矩阵**：
   - 法线固定为世界向上 `Vector3.up`，平面方程 `d = -dot(normal, pos) - m_ClipPlaneOffset`（默认偏移 `0.002f`）。
   - `CalculateReflectionMatrix` 构建 Householder 镜像矩阵 $M_{\text{refl}} = I - 2\mathbf{n}\mathbf{n}^T$，设置 `reflectionCamera.worldToCameraMatrix = camera.worldToCameraMatrix * reflection`。
3. **斜截头体近平面裁剪（Oblique Frustum Clipping）**：
   - `CameraSpacePlane` 将反射平面变换到反射相机空间，调用 `camera.CalculateObliqueMatrix(clipPlane)` 修改投影矩阵第三行，使近裁剪面与反射平面重合，**零额外 Shader 指令剔除平面下方穿帮物体**。
4. **剔除与渲染**：
   - `cullingMask = ~(1 << 4) & m_ReflectLayers.value`：强制剔除 Layer 4 (`Water`) 防止水面自反射。
   - 若 `m_DisablePixelLights` 为真，临时将 `QualitySettings.pixelLightCount` 设为 0。
   - 由于镜像变换翻转了三角形手性，设置 `GL.invertCulling = true` 及本地 URP 扩展的 `UniversalRenderPipeline.invertCulling`、`UniversalRenderPipeline.reflectionPass = true`，调用 `UniversalRenderPipeline.RenderSingleCamera(context, reflectionCamera)` 完成渲染后立即还原状态。

【移植注】WebGL2 等价实现与两个易错点：
- 镜像：`S = translate(0, planeY, 0) · diag(1, −1, 1) · translate(0, −planeY, 0)`，即 `y' = 2·planeY − y`；`view_refl = view_main · S`，相机位置 `eye' = (x, 2·planeY − y, z)`。着色器里的 `uCamPos` 必须传**镜像后的相机位置**（雾、高光、菲涅耳才正确）。
- 斜裁剪（Lengyel）：平面用**逆视图矩阵的转置**变换到相机空间 `n_cam = (V⁻¹)ᵀ · n_world`；`q = P⁻¹·(sign(nx), sign(ny), 1, 1)`；`k = 2 / (n·q)`；投影矩阵第三行改为 `row2' = k·n − row3`。
- **裁剪平面方向**：镜像相机在水下**仰视真实场景**，要保留的是水面**以上**（建筑、天空），裁掉水下（海床、墙）。平面法线朝**上**：`(0, 1, 0, −planeY)`。方向反了会出现"倒影里只有码头墙、没有楼"。
- 绕序：`gl.frontFace(gl.CW)` 绘制，之后恢复 `CCW`。
- 剔除水面：反射通道不绘制海洋网格即可。

#### 2.3 可分离高斯模糊与全局输出
- RT 格式：`GraphicsFormat.R8G8B8A8_SRGB`，24-bit 深度；常见场景配置为 `m_ReflectionTexSize = 1024`。
- 当 `m_BlurNum > 0`（0~4 次迭代）时，调用 `Hidden/GaussianBlur`（`Client/Assets/Game/AssetSource/ArtRaw/Shader/GaussianBlur.shader` Pass 0）：
  - 使用线性采样优化的 **9-tap 可分离高斯核**（中心权重 `0.227027`，偏移 `±1.384615` 权重 `0.316216`，偏移 `±3.230769` 权重 `0.070270`）。
  - 每次迭代做一次水平（`(_BlurOffset, 0)`）和一次垂直（`(0, _BlurOffset)`）Ping-Pong `Graphics.Blit`，配合 `DiscardContents()` 减少带宽。
- 最终 `Shader.SetGlobalTexture("_ReflectionTex", m_ReflectionTexture)` 暴露给所有着色器。

【移植注】
- 权重必须逐个核对：用**单像素冲激**测响应，离中心 0/±1/±2/±3/±4 处应得 `0.227027 / 0.194594 / 0.121622 / 0.054054 / 0.016216`（即线性采样 5-tap 展开成 9-tap 的结果），二维总能量 = 1。
- Ping-Pong 用两张 RT（`reflA/reflB`），`uDir = (1/w, 0)` 与 `(0, 1/h)`。
- 全局输出：固定纹理单元 5，所有着色器声明 `uniform sampler2D uReflectionTex`。
- 【修订】WebGL2 版 RT 用 `RGBA16F`（保留水面上的太阳高光），尺寸按档位 512/1024/1024/2048。

---

### 3. 盒投影局部反射（`sfLocalReflection`）

源码：`Client/Assets/Game/AssetSource/ArtRaw/Shader/ShaderFunctions/sfLocalReflection.asset` & `Client/Assets/Game/Script/ShaderScripts/GlobalShaderSettings.cs`

当室内或特定区域需要空间感更强的静态反射而不想付出实时相机开销时，由 `GlobalShaderSettings` 注入 4 个全局参数：
- `_useBoxProjection`（0/1 开关）
- `_BBoxMin`（`ReflectionAnchorMin.transform.position`）
- `_BBoxMax`（`ReflectionAnchorMax.transform.position`）
- `_EnviCubeMapPos`（`ReflectionProbeObject.transform.position`）

片元内的射线-AABB 求交校正公式：
```hlsl
float3 reflDirWS = reflect(-worldViewDir, worldNormal);
float3 invRefl = 1.0 / reflDirWS;
float3 intersectMax = invRefl * (_BBoxMax - WorldPosition);
float3 intersectMin = invRefl * (_BBoxMin - WorldPosition);
float3 largestParams = max(intersectMax, intersectMin);
float dist = min(min(largestParams.x, largestParams.y), largestParams.z);
float3 boxProjDir = (WorldPosition + reflDirWS * dist) - _EnviCubeMapPos;
float3 finalDir = lerp(reflDirWS, boxProjDir, _useBoxProjection);
float3 envSpec = GlossyEnvironmentReflection(finalDir, perceptualRoughness, 1.0);
```
该节点被玻璃、海洋 PC、几乎所有 `EnvStylizedFullColor*` 场景 Shader 共享复用。

【移植注】
- 4 个参数对应 `uUseBoxProj / uBBoxMin / uBBoxMax / uProbePos`，由 `setSceneUniforms()` 统一下发给所有场景程序。
- `GlossyEnvironmentReflection` 对应 `textureLod(uEnvCube, dir, roughness * 6.0)`；Cubemap 在启动时从探针位置渲染 6 面 128px 并 `generateMipmap`。
- 两个 Cubemap 坑：① 渲染期间着色器会采样正在写入的 Cubemap（反馈回路）→ 先绑定黑色占位 Cubemap；② 6 个面的视图矩阵必须按 GL 立方图约定**手工构造**（每面 `[right, up, forward]`，基图为左手系），绘制时翻转绕序。用 `lookAt` 朝向约定是错的。
- `t <= 0` 时（交点在射线反方向）直接返回原方向，避免 `normalize` 出 NaN。

---

### 4. 逐物体几何翻转反射（`PerObjReflectionPass` + `ReflectionPass.shader`）

源码：
- `Client/Assets/Game/Script/ShaderScripts/PerObjReflectionPass.cs`
- `Client/Assets/Game/AssetSource/ArtRaw/Shader/ReflectionPass.shader`

实现原理：
- `PerObjReflectionPass` 在 `RenderPassEvent.BeforeRenderingTransparents - 2` 执行，通过 `FilteringSettings` 仅匹配 `renderingLayerMask = 1 << 8`（`k_PerObjectReflectionLayerIndex = 8`）的渲染器。
- 依次按 ShaderPass 顺序绘制 `LightMode = "ReflectionDepth"` 和 `LightMode = "Reflection"`：
  1. **顶点镜像**：基于全局 `_ShadowPlane.a`（`_ReflectPos = _ShadowPlane.a * 2`），将世界坐标垂直翻转 `positionWS.y = _ReflectPos - positionWS.y;` 并设置 `Cull Front`。
  2. **去自重叠技巧**：`ReflectionDepth` Pass 仅写深度（`ColorMask 0, ZTest LEqual`），随后 `Reflection` Pass 使用 `ZTest Equal` + `Blend SrcAlpha One` 渲染贴图与高度渐变衰减（`falloff = abs((positionWS.y - _ReflectPos * 0.5) / _ReflectFalloff)`），防止半透明倒影在模型自身前后片面间重复叠加发亮。
- 现状：`CustomForwardRendererData.asset` 中 `m_Active: 0`，仅在 `CustomForwardRendererData_reflection.asset` 中 `m_Active: 1`。

【移植注】WebGL2 等价实现：
- 时机：海洋之后、玻璃之前（`renderPerObj()`）；对象：仅 Player/Enemy 战机。
- 顶点镜像用 `uMirror` + `uPlaneY` 在顶点着色器翻转 y；`Cull Front` 用 `gl.frontFace(CW)` 实现。
- 深度预通道：先渲染到**独立的 DEPTH_COMPONENT32F 目标**（`ColorMask false`）。注意预通道期间该纹理是深度附件，**必须从采样单元解绑**，否则反馈回路报 `INVALID_OPERATION`。
- `ZTest Equal` 用片元比较实现：`abs(texture(uPreDepth, uv).r − gl_FragCoord.z) > 1e-5` 则 `discard`；颜色通道关闭深度测试（`ZTest Always`），由模板测试限制在水面像素。
- 混合 `gl.blendFunc(SRC_ALPHA, ONE)`；高度衰减 `saturate(1 − |原始y − planeY| / uReflectFalloff)`，再乘菲涅耳与距离衰减。
- **离开该 pass 时必须恢复透明通道状态**（混合开、`depthMask=false`），否则其后的玻璃/粒子会变成不透明且写深度。
- 【修订】放在主相机而非反射相机：见 D1。

---

### 5. 水面与海洋着色器详解

#### 5.1 通用水面：`env/extra/oceanShader`
源码：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvExtra/ocean/oceanShader.shader`
- **队列**：`Queue="Transparent+80"`，使用 `CustomLighting.hlsl` 中的 `EnvStylizePBR` 模板。
- **多档 LOD 降级**：
  - **LOD 2000（高/极高）**：
    - 采样 `_CameraOpaqueTexture`（水底背景）和 `_CameraDepthTexture`，计算线性深度差 `distanceDepth = abs(sceneEyeDepth - surfaceEyeDepth) / _depth`。
    - 用归一化深度采样 1D 渐变图 `_gradient`，叠加上随全局 `WindDirection` 和 `_CustomLocalTime` 滚动的主纹 `_MainTex`（R/G 通道解包水面法线，B 通道驱动波浪色与岸边泡沫，A 通道配合顶点色 A 控制手工泡沫区）。
    - 按 `_clarity` 与 `_seethrough` 在水底折射色和水体颜色之间插值；岸边浅水处用 Overlay + `1 - step(0.5, ...)` 做风格化硬边缘泡沫。
    - **双重反射**：先算环境 Cubemap 菲涅耳反射（`pow(1 - NdotV, 2)` × `_reflectiontint`，与水面色取 `max`）；经过 `EnvStylizePBR` 后，在 `#ifdef _REFLECTION_ON` 下用法线 XZ 偏移屏幕投影 UV（`scUV.xy += inputData.normalWS.xz * 0.04`）采样全局 `_ReflectionTex`，按 `color.rgb += reflec.rgb * Reflection * 2` 叠加实时倒影（强度由 `_PlanarRefelctionColor.r` 控制）。
  - **LOD 600 / LOD 400（中/低配）**：
    - LOD 400 彻底移除 `_CameraOpaqueTexture` 和 `_CameraDepthTexture` 采样，固定深度 `1.0` 查 `_gradient`，关闭 Cubemap 反射与阴影混合，改用 `_midlowopacity` 做普通 Alpha 混合（仍受 `_REFLECTION_ON` 开关控制）。

【移植注】
- 用 `#define OCEAN_LOD` 编译三个程序变体，按画质档位选择；LOD 400 **不得**保留深度采样（用 `#if OCEAN_LOD >= 600` 包住深度读取，否则 `dd/dn` 仍会引用深度图）。
- 三色渐变（青 → 中蓝 → 深蓝）用 `smoothstep` 混合代替 1D 渐变图。
- 【修订】三点改动见 D3–D5：泡沫改细窄软边带；平面反射用 `max()` + 菲涅耳混合代替加色；法线偏移用低频波法线 0.035。
- **网格绕序必须朝上**：径向网格索引 `(a,c,b)` 会因法线朝下被背面剔除整体剔除——"水面"看起来存在其实是海床。正确为 `(a,b,c),(a,c,d)`。
- **波峰不得高出陆地**：波幅 0.62 m 时水面必须在 y ≈ −1.2 以下，否则波峰处的海水会通过深度测试画到陆地上，并被判成岸线泡沫成为白斑。

#### 5.2 PC 高配海面：`env/extra/oceanPC` + `waterMask`
源码：
- `Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvExtra/ocean/oceanPC.shader`
- `Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvExtra/ocean/waterMask.shader`

核心特性：
1. **硬件细分曲面 + 顶点波浪**：开启 `#define TESSELLATION_ON` + `FixedTess(_TessValue)`，顶点阶段用 `_WaveOffset.r * _WaveNoise.r * _VertOffsetAmount` 沿世界 Y 轴起伏，随 `WindDirection` 推进。
2. **模板水体剔除（Stencil Mask）**：
   - `waterMask.shader`（Opaque, Queue Geometry）：`ColorMask 0, ZWrite Off`，写入 `Stencil { Ref 85, Comp Always, Pass Replace }`，挂在船体内部或地下建筑罩壳上。
   - `oceanPC.shader`（Transparent）：声明 `Stencil { Ref 85, Comp NotEqual }`，跳过被 Mask 覆盖的像素，避免海浪穿透室内。
3. **深度重建世界坐标焦散**：采样 `_CameraDepthTexture`，通过 `unity_CameraInvProjection` 与 `unity_CameraToWorld` 逆变换重建水底像素的真实世界坐标 `_reconstructedWorldPosition73`，与反主光方向叉积 `cross(reconstructedWS, -_MainLightPosition.xyz).xz` 投射动态 Voronoi 焦散，并随水深平滑衰减（`_CausticDistance`, `_CausticFade`）。
4. **深浅透射与泡沫**：水底 3D Simplex Noise 与水深梯度 Overlay 混合，插值 `_CameraOpaqueTexture * _ShallowColor` 与 `_DeepColor`；岸边浅水处用深度差叠 2D Simplex Noise 生成软泡沫，并与波峰 `_WaveOffset.g * _waveNoise` 合并。
5. **反射与边缘淡出**：用法线 `_WaveNormal` 算 `pow(1 - NdotV, 3)` 菲涅尔，采样盒投影校正后的 `GlossyEnvironmentReflection`（Smoothness 0.95）并叠加 `_FresnelColor`；最终 Alpha 由水深差 `_AlphaFadeMin` ~ `_AlphaFade` 控制岸边无缝软接触。

【移植注】WebGL2 无曲面细分，用相机居中的径向网格（近密远疏）+ 3 个方向的正弦顶点波；焦散用逆视图投影重建水底世界坐标后沿光方向投影；Ref 85 的用途见 D2。

---

### 6. 地面倒影与雨后水洼（`EnvStylizedFullColor` 反射变体）

源码目录：`Client/Assets/Game/AssetSource/ArtRaw/Shader/EnvStylizedFullColorSet/`
- `EnvStylizedFullColor_planarReflection.shader`（光滑金属/大理石地面）
- `EnvStylizedFullColor_waterBlend.shader`（地面积水/雨后水洼混合）
- `EnvStylizedFullColor_cyberFloor.shader`（赛博发光地板）

融合方式一致：
```hlsl
float4 boxProjEnvSpec = float4(metalReflScale * GlossyEnvironmentReflection(boxProjDir, 1.0 - smoothness, roughness), 0.0) * SpecularColor;
float4 planarRefl     = tex2D(_ReflectionTex, ase_screenPosNorm.xy) * reflectionMask * _ReflectionTint;
float4 IndirectSpecular = max(boxProjEnvSpec, planarRefl);
```
- 在 `planarReflection` 中，`reflectionMask` 由贴图通道经 `_reflectioncontrol.xy` 重映射得到。
- 在 `waterBlend` 中，`_blendControl`（水洼遮罩）同步将水洼区域的 Smoothness 推高到 `0.99`，并直接作为 `_ReflectionTex` 倒影权重。
- 采用 `max()` 而非 `add()` 合并平面反射与盒投影反射，既避免高光能量叠加过曝，又能在最低画质（`_ReflectionTex` 为黑/空）时自动无痕回退到盒投影 Cubemap 反射。
- 另有 `StylizedPBR_Main.shader`（自定义 HLSL 模板）：在 `#ifdef _REFLECTION_ON` 下同样采用 `scUV.xy += inputData.normalWS.xz * 0.04; tex2Dproj(_ReflectionTex, ...)` 叠加实时倒影。

【移植注】只实现了 `waterBlend`（水洼）：噪声遮罩 → Smoothness 0.99 → 作为平面反射权重；反射额外乘视角菲涅耳 `0.2 + 0.8·(1 − NdotV)³`，俯视时只是深色湿痕，掠射才亮。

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

### 自动自检（游戏内 F4，水与反射 24 项，约 0.3 秒）

本 skill 只负责反射、水面与海洋，自检项只覆盖这部分；管线与后处理见 `urp-pipeline-post-quality`，玻璃与角色见 `stylized-glass-pbr-character`。运行方式：任意界面按 F4；或控制台 `__game.selfTest()` 取 JSON，只看 A/B 两组。固定在"高"画质运行，结束后恢复原状态。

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

### 第 1 部分：反射系统、水面与海洋（31 项：✅17 ◐10 ✗2 —2）

| # | 文档条目 | 状态 | 说明 |
| :-- | :-- | :--: | :-- |
| 1 | 三套反射机制并存 | ✅ | |
| 2 | 平面反射触发/跳过：低画质关、防递归、仅主相机 | ✅ | |
| 3 | 平面反射动态贴合玩家地面高度 | — | 全局水平面无需贴合 |
| 4 | 反射相机配置（隐藏相机/HDR off/MSAA off/Renderer 1） | ◐ | 镜像视图矩阵代替相机；RT 用 RGBA16F |
| 5 | 镜像矩阵 worldToCameraMatrix × reflection | ✅ | |
| 6 | 斜截头体近平面裁剪 | ✅ | A2 |
| 7 | 剔除 Water 层 / pixelLightCount | ◐ | 反射通道不绘制水面；pixelLightCount 无对应 |
| 8 | invertCulling、reflectionPass 标志、RenderSingleCamera | ✅ | A3 |
| 9 | 可分离高斯模糊 9-tap + Ping-Pong | ✅ | A4 |
| 10 | RT 格式/尺寸（RGBA8 sRGB、1024） | ◐ | RGBA16F；512/1024/1024/2048 |
| 11 | SetGlobalTexture(_ReflectionTex) | ✅ | A12 |
| 12 | 盒投影 4 参数 + 射线-AABB 公式 | ✅ | A5 |
| 13 | 盒投影被玻璃/海洋/场景着色器共享 | ✅ | |
| 14 | 逐物体 Pass 时机 / RenderingLayer 8 | ◐ | 水面后、玻璃前；仅战机 |
| 15 | ReflectionDepth 预通道 + Reflection 通道 | ✅ | A6 |
| 16 | 顶点镜像 / Cull Front / ZTest Equal / Blend SrcAlpha One / 高度衰减 | ✅ | |
| 17 | 主渲染器关、反射渲染器开 | ◐ | D1 |
| 18 | 海洋 Queue Transparent+80 | ◐ | D7 |
| 19 | 海洋 LOD 2000/600/400 及各档裁剪 | ✅ | A9/A10 |
| 20 | 深度差 / 渐变 / 清澈度 / 折射 | ✅ | |
| 21 | 风格化硬边泡沫 | ◐ | D3 |
| 22 | Cubemap 菲涅耳反射 + max 合并 | ✅ | 指数 1.7 |
| 23 | 平面反射法线偏移 0.04、加色 ×2 | ◐ | D4/D5 |
| 24 | 海洋PC 硬件细分曲面 | ✗ | WebGL2 无曲面细分 |
| 25 | 模板水体剔除 waterMask Ref 85 | ◐ | D2 |
| 26 | 深度重建焦散 | ✅ | |
| 27 | 深浅透射 + 泡沫 + 菲涅耳 + 深度 Alpha 淡出 | ✅ | |
| 28 | 地面三变体 planarReflection / waterBlend / cyberFloor | ◐ | 仅 waterBlend |
| 29 | max() 合并平面与盒投影反射 | ✅ | |
| 30 | _reflectioncontrol.xy 重映射 | ✗ | 用噪声遮罩 |
| 31 | StylizedPBR_Main tex2Dproj | — | 无此着色器 |

**合计 102 项：✅49（48.0%）　◐26（25.5%）　✗23（22.5%）　—4（3.9%）**

---

## 交付物
- 可运行的代码（单文件项目为一个 `index.html`，无外部资源）。
- 游戏内自检（本项目为 F4，`__game.selfTest()` 返回 JSON），交付前全部通过，并附反向测试结果。
- 人工校验记录与完全度对照表（✅ 完全 / ◐ 部分或有改动 / ✗ 未实现 / — 不适用），未实现项写入交付说明。
