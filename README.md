# Icon Front（SVG → Iconfont）

本地可视化工具：上传 SVG，按**项目**缓存管理，一键转成接近阿里 [iconfont](https://www.iconfont.cn/) 下载包结构的字体资源，方便 Web / 微信小程序引用。

核心转换依赖开源库 **[svgtofont](https://github.com/jaywcjlove/svgtofont)**。

## 能做什么

- 多项目管理：每个项目对应 `projects/{项目名}/`，SVG 可反复追加、合并成一套字体
- 上传前处理：描边自动轮廓化、可选去色 / 改色，避免转字体后变空白或实心块
- 一键转换：生成 `ttf / woff / woff2`、CSS、Symbol JS、JSON、预览页
- 小程序友好：额外产出 `iconfont.wxss`（字体 base64 内联，规避本地路径限制）

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | Vue 3 + Vite（`index.vue`） |
| 后端 | Express（`server.mjs`，默认端口 `3002`） |
| 转换 | `svgtofont` |
| 描边修复 | `oslllo-svg-fixer` |
| 打包 | `archiver`（ZIP）+ `iconfont-package.mjs`（整理成 iconfont 风格产物） |

## 架构示意

```
浏览器 (Vite :5173)
    │  /api 代理
    ▼
Express (server.mjs :3002)
    │
    ├─ 项目 CRUD / SVG 上传 / 改色 / 轮廓化
    ├─ 转换前校验（空 path、非法 SVG）
    ├─ svgtofont(src → dist)          ← 核心
    ├─ buildIconfontLikePackage()     ← 仿 iconfont 包结构
    └─ ZIP 下载 + 同步到 projects/*/dist/
```

## 实现要点

### 1. 项目化缓存

图标不是一次性上传即丢，而是落盘到：

```text
projects/
  {项目名}/
    meta.json      # 字体名、class 前缀等
    svg/           # 参与转换的 SVG（处理后）
    svg-raw/       # 轮廓化前的原始备份
    dist/          # 最近一次转换产物
```

同一项目再次上传会**合并**进同一套字体，适合小程序 / H5 持续加图标。

### 2. SVG 预处理（转字体前）

字体只能可靠表达**单色填充路径**。上传或批量修复时会：

1. 检测描边（`stroke` / `stroke-width`）→ 用 `oslllo-svg-fixer` 轮廓化为填充
2. 修复失败时，对简单直线描边做几何展开兜底
3. 可选 `strip` 去色为 `currentColor`，便于 CSS / 小程序改色
4. 多色 / 渐变会提示：Font Class 仍可能单色显示

转换前还会校验：无效 SVG、无可见几何 → **阻断**；仅含描边/多色 → **警告**。

### 3. 核心：调用 svgtofont

`POST /api/projects/:id/convert` 的主流程：

1. 把项目 `svg/` 拷到临时目录
2. 调用 `svgtofont`：

```js
await svgtofont({
  src: svgDir,
  dist: fontDir,
  fontName: meta.fontName,       // 如 iconfont
  classNamePrefix: meta.classPrefix, // 如 icon
  startUnicode: 0xe600,
  multicolor: false,             // 1 SVG = 1 Unicode
  svgicons2svgfont: {
    fontHeight: 1000,
    normalize: true,
  },
  // ...
});
```

3. `iconfont-package.mjs` 把原始产物整理成接近阿里下载包：
   - `demo_index.html` / `demo.css` — 预览
   - `iconfont.css` — Web Font Class
   - `iconfont.wxss` — 小程序（字体内联）
   - `iconfont.js` — Symbol
   - `iconfont.json` — 元数据
   - `iconfont.ttf` / `.woff` / `.woff2`
4. 打成 ZIP 返回下载，并同步到 `projects/{id}/dist/`

### 4. 前端交互

`index.vue` 提供：新建/切换项目、拖拽上传、预览、改色、清空/删除、一键「转换并下载」。开发时 Vite 把 `/api` 代理到 `3002`。

## 快速开始

```bash
npm install
npm run dev
```

- 前端：http://127.0.0.1:5173  
- API：http://127.0.0.1:3002  

`npm run dev` 会同时启动 Express 与 Vite（先等服务就绪再开前端）。

仅启动某一端：

```bash
npm run server   # 后端
npm run client   # 前端
```

## 小程序使用（产物侧）

1. 拷贝 `iconfont.wxss` 到小程序静态目录（字体已内联，一般不必再引本地 ttf）
2. 在 `app.wxss`：

```css
@import "/static/font/iconfont.wxss";
```

3. 页面：

```html
<text class="iconfont icon-xxx"></text>
```

> 小程序 WXSS 禁止用本地路径加载字体（`do-not-use-local-path`），因此本工具生成的 wxss 使用 base64 / 约定方式规避。

## 目录说明

```text
├── index.vue / index.html   # 前端页面入口
├── server.mjs               # Express API + 转换流程
├── iconfont-package.mjs     # svgtofont 产物 → iconfont 风格包
├── vite.config.js
├── scripts/                 # 等待服务、端口清理等辅助脚本
├── projects/                # 本地项目缓存（一般不入库）
└── .tmp/                    # 转换临时目录
```

## 依赖说明

- **svgtofont**：SVG → 字体与基础 CSS 的核心引擎  
- **oslllo-svg-fixer**：描边 SVG 转填充，解决「转出来空白/糊成一团」  
- **archiver**：ZIP 下载包  

## License

Private / 内部使用。
