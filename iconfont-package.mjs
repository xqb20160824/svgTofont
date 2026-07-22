import fs from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";

/**
 * 把 svgtofont 产物整理成接近阿里 iconfont 下载包的结构：
 * demo_index.html / demo.css / iconfont.css / iconfont.js / iconfont.json
 * + iconfont.ttf / .woff / .woff2
 */

/** 小程序 iconfont.wxss 固定引用的 OSS 字体地址（不含版本参数） */
export const WECHAT_FONT_OSS_URL =
  "https://pantum-print.oss-cn-shenzhen.aliyuncs.com/wechat-font/iconfont.ttf";

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** 版本号：本地时间精确到时分秒，如 20260721131542 */
export function fontVersionStamp(date = new Date()) {
  return (
    String(date.getFullYear()) +
    pad2(date.getMonth() + 1) +
    pad2(date.getDate()) +
    pad2(date.getHours()) +
    pad2(date.getMinutes()) +
    pad2(date.getSeconds())
  );
}

/** 带缓存破坏参数的 OSS 字体地址，每次生成写入新版本号 */
export function wechatFontOssUrl(version = fontVersionStamp()) {
  return `${WECHAT_FONT_OSS_URL}?v=${version}`;
}

function projectNumericId(projectId) {
  const hex = createHash("md5")
    .update(String(projectId))
    .digest("hex")
    .slice(0, 7);
  return String((parseInt(hex, 16) % 9000000) + 1000000);
}

export function parseGlyphsFromCss(cssText, classPrefix = "icon") {
  const escaped = classPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `\\.${escaped}-([\\w-]+)::?before\\s*\\{[^}]*content:\\s*"\\\\([0-9a-fA-F]+)"`,
    "gi",
  );
  const glyphs = [];
  let m;
  while ((m = re.exec(cssText))) {
    const fontClass = m[1];
    const unicode = m[2].toLowerCase();
    glyphs.push({
      font_class: fontClass,
      name: fontClass,
      unicode,
      unicode_decimal: parseInt(unicode, 16),
    });
  }
  return glyphs;
}

