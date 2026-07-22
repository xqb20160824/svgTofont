import express from "express";
import cors from "cors";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { createWriteStream, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import archiver from "archiver";
import svgtofont from "svgtofont";

const require = createRequire(import.meta.url);
const SVGFixer = require("oslllo-svg-fixer");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMP_ROOT = path.resolve(__dirname, ".tmp");
/** 可见缓存目录：projects/项目名/svg/*.svg */
const PROJECTS_ROOT = path.resolve(__dirname, "projects");
const PORT = 3002;

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 200,
  },
  fileFilter(_req, file, cb) {
    const ok =
      file.mimetype === "image/svg+xml" ||
      file.originalname.toLowerCase().endsWith(".svg");
    cb(ok ? null : new Error("仅支持上传 .svg 文件"), ok);
  },
});

function sanitizeId(name, fallback = "default") {
  const cleaned = String(name || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || fallback;
}

function sanitizeSvgFileName(name) {
  const base = path.basename(name, path.extname(name));
  const cleaned = base
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${cleaned || "icon"}.svg`;
}

function projectDir(projectId) {
  return path.join(PROJECTS_ROOT, sanitizeId(projectId));
}

function projectSvgDir(projectId) {
  return path.join(projectDir(projectId), "svg");
}

function projectRawDir(projectId) {
  return path.join(projectDir(projectId), "svg-raw");
}

function projectMetaPath(projectId) {
  return path.join(projectDir(projectId), "meta.json");
}

function projectDistDir(projectId) {
  return path.join(projectDir(projectId), "dist");
}

/** 仅允许安全的 dist 静态文件名 */
function sanitizeDistFileName(name) {
  const base = path.basename(String(name || ""));
  if (!/^[a-zA-Z0-9_-]+\.(ttf|woff2?|css|wxss|js|json|html|md)$/i.test(base)) {
    return null;
  }
  return base;
}

/** 是否含描边 / 未轮廓化，转字体会变成实心或空白 */
function needsOutlineFix(svgText) {
  const hasRealStroke = /stroke\s*=\s*["'](?!none\b)[^"']*["']/i.test(svgText);
  const hasStrokeWidth = /stroke-width\s*=\s*["']?(?!0\b)[\d.]+/i.test(svgText);
  const hasStrokeAttr = /\bstroke(?:-width|-linecap|-linejoin)?\s*:/i.test(
    svgText,
  );
  return (
    hasRealStroke ||
    (hasStrokeWidth && /stroke/i.test(svgText)) ||
    hasStrokeAttr
  );
}

/** 多色 / 渐变：字体只能单色，预览会丢颜色 */
function hasMulticolor(svgText) {
  const fills = [...svgText.matchAll(/\bfill\s*=\s*["']([^"']+)["']/gi)].map(
    (m) => m[1].toLowerCase(),
  );
  const realFills = fills.filter(
    (f) => f && f !== "none" && f !== "currentcolor" && !f.startsWith("url("),
  );
  const unique = new Set(realFills);
  const hasGradient = /<(?:linear|radial)Gradient\b/i.test(svgText);
  return (
    unique.size > 1 || hasGradient || /fill\s*=\s*["']url\(/i.test(svgText)
  );
}

function analyzeSvg(svgText) {
  return {
    needsOutline: needsOutlineFix(svgText),
    multicolor: hasMulticolor(svgText),
  };
}

/** 是否还有可见几何（排除 d="" 的空 path） */
function hasVisibleGeometry(svgText) {
  const s = String(svgText || "");
  const pathDs = [...s.matchAll(/\bd\s*=\s*["']([^"']*)["']/gi)].map((m) =>
    String(m[1] || "").trim(),
  );
  if (
    pathDs.some(
      (d) => d.length > 1 && /[mlhvcsqtaz]/i.test(d) && /[0-9]/.test(d),
    )
  ) {
    return true;
  }
  return /<(circle|ellipse|rect|polygon|polyline|line)\b/i.test(s);
}

/**
 * 把直线描边 path 转成填充 path（应对 SVGFixer 对细线描边产出空 path）
 * 仅处理 M x y L x y 形式；失败返回 null
 */
function expandSimpleStrokePaths(svgText) {
  const s = String(svgText || "");
  let changed = false;

  const next = s.replace(/<path\b([^>]*)\/?>/gi, (full, attrs) => {
    const dMatch = attrs.match(/\bd\s*=\s*["']([^"']*)["']/i);
    if (!dMatch) return full;
    const d = dMatch[1].trim();
    const line =
      /^M\s*([-\d.]+)[\s,]+([-\d.]+)\s*L\s*([-\d.]+)[\s,]+([-\d.]+)\s*$/i.exec(
        d,
      );
    if (!line) return full;

    const strokeMatch = attrs.match(/\bstroke\s*=\s*["']([^"']+)["']/i);
    const stroke = strokeMatch?.[1];
    if (!stroke || /^none$/i.test(stroke)) return full;

    const swMatch = attrs.match(/\bstroke-width\s*=\s*["']?([-\d.]+)/i);
    const styleSw = attrs.match(/stroke-width\s*:\s*([-\d.]+)/i);
    const strokeWidth = Number(swMatch?.[1] || styleSw?.[1] || 1);
    if (!(strokeWidth > 0)) return full;

    const x1 = Number(line[1]);
    const y1 = Number(line[2]);
    const x2 = Number(line[3]);
    const y2 = Number(line[4]);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;
    const h = strokeWidth / 2;
    // round 端点：沿线方向各延长半线宽，近似圆角端
    const ax = x1 - ux * h;
    const ay = y1 - uy * h;
    const bx = x2 + ux * h;
    const by = y2 + uy * h;
    const fillD = [
      `M${+(ax + px * h).toFixed(3)} ${+(ay + py * h).toFixed(3)}`,
      `L${+(bx + px * h).toFixed(3)} ${+(by + py * h).toFixed(3)}`,
      `L${+(bx - px * h).toFixed(3)} ${+(by - py * h).toFixed(3)}`,
      `L${+(ax - px * h).toFixed(3)} ${+(ay - py * h).toFixed(3)}`,
      "Z",
    ].join("");

    changed = true;
    const fill =
      !stroke || /^currentColor$/i.test(stroke) ? "currentColor" : stroke;
    return `<path d="${fillD}" fill="${fill}" stroke="none" fill-rule="evenodd"/>`;
  });

  return changed ? next : null;
}

/** 去除颜色：统一为 currentColor，方便 CSS / 小程序改色 */
function stripSvgColors(svgText) {
  let s = String(svgText);
  s = s.replace(/<defs\b[\s\S]*?<\/defs>/gi, "");
  s = s.replace(/\bfill\s*=\s*["']url\([^"']*\)["']/gi, 'fill="currentColor"');
  s = s.replace(
    /\bfill\s*=\s*["'](?!none\b|currentColor\b)[^"']+["']/gi,
    'fill="currentColor"',
  );
  s = s.replace(
    /\bstroke\s*=\s*["'](?!none\b|currentColor\b)[^"']+["']/gi,
    'stroke="currentColor"',
  );
  s = s.replace(
    /fill\s*:\s*(?!none\b|currentColor\b)[^;}"']+/gi,
    "fill:currentColor",
  );
  s = s.replace(
    /stroke\s*:\s*(?!none\b|currentColor\b)[^;}"']+/gi,
    "stroke:currentColor",
  );
  s = s.replace(/\sstop-color\s*=\s*["'][^"']*["']/gi, "");
  return s;
}

/** 校验颜色：#rgb / #rrggbb / currentColor */
function normalizePaintColor(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^currentColor$/i.test(raw)) return "currentColor";
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return raw.toLowerCase();
  return null;
}

/**
 * 统一改色：先归一到 currentColor，再替换为目标色（或保持 currentColor）
 * @param {string} svgText
 * @param {string} color hex 或 currentColor
 */
function paintSvgColors(svgText, color) {
  const target = normalizePaintColor(color);
  if (!target)
    throw new Error("颜色格式无效，请使用 #RGB / #RRGGBB 或 currentColor");
  let s = stripSvgColors(svgText);
  if (target === "currentColor") return s;
  return s.replace(/currentColor/gi, target);
}

/**
 * @param {string} projectId
 * @param {{ color: string, names?: string[] }} options
 */
async function recolorProjectSvgs(projectId, { color, names } = {}) {
  const id = sanitizeId(projectId);
  const dir = projectSvgDir(id);
  if (!existsSync(dir)) {
    return { updated: [], icons: [], color: normalizePaintColor(color) };
  }

  const target = normalizePaintColor(color);
  if (!target)
    throw new Error("颜色格式无效，请使用 #RGB / #RRGGBB 或 currentColor");

  const allIcons = await listIcons(id);
  const nameSet =
    Array.isArray(names) && names.length
      ? new Set(
          names.map((n) =>
            path.basename(sanitizeSvgFileName(String(n)), ".svg"),
          ),
        )
      : null;

  const targets = nameSet
    ? allIcons.filter((icon) => nameSet.has(icon.name))
    : allIcons;

  if (nameSet && targets.length === 0) {
    throw new Error("未找到要改色的图标");
  }

  const updated = [];
  for (const icon of targets) {
    const filePath = path.join(dir, icon.fileName);
    const text = await fs.readFile(filePath, "utf8");
    const next = paintSvgColors(text, target);
    await fs.writeFile(filePath, next, "utf8");
    updated.push(icon.name);
  }

  await writeMeta(id);
  return {
    updated,
    icons: await listIcons(id),
    color: target,
  };
}

async function outlineSvgBuffer(buffer) {
  const text = Buffer.isBuffer(buffer)
    ? buffer.toString("utf8")
    : String(buffer);
  const fixed = await SVGFixer.fixString(text);
  return Buffer.from(fixed, "utf8");
}

/**
 * 轮廓化；SVGFixer 失败（空 path）时尝试直线描边展开，再不行保留原描边
 * @returns {{ buffer: Buffer, outlined: boolean, keptStroke: boolean, method: string }}
 */
async function outlineSvgSafe(buffer) {
  const originalText = buffer.toString("utf8");
  try {
    const outlined = await outlineSvgBuffer(buffer);
    const outlinedText = outlined.toString("utf8");
    if (hasVisibleGeometry(outlinedText)) {
      return {
        buffer: outlined,
        outlined: true,
        keptStroke: false,
        method: "fixer",
      };
    }
  } catch {
    // fall through
  }

  const expanded = expandSimpleStrokePaths(originalText);
  if (expanded && hasVisibleGeometry(expanded)) {
    return {
      buffer: Buffer.from(expanded, "utf8"),
      outlined: true,
      keptStroke: false,
      method: "stroke-expand",
    };
  }

  return {
    buffer,
    outlined: false,
    keptStroke: true,
    method: "keep-stroke",
  };
}

/**
 * @param {Buffer} buffer
 * @param {{ forceOutline?: boolean, colorMode?: 'strip' | 'keep' }} options
 */
async function prepareSvgBuffer(
  buffer,
  { forceOutline = false, colorMode = "keep" } = {},
) {
  const text = buffer.toString("utf8");
  const analysis = analyzeSvg(text);
  let out = buffer;
  let outlined = false;
  let keptStroke = false;
  let outlineMethod = "";

  if (forceOutline || analysis.needsOutline) {
    const result = await outlineSvgSafe(buffer);
    out = result.buffer;
    outlined = result.outlined;
    keptStroke = result.keptStroke;
    outlineMethod = result.method;
  }

  let outText = out.toString("utf8");
  let stripped = false;
  if (colorMode === "strip") {
    outText = stripSvgColors(outText);
    out = Buffer.from(outText, "utf8");
    stripped = true;
  }

  const finalAnalysis = analyzeSvg(out.toString("utf8"));
  const warnings = [];
  if (analysis.needsOutline || outlined || keptStroke) {
    if (outlineMethod === "fixer") {
      warnings.push("含描边，已自动轮廓化为填充路径");
    } else if (outlineMethod === "stroke-expand") {
      warnings.push("描边已转为填充路径（直线近似），预览与字体可用");
    } else if (keptStroke) {
      warnings.push(
        "描边轮廓化失败，已保留描边以便预览；复杂曲线建议在设计工具中转为填充后再上传",
      );
    }
  }
  if (stripped) warnings.push("已去除颜色，可用 CSS color 控制");
  if (!stripped && analysis.multicolor) {
    warnings.push(
      "已保留颜色（多色字体 / Symbol 更完整；Font Class 仍可能偏单色）",
    );
  }

  return {
    buffer: out,
    outlined,
    stripped,
    keptStroke,
    analysis: finalAnalysis,
    warnings,
  };
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function removeDir(dir) {
  await fs.rm(dir, { recursive: true, force: true });
}

/** 删除 svg-raw 中没有对应 svg 图标的残留文件 */
async function pruneOrphanRawFiles(projectId) {
  const id = sanitizeId(projectId);
  const svgDir = projectSvgDir(id);
  const rawDir = projectRawDir(id);
  if (!existsSync(rawDir)) return [];

  const svgNames = new Set();
  if (existsSync(svgDir)) {
    const files = await fs.readdir(svgDir);
    for (const file of files) {
      if (file.toLowerCase().endsWith(".svg")) {
        svgNames.add(file.toLowerCase());
      }
    }
  }

  const removed = [];
  const rawFiles = await fs.readdir(rawDir);
  for (const rawFile of rawFiles) {
    if (!rawFile.toLowerCase().endsWith(".svg")) continue;
    if (svgNames.has(rawFile.toLowerCase())) continue;
    await fs.rm(path.join(rawDir, rawFile), { force: true });
    removed.push(rawFile);
  }
  return removed;
}

/** 删除单个图标在 svg / svg-raw 下的文件 */
async function removeIconFiles(projectId, iconName) {
  const id = sanitizeId(projectId);
  const fileName = sanitizeSvgFileName(iconName);
  await fs.rm(path.join(projectSvgDir(id), fileName), { force: true });
  await fs.rm(path.join(projectRawDir(id), fileName), { force: true });
  const pruned = await pruneOrphanRawFiles(id);
  return { fileName, pruned };
}

/** 转换前校验：致命问题阻断，警告可随响应头返回 */
async function validateIconsForConvert(projectId) {
  const id = sanitizeId(projectId);
  const icons = await listIcons(id);
  const fatal = [];
  const warnings = [];

  for (const icon of icons) {
    const filePath = path.join(projectSvgDir(id), icon.fileName);
    let text;
    try {
      text = await fs.readFile(filePath, "utf8");
    } catch {
      fatal.push(`「${icon.name}」：文件读取失败`);
      continue;
    }
    if (!text.trim() || !/<svg[\s>]/i.test(text)) {
      fatal.push(`「${icon.name}」：不是有效的 SVG 文件`);
      continue;
    }
    if (!hasVisibleGeometry(text)) {
      fatal.push(`「${icon.name}」：没有可见路径，转字体会是空白`);
    }
    const analysis = analyzeSvg(text);
    if (analysis.needsOutline) {
      warnings.push(`「${icon.name}」含描边，建议先轮廓化`);
    }
    if (analysis.multicolor) {
      warnings.push(`「${icon.name}」含多色，字体会显示为单色`);
    }
  }

  return { fatal, warnings };
}

async function syncDistFromDir(srcDir, projectId) {
  const outDir = path.join(projectDir(projectId), "dist");
  await removeDir(outDir);
  await fs.cp(srcDir, outDir, { recursive: true });
}

async function readMeta(projectId) {
  const metaPath = projectMetaPath(projectId);
  if (!existsSync(metaPath)) {
    return {
      id: sanitizeId(projectId),
      name: sanitizeId(projectId),
      fontName: "iconfont",
      classPrefix: "icon",
      updatedAt: null,
    };
  }
  try {
    const raw = await fs.readFile(metaPath, "utf8");
    const data = JSON.parse(raw);
    return {
      id: sanitizeId(projectId),
      name: data.name || sanitizeId(projectId),
      fontName: sanitizeId(data.fontName || "iconfont", "iconfont"),
      classPrefix: sanitizeId(data.classPrefix || "icon", "icon"),
      updatedAt: data.updatedAt || null,
    };
  } catch {
    return {
      id: sanitizeId(projectId),
      name: sanitizeId(projectId),
      fontName: "iconfont",
      classPrefix: "icon",
      updatedAt: null,
    };
  }
}

async function writeMeta(projectId, patch = {}) {
  const id = sanitizeId(projectId);
  const prev = await readMeta(id);
  const nextName =
    patch.name !== undefined
      ? String(patch.name).trim() || prev.name
      : prev.name;
  const next = {
    id,
    name: nextName,
    fontName: sanitizeId(patch.fontName ?? prev.fontName, "iconfont"),
    classPrefix: sanitizeId(patch.classPrefix ?? prev.classPrefix, "icon"),
    updatedAt: new Date().toISOString(),
  };
  await ensureDir(projectDir(id));
  await ensureDir(projectSvgDir(id));
  await fs.writeFile(
    projectMetaPath(id),
    JSON.stringify(next, null, 2),
    "utf8",
  );
  return next;
}

async function listIcons(projectId) {
  const id = sanitizeId(projectId);
  const dir = projectSvgDir(id);
  if (!existsSync(dir)) return [];

  const files = await fs.readdir(dir);
  const icons = [];
  for (const fileName of files
    .filter(
      (f) => f.toLowerCase().endsWith(".svg") && !f.includes(".fixed-preview"),
    )
    .sort((a, b) => a.localeCompare(b))) {
    const name = path.basename(fileName, ".svg");
    let needsOutline = false;
    let multicolor = false;
    try {
      const text = await fs.readFile(path.join(dir, fileName), "utf8");
      const analysis = analyzeSvg(text);
      needsOutline = analysis.needsOutline;
      multicolor = analysis.multicolor;
    } catch {
      // ignore
    }
    icons.push({
      name,
      fileName,
      needsOutline,
      multicolor,
      url: `/api/projects/${encodeURIComponent(id)}/svg/${encodeURIComponent(fileName)}`,
    });
  }
  return icons;
}

async function listProjects() {
  await ensureDir(PROJECTS_ROOT);
  const entries = await fs.readdir(PROJECTS_ROOT, { withFileTypes: true });
  const projects = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const meta = await readMeta(id);
    const icons = await listIcons(id);
    projects.push({
      ...meta,
      iconCount: icons.length,
      folder: path.join("projects", id),
    });
  }

  projects.sort((a, b) => {
    const ta = a.updatedAt || "";
    const tb = b.updatedAt || "";
    return tb.localeCompare(ta);
  });
  return projects;
}

async function saveSvgs(projectId, files, { colorMode = "keep" } = {}) {
  const id = sanitizeId(projectId);
  const dir = projectSvgDir(id);
  const rawDir = projectRawDir(id);
  await ensureDir(dir);
  await writeMeta(id);

  const mode = colorMode === "strip" ? "strip" : "keep";
  const existing = new Set((await listIcons(id)).map((i) => i.fileName));
  const batchNames = new Set();
  const conflicts = [];

  for (const file of files) {
    const fileName = sanitizeSvgFileName(file.originalname);
    const stem = path.basename(fileName, ".svg");
    if (existing.has(fileName) || batchNames.has(fileName)) {
      conflicts.push(stem);
    }
    batchNames.add(fileName);
  }

  if (conflicts.length) {
    const unique = [...new Set(conflicts)];
    throw Object.assign(
      new Error(`图标名称已存在，不能保存：${unique.join("、")}`),
      { status: 400 },
    );
  }

  const added = [];
  const warnings = [];

  for (const file of files) {
    const fileName = sanitizeSvgFileName(file.originalname);
    const prepared = await prepareSvgBuffer(file.buffer, { colorMode: mode });
    if (prepared.outlined || prepared.stripped) {
      await ensureDir(rawDir);
      await fs.writeFile(path.join(rawDir, fileName), file.buffer);
    }
    await fs.writeFile(path.join(dir, fileName), prepared.buffer);
    existing.add(fileName);
    added.push(path.basename(fileName, ".svg"));
    for (const w of prepared.warnings) {
      warnings.push(`${path.basename(fileName, ".svg")}: ${w}`);
    }
  }

  await writeMeta(id);
  return { added, icons: await listIcons(id), warnings, colorMode: mode };
}

/** 对项目内已有 SVG 批量轮廓化 */
async function fixProjectSvgs(projectId, { force = false } = {}) {
  const id = sanitizeId(projectId);
  const dir = projectSvgDir(id);
  const rawDir = projectRawDir(id);
  const icons = await listIcons(id);
  const fixed = [];
  const warnings = [];

  for (const icon of icons) {
    const filePath = path.join(dir, icon.fileName);
    const original = await fs.readFile(filePath);
    const analysis = analyzeSvg(original.toString("utf8"));
    if (!force && !analysis.needsOutline) {
      if (analysis.multicolor) {
        warnings.push(`${icon.name}: 含多色/渐变，字体会单色显示`);
      }
      continue;
    }
    await ensureDir(rawDir);
    const rawPath = path.join(rawDir, icon.fileName);
    if (!existsSync(rawPath)) {
      await fs.writeFile(rawPath, original);
    }
    const sourceBuf = existsSync(rawPath)
      ? await fs.readFile(rawPath)
      : original;
    const result = await outlineSvgSafe(sourceBuf);
    await fs.writeFile(filePath, result.buffer);
    fixed.push(icon.name);
    if (result.method === "stroke-expand") {
      warnings.push(`${icon.name}: 描边已转为填充（直线近似）`);
    } else if (result.keptStroke) {
      warnings.push(`${icon.name}: 轮廓化失败，已保留描边`);
    }
    if (analyzeSvg(result.buffer.toString("utf8")).multicolor) {
      warnings.push(`${icon.name}: 含多色/渐变，字体会单色显示`);
    }
  }

  await writeMeta(id);
  return { fixed, icons: await listIcons(id), warnings };
}

/**
 * 修复空几何图标：从 svg-raw 重新 prepare
 */
async function repairEmptyIcons(projectId, { colorMode = "strip" } = {}) {
  const id = sanitizeId(projectId);
  const dir = projectSvgDir(id);
  const rawDir = projectRawDir(id);
  if (!existsSync(dir)) return { repaired: [] };

  const icons = await listIcons(id);
  const repaired = [];
  for (const icon of icons) {
    const filePath = path.join(dir, icon.fileName);
    const text = await fs.readFile(filePath, "utf8");
    if (hasVisibleGeometry(text)) continue;
    const rawPath = path.join(rawDir, icon.fileName);
    if (!existsSync(rawPath)) continue;
    const rawBuf = await fs.readFile(rawPath);
    const prepared = await prepareSvgBuffer(rawBuf, { colorMode });
    await fs.writeFile(filePath, prepared.buffer);
    repaired.push(icon.name);
  }
  if (repaired.length) await writeMeta(id);
  return { repaired, icons: await listIcons(id) };
}

async function loadIconfontPackage() {
  // 每次生成重新加载，避免 Node 进程缓存旧版 iconfont-package.mjs
  return import(`./iconfont-package.mjs?reload=${Date.now()}`);
}

async function zipDirectory(sourceDir, zipPath) {
  const output = createWriteStream(zipPath);
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    throw err;
  });
  const done = pipeline(archive, output);
  archive.directory(sourceDir, false);
  await archive.finalize();
  await done;
}

async function getProjectOr404(req, res) {
  const id = sanitizeId(req.params.projectId);
  if (!existsSync(projectDir(id))) {
    res.status(404).json({ message: `项目不存在：${id}` });
    return null;
  }
  return id;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, projectsRoot: PROJECTS_ROOT });
});

/** 项目列表 */
app.get("/api/projects", async (_req, res) => {
  try {
    const projects = await listProjects();
    res.json({
      projects,
      projectsRoot: PROJECTS_ROOT,
      projectsFolder: "projects",
    });
  } catch (error) {
    res.status(500).json({ message: error?.message || "读取项目失败" });
  }
});

/** 新建项目 */
app.post("/api/projects", async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    if (!name) {
      res.status(400).json({ message: "请填写项目名称" });
      return;
    }
    const id = sanitizeId(name);
    if (existsSync(projectDir(id))) {
      res.status(400).json({ message: `项目已存在：${id}` });
      return;
    }
    const meta = await writeMeta(id, {
      name,
      fontName: req.body?.fontName || "iconfont",
      classPrefix: req.body?.classPrefix || "icon",
    });
    res.json({
      project: { ...meta, iconCount: 0, folder: path.join("projects", id) },
    });
  } catch (error) {
    res.status(500).json({ message: error?.message || "创建项目失败" });
  }
});

/** 项目详情（含图标） */
app.get("/api/projects/:projectId", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    // 自动修复轮廓化失败导致的空 path（如 plus 描边图标）
    await repairEmptyIcons(id, { colorMode: "strip" });
    await pruneOrphanRawFiles(id);
    const meta = await readMeta(id);
    const icons = await listIcons(id);
    res.json({
      project: {
        ...meta,
        iconCount: icons.length,
        folder: path.join("projects", id),
      },
      icons,
    });
  } catch (error) {
    res.status(500).json({ message: error?.message || "读取项目失败" });
  }
});

/** 更新项目配置（名称 / 字体 / 前缀；名称仅改显示名，文件夹 id 不变） */
app.patch("/api/projects/:projectId", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;

    if (req.body?.name !== undefined && String(req.body.name).trim() === "") {
      res.status(400).json({ message: "请填写项目名称" });
      return;
    }

    const meta = await writeMeta(id, {
      name: req.body?.name,
      fontName: req.body?.fontName,
      classPrefix: req.body?.classPrefix,
    });
    const icons = await listIcons(id);
    res.json({
      project: {
        ...meta,
        iconCount: icons.length,
        folder: path.join("projects", id),
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error?.message || "更新失败" });
  }
});

/** 删除整个项目 */
app.delete("/api/projects/:projectId", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    await removeDir(projectDir(id));
    res.json({ ok: true, id });
  } catch (error) {
    res.status(500).json({ message: error?.message || "删除项目失败" });
  }
});

/** 预览 SVG */
app.get("/api/projects/:projectId/svg/:fileName", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    const fileName = sanitizeSvgFileName(req.params.fileName);
    const filePath = path.join(projectSvgDir(id), fileName);
    if (!existsSync(filePath)) {
      res.status(404).json({ message: "图标不存在" });
      return;
    }
    res.type("image/svg+xml");
    res.sendFile(filePath);
  } catch (error) {
    res.status(500).json({ message: error?.message || "读取失败" });
  }
});

/**
 * 提供项目 dist 产物（字体等）的 HTTP 访问
 * 例：http://127.0.0.1:3001/api/projects/小程序/dist/iconfont.ttf
 */
app.get("/api/projects/:projectId/dist/:fileName", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    const fileName = sanitizeDistFileName(req.params.fileName);
    if (!fileName) {
      res.status(400).json({ message: "非法文件名" });
      return;
    }
    const filePath = path.join(projectDistDir(id), fileName);
    if (!existsSync(filePath)) {
      res.status(404).json({ message: `文件不存在：${fileName}` });
      return;
    }
    const ext = path.extname(fileName).toLowerCase();
    const typeMap = {
      ".ttf": "font/ttf",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
      ".css": "text/css; charset=utf-8",
      ".wxss": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".md": "text/markdown; charset=utf-8",
    };
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-cache");
    res.type(typeMap[ext] || "application/octet-stream");
    res.sendFile(filePath);
  } catch (error) {
    res.status(500).json({ message: error?.message || "读取失败" });
  }
});

/** 上传图标到项目文件夹（含描边会自动轮廓化） */
app.post(
  "/api/projects/:projectId/icons",
  upload.array("svgs"),
  async (req, res) => {
    try {
      const id = await getProjectOr404(req, res);
      if (!id) return;
      const files = req.files || [];
      if (!files.length) {
        res.status(400).json({ message: "请至少上传一个 SVG 图标" });
        return;
      }
      const colorMode = req.body?.colorMode === "strip" ? "strip" : "keep";
      const result = await saveSvgs(id, files, { colorMode });
      const meta = await readMeta(id);
      res.json({
        project: {
          ...meta,
          iconCount: result.icons.length,
          folder: path.join("projects", id),
        },
        added: result.added,
        icons: result.icons,
        warnings: result.warnings || [],
        colorMode: result.colorMode,
      });
    } catch (error) {
      console.error(error);
      const status = error?.status || 500;
      res.status(status).json({ message: error?.message || "写入失败" });
    }
  },
);

/** 批量 / 单个改色（写入 SVG 文件） */
app.post("/api/projects/:projectId/icons/recolor", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    const color = req.body?.color;
    const names = Array.isArray(req.body?.names) ? req.body.names : undefined;
    if (!color) {
      res
        .status(400)
        .json({ message: "请提供颜色 color（如 #333333 或 currentColor）" });
      return;
    }
    const result = await recolorProjectSvgs(id, { color, names });
    const meta = await readMeta(id);
    res.json({
      project: {
        ...meta,
        iconCount: result.icons.length,
        folder: path.join("projects", id),
      },
      updated: result.updated,
      color: result.color,
      icons: result.icons,
    });
  } catch (error) {
    console.error(error);
    const msg = error?.message || "改色失败";
    const status = /无效|未找到/.test(msg) ? 400 : 500;
    res.status(status).json({ message: msg });
  }
});

/** 批量轮廓化项目内已有 SVG（描边 → 填充） */
app.post("/api/projects/:projectId/fix", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    const result = await fixProjectSvgs(id, {
      force: Boolean(req.body?.force),
    });
    const meta = await readMeta(id);
    res.json({
      project: {
        ...meta,
        iconCount: result.icons.length,
        folder: path.join("projects", id),
      },
      fixed: result.fixed,
      icons: result.icons,
      warnings: result.warnings,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error?.message || "轮廓化失败" });
  }
});

/** 删除单个图标 */
app.delete("/api/projects/:projectId/icons/:iconName", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    const { fileName, pruned } = await removeIconFiles(id, req.params.iconName);
    await writeMeta(id);
    const icons = await listIcons(id);
    const meta = await readMeta(id);
    res.json({
      project: {
        ...meta,
        iconCount: icons.length,
        folder: path.join("projects", id),
      },
      icons,
      removed: path.basename(fileName, ".svg"),
      prunedRaw: pruned,
    });
  } catch (error) {
    res.status(500).json({ message: error?.message || "删除失败" });
  }
});

/** 清空项目内全部图标 */
app.delete("/api/projects/:projectId/icons", async (req, res) => {
  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;
    await removeDir(projectSvgDir(id));
    await removeDir(projectRawDir(id));
    await ensureDir(projectSvgDir(id));
    await writeMeta(id);
    const meta = await readMeta(id);
    res.json({
      project: {
        ...meta,
        iconCount: 0,
        folder: path.join("projects", id),
      },
      icons: [],
    });
  } catch (error) {
    res.status(500).json({ message: error?.message || "清空失败" });
  }
});

/** 从项目文件夹合并生成字体 */
app.post("/api/projects/:projectId/convert", async (req, res) => {
  const jobId = randomUUID();
  const jobDir = path.join(TEMP_ROOT, jobId);
  const svgDir = path.join(jobDir, "svg");
  const fontDir = path.join(jobDir, "fonts");
  const zipPath = path.join(jobDir, "iconfont.zip");

  try {
    const id = await getProjectOr404(req, res);
    if (!id) return;

    if (req.body?.fontName || req.body?.classPrefix) {
      await writeMeta(id, {
        fontName: req.body?.fontName,
        classPrefix: req.body?.classPrefix,
      });
    }

    const meta = await readMeta(id);
    const icons = await listIcons(id);
    if (!icons.length) {
      res.status(400).json({ message: "项目图标为空，请先上传 SVG" });
      return;
    }

    const { fatal, warnings } = await validateIconsForConvert(id);
    if (fatal.length) {
      res.status(400).json({
        message: `以下图标无法转字体，请修复后再试：\n${fatal.join("\n")}`,
        issues: fatal,
      });
      return;
    }

    await ensureDir(svgDir);
    await ensureDir(fontDir);

    const srcDir = projectSvgDir(id);
    for (const icon of icons) {
      await fs.copyFile(
        path.join(srcDir, icon.fileName),
        path.join(svgDir, icon.fileName),
      );
    }

    // 默认不启用多色图层：1 个 SVG = 1 个 Unicode（小程序/常规字体用法）
    await svgtofont({
      src: svgDir,
      dist: fontDir,
      fontName: meta.fontName,
      outSVGReact: false,
      outSVGReactNative: false,
      outSVGPath: false,
      useNameAsUnicode: false,
      startUnicode: 0xe600,
      multicolor: false,
      svgicons2svgfont: {
        fontHeight: 1000,
        normalize: true,
      },
      css: {
        fontSize: "16px",
        cssPath: "./",
      },
      classNamePrefix: meta.classPrefix,
      log: false,
      website: null,
    });

    // 组装成接近阿里 iconfont 下载包的文件结构
    const { buildIconfontLikePackage } = await loadIconfontPackage();
    await buildIconfontLikePackage(fontDir, {
      projectId: id,
      projectName: meta.name,
      fontName: meta.fontName,
      classPrefix: meta.classPrefix,
    });

    const iconNames = icons.map((i) => i.name);
    const readme = [
      `# ${meta.fontName}`,
      "",
      `项目：${meta.name}（文件夹 projects/${id}/）`,
      "",
      "本压缩包结构仿照阿里 iconfont 下载包。",
      "",
      "## 包内文件",
      "",
      "- `demo_index.html` — 预览页（Unicode / Font class / Symbol）",
      "- `demo.css` — 预览样式",
      "- `iconfont.css` — Web 字体与 class 声明",
      "- `iconfont.wxss` — 微信小程序专用（ttf 已 base64 内联，可直接 @import）",
      "- `iconfont.js` — Symbol 引用脚本",
      "- `iconfont.json` — 图标元数据",
      "- `iconfont.ttf` / `.woff` / `.woff2` — 字体文件（Web 用；小程序请用 wxss）",
      "",
      "解压后用浏览器打开 `demo_index.html` 即可预览。",
      "",
      "## 微信小程序用法（推荐）",
      "",
      "1. 只需拷贝 `iconfont.wxss` 到小程序静态目录（字体已内联，不必再引本地 ttf 路径）",
      "2. 在 `app.wxss` 引入：",
      "",
      "```css",
      '@import "/static/font/iconfont.wxss";',
      "```",
      "",
      "3. 页面中使用 class，例如：",
      "",
      "```html",
      `<text class="iconfont ${meta.classPrefix}-${iconNames[0] || "xxx"}"></text>`,
      "```",
      "",
      "注意：小程序禁止在 WXSS 用本地路径加载字体（会报 do-not-use-local-path），因此 wxss 使用 base64。",
      "",
      "若项目里已有阿里 iconfont，请换目录或改 font-family，避免覆盖。",
      "",
      `## 本次图标（${iconNames.length}）`,
      "",
      ...iconNames.map((name) => `- ${meta.classPrefix}-${name}`),
      "",
    ].join("\n");

    await fs.writeFile(path.join(fontDir, "README-小程序.md"), readme, "utf8");
    await zipDirectory(fontDir, zipPath);

    // 仅在 ZIP 打包成功后再写入 dist，避免转换失败时清空旧产物
    await syncDistFromDir(fontDir, id);
    await writeMeta(id);

    if (warnings.length) {
      res.setHeader(
        "X-Convert-Warnings",
        encodeURIComponent(warnings.join("；")),
      );
    }

    res.download(zipPath, `${meta.fontName}.zip`, async (err) => {
      await removeDir(jobDir);
      if (err && !res.headersSent) {
        res.status(500).json({ message: err.message || "下载失败" });
      }
    });
  } catch (error) {
    await removeDir(jobDir);
    console.error(error);
    res.status(500).json({
      message: error?.message || "转换失败，请检查 SVG 是否合法",
    });
  }
});

app.use((err, _req, res, _next) => {
  res.status(400).json({ message: err.message || "请求错误" });
});

await ensureDir(TEMP_ROOT);
await ensureDir(PROJECTS_ROOT);

app.listen(PORT, "0.0.0.0", () => {
  console.log(`svgtofont server: http://127.0.0.1:${PORT}`);
  console.log(`projects folder: ${PROJECTS_ROOT}`);
  console.log(
    `font example: http://127.0.0.1:${PORT}/api/projects/${encodeURIComponent("小程序")}/dist/iconfont.ttf`,
  );
});
