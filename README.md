# Comfy Studio

> 你的 ComfyUI，一面工作台 —— 零依赖的 ComfyUI 本地创作工坊：功能卡片 + 无限画布 + 显存弹性切换。

把 ComfyUI 的节点工作流包装成 **40+ 个开箱即用的创作功能**（文生图 / 图像编辑 / 虚拟试衣 / 超分 / 抠图 / 视频生成 / 语音 / 3D），并提供一个 **Figma 式无限画布**：拖节点、连线、点运行，结果直接长在节点上。

## ✨ 特性

- 🃏 **功能卡片工坊**：每个功能一张卡片，参数表单自动生成，收藏常用功能
- 🌌 **无限画布**：拖拽布局、节点连线传参（图片/视频/音频/文本端口）、拓扑排序一键「全部运行」、画布自动存档
- 🔍 **作品查看器**：全屏查看、滚轮放大看细节、A/B 滑动对比（画布还有专用「图片对比」节点）
- 🧠 **显存弹性切换**（可选）：与本地大模型（Strata）共享一张 4090——点运行时大模型自动让位显存，生成完一键收回
- 📜 **历史记录 & 画廊**：每次生成留档，可回填参数复现
- 🧹 零前端依赖：单 `server.js`（Node ≥ 21，原生 fetch/WS）+ 原生 JS 单页应用
- ✅ 自带 `selftest.js`：所有功能的 workflow 构建静态校验

## 🚀 快速开始

前置：本机已运行 [ComfyUI](https://github.com/comfyanonymous/ComfyUI)（含你自己的模型与自定义节点）。

```bash
# 直接跑
COMFY_URL=http://127.0.0.1:8188 PORT=3000 DATA_DIR=./data node server.js

# 或 Docker
docker build -t comfy-studio .
docker run -d -p 8199:3000 \
  -e COMFY_URL=http://host.docker.internal:8188 \
  -e DATA_DIR=/data \
  -v comfy-studio-data:/data \
  comfy-studio
```

打开 `http://localhost:8199` 即可。

## ⚙️ 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `COMFY_URL` | `http://comfyui:8188` | ComfyUI 服务地址 |
| `PORT` | `3000` | HTTP 端口 |
| `DATA_DIR` | `./data` | 画布/历史/收藏持久化目录 |
| `STRATA_URL` | *(空)* | 可选：Strata 大模型服务地址，开启显存弹性切换（需引擎 `vram_elastic`） |
| `STRATA_KEY` | *(空)* | Strata API Key |
| `STRATA_RESERVE_MIB` | `18000` | 让位时为 ComfyUI 预留的空闲显存 MiB |

## 🧪 自测

```bash
node selftest.js   # 遍历全部功能，构建 workflow 并校验接线，输出「全部通过」
```

## 🗂 结构

```
server.js        # 全部后端：静态服务 / 功能注册表 / workflow 构建 / 任务管道 / WS 进度
selftest.js      # workflow 构建静态校验
public/
  index.html     # 单页骨架
  app.js         # 卡片工坊 / 查看器 / 全屏查看器
  canvas.js      # 无限画布（节点图引擎）
  style.css
Dockerfile
```

## ⚠️ 说明

- 功能注册表（`FEATURES`）与 workflow 构建器（`BUILD`）与本机模型库绑定，按需增删改即可
- 仅适合本机 / 内网使用，未做鉴权