function buildIconfontCss({ fontName, classPrefix, glyphs, t }) {
  const lines = [
    "@font-face {",
    `  font-family: "${fontName}"; /* Project id local */`,
    `  src: url('${fontName}.woff2?t=${t}') format('woff2'),`,
    `       url('${fontName}.woff?t=${t}') format('woff'),`,
    `       url('${fontName}.ttf?t=${t}') format('truetype');`,
    "}",
    "",
    ".iconfont {",
    `  font-family: "${fontName}" !important;`,
    "  font-size: 16px;",
    "  font-style: normal;",
    "  -webkit-font-smoothing: antialiased;",
    "  -moz-osx-font-smoothing: grayscale;",
    "}",
    "",
  ];

  // 仅当自定义前缀且不等于 icon/iconfont 时，额外输出同名 base class
  // 注意：不要输出 .icon { font-family... }，会和 Symbol 的 .icon 冲突
  if (classPrefix && classPrefix !== "icon" && classPrefix !== "iconfont") {
    lines.push(`.${classPrefix} {`);
    lines.push(`  font-family: "${fontName}" !important;`);
    lines.push("  font-size: 16px;");
    lines.push("  font-style: normal;");
    lines.push("  -webkit-font-smoothing: antialiased;");
    lines.push("  -moz-osx-font-smoothing: grayscale;");
    lines.push("}");
    lines.push("");
  }

  for (const g of glyphs) {
    lines.push(`.${classPrefix}-${g.font_class}:before {`);
    lines.push(`  content: "\\${g.unicode}";`);
    lines.push("}");
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * 微信小程序专用 WXSS。
 * 默认使用 OSS 远程字体；也可通过 fontUrl / base64 覆盖。
 */
function buildIconfontWxss({
  fontName,
  classPrefix,
  glyphs,
  ttfBase64,
  fontUrl,
}) {
  const familyClass =
    classPrefix === "icon" || classPrefix === "iconfont"
      ? "iconfont"
      : classPrefix;

  let src;
  if (fontUrl) {
    src = `url("${fontUrl}") format("truetype")`;
  } else if (ttfBase64) {
    src = `url("data:font/truetype;charset=utf-8;base64,${ttfBase64}") format("truetype")`;
  } else {
    src = `url("${fontName}.ttf") format("truetype")`;
  }

  const tip = fontUrl
    ? "/* 小程序：OSS 远程字体 */"
    : ttfBase64
      ? "/* 小程序：字体已 base64 内联 */"
      : "/* 小程序：请配置 fontUrl 或使用 base64 */";

  const lines = [
    tip,
    '/* 例：@import "/static/font/iconfont.wxss"; */',
    '/* 使用：<text class="iconfont icon-plus"></text> */',
    "@font-face {",
    `  font-family: "${fontName}";`,
    `  src: ${src};`,
    "}",
    "",
    `.${familyClass} {`,
    `  font-family: "${fontName}" !important;`,
    "  font-size: 16px;",
    "  font-style: normal;",
    "  -webkit-font-smoothing: antialiased;",
    "}",
    "",
  ];

  if (
    classPrefix &&
    classPrefix !== familyClass &&
    classPrefix !== "icon" &&
    classPrefix !== "iconfont"
  ) {
    lines.push(`.${classPrefix} {`);
    lines.push(`  font-family: "${fontName}" !important;`);
    lines.push("  font-size: 16px;");
    lines.push("  font-style: normal;");
    lines.push("  -webkit-font-smoothing: antialiased;");
    lines.push("}");
    lines.push("");
  }

  for (const g of glyphs) {
    lines.push(`.${classPrefix}-${g.font_class}:before {`);
    lines.push(`  content: "\\${g.unicode}";`);
    lines.push("}");
    lines.push("");
  }
  return lines.join("\n");
}

function buildIconfontJson({ id, name, fontName, classPrefix, glyphs }) {
  return {
    id: String(id),
    name,
    font_family: fontName,
    css_prefix_text: `${classPrefix}-`,
    description: "",
    glyphs: glyphs.map((g, i) => ({
      icon_id: String(10000000 + i),
      name: g.name,
      font_class: g.font_class,
      unicode: g.unicode,
      unicode_decimal: g.unicode_decimal,
    })),
  };
}

function buildIconfontJs({ id, symbolSvg }) {
  let inner = String(symbolSvg)
    .replace(/<\?xml[\s\S]*?\?>/i, "")
    .replace(/<!DOCTYPE[\s\S]*?>/i, "")
    .trim();

  // 压成单行，去掉外层 display:none
  inner = inner
    .replace(/\sstyle="display:none;?"/i, "")
    .replace(/\sxmlns(:xlink)?="[^"]*"/g, "")
    .replace(/\swidth="0"/g, "")
    .replace(/\sheight="0"/g, "")
    .replace(/\n+/g, "")
    .replace(/\s{2,}/g, " ");

  // 保证是 <svg>...</svg>
  if (!inner.startsWith("<svg")) {
    inner = `<svg>${inner}</svg>`;
  }

  const escaped = inner.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

  return `window._iconfont_svg_string_${id}='${escaped}',(function(window){var svg;function insert(){if(svg)return;var div=document.createElement('div');div.innerHTML=window._iconfont_svg_string_${id};svg=div.getElementsByTagName('svg')[0];if(!svg)return;svg.setAttribute('aria-hidden','true');svg.style.position='absolute';svg.style.width=0;svg.style.height=0;svg.style.overflow='hidden';var first=document.body.firstChild;first?document.body.insertBefore(svg,first):document.body.appendChild(svg)}if(document.readyState==='complete'||document.readyState==='interactive'){setTimeout(insert,0)}else if(document.addEventListener){document.addEventListener('DOMContentLoaded',insert,false)}else{window.attachEvent('onload',insert)}})(window);`;
}

function buildDemoCss() {
  return `* { margin: 0; padding: 0; list-style: none; box-sizing: border-box; }
body { color: #333; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #fff; }
a { color: #333; text-decoration: none; }
.main { padding: 30px 40px 80px; max-width: 1100px; margin: 0 auto; }
.main .logo { margin-bottom: 24px; }
.main .logo h1 { font-size: 28px; font-weight: 700; }
.main .logo .sub { margin-top: 6px; color: #888; font-size: 13px; }

.nav-tabs { position: relative; margin-bottom: 20px; }
#tabs { border-bottom: 1px solid #eee; display: flex; gap: 0; }
#tabs li { cursor: pointer; width: 110px; height: 42px; line-height: 42px; text-align: center; font-size: 15px; border-bottom: 2px solid transparent; margin-bottom: -1px; color: #666; }
#tabs .active { border-bottom-color: #f00; color: #222; font-weight: 600; }
.tab-container .content { display: none; }
.tab-container .content.active { display: block; }

.icon_lists { overflow: hidden; }
.icon_lists li {
  float: left;
  width: 100px;
  margin: 0 20px 16px 0;
  text-align: center;
  list-style: none !important;
  background: #f7f8fa;
  border-radius: 4px;
  padding: 12px 8px 10px;
}
.icon_lists .icon {
  display: block;
  height: 100px;
  line-height: 100px;
  font-size: 42px;
  margin: 0 auto;
  color: #333;
  transition: font-size 0.2s ease;
}
.icon_lists .icon:hover { font-size: 70px; }
.icon_lists .svg-icon {
  width: 1em;
  height: 1em;
  vertical-align: -0.15em;
  fill: currentColor;
  overflow: hidden;
}
.icon_lists li .name,
.icon_lists li .code-name {
  color: #666;
  font-size: 12px;
  line-height: 1.4;
  word-break: break-all;
}
.icon_lists li .name { margin-top: 4px; }

.markdown { color: #666; font-size: 14px; line-height: 1.8; clear: both; padding-top: 24px; }
.markdown h2 { color: #404040; font-size: 20px; margin: 1.2em 0 0.6em; font-weight: 600; }
.markdown h3 { color: #404040; font-size: 15px; margin: 1.2em 0 0.5em; font-weight: 600; }
.markdown hr { height: 1px; border: 0; background: #e9e9e9; margin: 12px 0; }
.markdown p, .markdown ul { margin: 0.8em 0; }
.markdown ul > li { list-style: disc; margin-left: 22px; }
.markdown code { margin: 0 3px; padding: 0 5px; background: #eee; border-radius: 3px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.markdown pre {
  padding: 14px 16px;
  margin: 10px 0;
  border: solid 1px #e7e1cd;
  background: #fffdef;
  overflow: auto;
  border-radius: 4px;
}
.markdown pre code { background: transparent; padding: 0; margin: 0; }
.markdown blockquote {
  margin: 12px 0;
  padding: 8px 14px;
  border-left: 4px solid #eee;
  background: #fafafa;
}
`;
}

function buildDemoHtml({ projectName, fontName, classPrefix, glyphs, t }) {
  const familyClass = classPrefix === "icon" ? "iconfont" : classPrefix;

  const unicodeItems = glyphs
    .map(
      (g) => `            <li class="dib">
              <span class="icon ${familyClass}">&#x${g.unicode};</span>
              <div class="name">${escapeHtml(g.name)}</div>
              <div class="code-name">&amp;#x${g.unicode};</div>
            </li>`,
    )
    .join("\n");

  const classItems = glyphs
    .map(
      (g) => `          <li class="dib">
            <span class="icon ${familyClass} ${classPrefix}-${g.font_class}"></span>
            <div class="name">${escapeHtml(g.name)}</div>
            <div class="code-name">.${classPrefix}-${g.font_class}</div>
          </li>`,
    )
    .join("\n");

  const symbolItems = glyphs
    .map(
      (g) => `            <li class="dib">
                <svg class="icon svg-icon" aria-hidden="true">
                  <use xlink:href="#${classPrefix}-${g.font_class}"></use>
                </svg>
                <div class="name">${escapeHtml(g.name)}</div>
                <div class="code-name">#${classPrefix}-${g.font_class}</div>
            </li>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>${escapeHtml(fontName)} Demo</title>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <link rel="stylesheet" href="demo.css">
  <link rel="stylesheet" href="${fontName}.css">
  <script src="${fontName}.js"></script>
</head>
<body>
  <div class="main">
    <div class="logo">
      <h1>${escapeHtml(fontName)}</h1>
      <div class="sub">项目「${escapeHtml(projectName)}」· 共 ${glyphs.length} 个图标 · 本地 SVG → Font（仿 iconfont 包结构）</div>
    </div>
    <div class="nav-tabs">
      <ul id="tabs" class="dib-box">
        <li class="dib active" data-tab="0"><span>Unicode</span></li>
        <li class="dib" data-tab="1"><span>Font class</span></li>
        <li class="dib" data-tab="2"><span>Symbol</span></li>
      </ul>
    </div>
    <div class="tab-container">
      <div class="content unicode active">
          <ul class="icon_lists dib-box">
${unicodeItems}
          </ul>
          <div class="article markdown">
          <h2>Unicode 引用</h2>
          <hr>
          <p>Unicode 是字体在网页端最原始的应用方式，特点是：</p>
          <ul>
            <li>支持按字体的方式去动态调整图标大小、颜色等。</li>
            <li>默认情况下不支持多色，多色图标会自动去色。</li>
          </ul>
          <h3>第一步：拷贝项目下面生成的 @font-face</h3>
<pre><code>@font-face {
  font-family: '${fontName}';
  src: url('${fontName}.woff2?t=${t}') format('woff2'),
       url('${fontName}.woff?t=${t}') format('woff'),
       url('${fontName}.ttf?t=${t}') format('truetype');
}
</code></pre>
          <h3>第二步：定义使用样式</h3>
<pre><code>.${familyClass} {
  font-family: "${fontName}" !important;
  font-size: 16px;
  font-style: normal;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
</code></pre>
          <h3>第三步：挑选图标编码应用于页面</h3>
<pre><code>&lt;span class="${familyClass}"&gt;&amp;#x${glyphs[0]?.unicode || "e601"};&lt;/span&gt;
</code></pre>
          </div>
      </div>
      <div class="content font-class">
        <ul class="icon_lists dib-box">
${classItems}
        </ul>
        <div class="article markdown">
        <h2>font-class 引用</h2>
        <hr>
        <p>font-class 是 Unicode 的一种变种，语意更明确，书写更直观。</p>
        <h3>第一步：引入 CSS</h3>
<pre><code>&lt;link rel="stylesheet" href="./${fontName}.css"&gt;
</code></pre>
        <h3>第二步：使用类名</h3>
<pre><code>&lt;span class="${familyClass} ${classPrefix}-xxx"&gt;&lt;/span&gt;
</code></pre>
        <blockquote><p>微信小程序：把 .ttf 放到静态目录，在 wxss 中写 @font-face，再用 class 引用。</p></blockquote>
      </div>
      </div>
      <div class="content symbol">
          <ul class="icon_lists dib-box">
${symbolItems}
          </ul>
          <div class="article markdown">
          <h2>Symbol 引用</h2>
          <hr>
          <p>通过 SVG Symbol 集合引用，支持多色，推荐用于 H5。</p>
          <h3>第一步：引入 JS</h3>
<pre><code>&lt;script src="./${fontName}.js"&gt;&lt;/script&gt;
</code></pre>
          <h3>第二步：通用 CSS</h3>
<pre><code>.icon {
  width: 1em;
  height: 1em;
  vertical-align: -0.15em;
  fill: currentColor;
  overflow: hidden;
}
</code></pre>
          <h3>第三步：使用</h3>
<pre><code>&lt;svg class="icon" aria-hidden="true"&gt;
  &lt;use xlink:href="#${classPrefix}-xxx"&gt;&lt;/use&gt;
&lt;/svg&gt;
</code></pre>
          </div>
      </div>
    </div>
  </div>
  <script>
    (function () {
      var tabs = document.querySelectorAll('#tabs li')
      var panels = document.querySelectorAll('.tab-container .content')
      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () {
          var index = Number(tab.getAttribute('data-tab') || 0)
          tabs.forEach(function (t) { t.classList.remove('active') })
          panels.forEach(function (p) { p.classList.remove('active') })
          tab.classList.add('active')
          if (panels[index]) panels[index].classList.add('active')
        })
      })
    })()
  </script>
</body>
</html>
`;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const KEEP_EXTS = new Set([".ttf", ".woff", ".woff2"]);

/**
 * @param {string} fontDir svgtofont 输出目录
 * @param {{ projectId: string, projectName: string, fontName: string, classPrefix: string }} meta
 */
export async function buildIconfontLikePackage(fontDir, meta) {
  const fontName = meta.fontName || "iconfont";
  const classPrefix = meta.classPrefix || "icon";
  const t = String(Date.now());
  const id = projectNumericId(meta.projectId || meta.projectName || fontName);

  const cssPath = path.join(fontDir, `${fontName}.css`);
  const symbolPath = path.join(fontDir, `${fontName}.symbol.svg`);
  if (!existsSync(cssPath)) {
    throw new Error(`缺少 ${fontName}.css，无法组装 iconfont 包`);
  }

  const rawCss = await fs.readFile(cssPath, "utf8");
  let glyphs = parseGlyphsFromCss(rawCss, classPrefix);
  if (!glyphs.length) {
    // 兜底：尝试匹配任意 content
    glyphs = parseGlyphsFromCss(rawCss, "icon");
  }

  const symbolSvg = existsSync(symbolPath)
    ? await fs.readFile(symbolPath, "utf8")
    : "<svg></svg>";

  // 写入 iconfont 风格文件（文件名固定为 fontName.*，与阿里包一致）
  await fs.writeFile(
    path.join(fontDir, `${fontName}.css`),
    buildIconfontCss({ fontName, classPrefix, glyphs, t }),
    "utf8",
  );

  // 小程序 wxss：写入 OSS 字体地址 + 版本号（防 CDN/客户端缓存）
  await fs.writeFile(
    path.join(fontDir, `${fontName}.wxss`),
    buildIconfontWxss({
      fontName,
      classPrefix,
      glyphs,
      fontUrl: wechatFontOssUrl(),
    }),
    "utf8",
  );
  await fs.writeFile(
    path.join(fontDir, `${fontName}.json`),
    JSON.stringify(
      buildIconfontJson({
        id,
        name: meta.projectName || fontName,
        fontName,
        classPrefix,
        glyphs,
      }),
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(
    path.join(fontDir, `${fontName}.js`),
    buildIconfontJs({ id, symbolSvg }),
    "utf8",
  );
  await fs.writeFile(path.join(fontDir, "demo.css"), buildDemoCss(), "utf8");
  await fs.writeFile(
    path.join(fontDir, "demo_index.html"),
    buildDemoHtml({
      projectName: meta.projectName || fontName,
      fontName,
      classPrefix,
      glyphs,
      t,
    }),
    "utf8",
  );

  // 清理 svgtofont 多余文件，只保留接近 iconfont 的集合
  const files = await fs.readdir(fontDir);
  const keepNames = new Set([
    `${fontName}.css`,
    `${fontName}.wxss`,
    `${fontName}.js`,
    `${fontName}.json`,
    `${fontName}.ttf`,
    `${fontName}.woff`,
    `${fontName}.woff2`,
    "demo.css",
    "demo_index.html",
    "README-小程序.md",
  ]);

  for (const file of files) {
    if (keepNames.has(file)) continue;
    const ext = path.extname(file).toLowerCase();
    // 保留字体二进制
    if (KEEP_EXTS.has(ext) && file.startsWith(fontName)) continue;
    await fs.rm(path.join(fontDir, file), { force: true });
  }

  return { glyphs, id };
}
