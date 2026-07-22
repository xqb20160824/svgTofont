<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";

type IconItem = {
  id: string;
  name: string;
  fileName: string;
  url: string;
  needsOutline?: boolean;
  multicolor?: boolean;
};

type ProjectItem = {
  id: string;
  name: string;
  fontName: string;
  classPrefix: string;
  iconCount: number;
  folder: string;
  updatedAt?: string | null;
};

type PendingUpload = {
  file: File;
  name: string;
  url: string;
};

const projects = shallowRef<ProjectItem[]>([]);
const currentProjectId = shallowRef("");
const icons = shallowRef<IconItem[]>([]);
const fontName = shallowRef("iconfont");
const classPrefix = shallowRef("icon");
const newProjectName = shallowRef("");
const showCreateProject = shallowRef(false);
const loading = shallowRef(false);
const bootLoading = shallowRef(true);
const errorMsg = shallowRef("");
const tipMsg = shallowRef("");
const dragOver = shallowRef(false);
const projectsRoot = shallowRef("projects");
const uploadDialogOpen = shallowRef(false);
const pendingUploads = ref<PendingUpload[]>([]);
const submittingUpload = shallowRef(false);
const colorDialogOpen = shallowRef(false);
const colorTargetName = shallowRef<string | null>(null); // null = 全部
const paintMode = shallowRef<"solid" | "current">("solid");
const paintColor = shallowRef("#152028");
const submittingColor = shallowRef(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

const COLOR_PRESETS = [
  "#152028",
  "#ffffff",
  "#0d7a6f",
  "#c0392b",
  "#2563eb",
  "#6b7280",
  "#f59e0b",
] as const;

const colorDialogTitle = computed(() =>
  colorTargetName.value
    ? `修改颜色 · ${colorTargetName.value}`
    : "统一修改颜色",
);

function pendingNameConflict(name: string, index: number) {
  const cleaned = sanitizeIconName(name);
  if (!cleaned) return "";
  if (icons.value.some((i) => i.name === cleaned)) {
    return `已存在「${cleaned}」`;
  }
  const dupInBatch = pendingUploads.value.some(
    (item, i) => i !== index && sanitizeIconName(item.name) === cleaned,
  );
  if (dupInBatch) return `本次列表中重复`;
  return "";
}

const iconCount = computed(() => icons.value.length);
const currentProject = computed(() =>
  projects.value.find((p) => p.id === currentProjectId.value),
);
const canConvert = computed(
  () =>
    !!currentProjectId.value &&
    iconCount.value > 0 &&
    !loading.value &&
    !!fontName.value.trim(),
);
const hasPendingNameConflict = computed(() =>
  pendingUploads.value.some((_, index) =>
    Boolean(pendingNameConflict(pendingUploads.value[index].name, index)),
  ),
);

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isSvgFile(file: File) {
  return (
    file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")
  );
}

/** 图标命名：英文/数字/_/-，用作 class 名 */
function sanitizeIconName(name: string) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "icon";
}

function applyIcons(
  list: {
    name: string;
    fileName: string;
    url: string;
    needsOutline?: boolean;
    multicolor?: boolean;
  }[],
) {
  const bust = Date.now();
  icons.value = list.map((item) => ({
    id: makeId(),
    name: item.name,
    fileName: item.fileName,
    url: item.url.includes("?")
      ? `${item.url}&t=${bust}`
      : `${item.url}?t=${bust}`,
    needsOutline: item.needsOutline,
    multicolor: item.multicolor,
  }));
}

async function readError(res: Response, fallback: string) {
  try {
    const data = await res.json();
    return data.message || fallback;
  } catch {
    return fallback;
  }
}

async function refreshProjectList() {
  const res = await fetch("/api/projects");
  if (!res.ok) throw new Error(await readError(res, "读取项目列表失败"));
  const data = await res.json();
  projects.value = data.projects || [];
  projectsRoot.value = data.projectsFolder || "projects";
  return projects.value;
}

async function loadProject(projectId: string) {
  if (!projectId) {
    icons.value = [];
    return;
  }
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
  if (!res.ok) throw new Error(await readError(res, "读取项目失败"));
  const data = await res.json();
  const project = data.project as ProjectItem;
  currentProjectId.value = project.id;
  fontName.value = project.fontName || "iconfont";
  classPrefix.value = project.classPrefix || "icon";
  applyIcons(data.icons || []);
  tipMsg.value =
    project.iconCount > 0
      ? `已加载项目「${project.name}」，缓存目录 ${project.folder}/svg/，共 ${project.iconCount} 个图标`
      : `项目「${project.name}」已就绪，上传 SVG 会保存到 ${project.folder}/svg/`;
}

async function bootstrap() {
  bootLoading.value = true;
  errorMsg.value = "";
  try {
    const list = await refreshProjectList();
    if (list.length) {
      await loadProject(list[0].id);
    } else {
      tipMsg.value =
        "还没有项目。点击右上角「新建项目」开始（例如 applet-wx）。";
      showCreateProject.value = true;
    }
  } catch (err) {
    errorMsg.value =
      err instanceof Error
        ? `${err.message}（若刚改过后端，请重启 npm run dev）`
        : "初始化失败";
  } finally {
    bootLoading.value = false;
  }
}

function openCreateProject() {
  showCreateProject.value = true;
  errorMsg.value = "";
}

function closeCreateProject() {
  showCreateProject.value = false;
  newProjectName.value = "";
}

async function createProject() {
  const name = newProjectName.value.trim();
  if (!name) {
    errorMsg.value = "请输入项目名称";
    return;
  }
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        fontName: fontName.value.trim() || "iconfont",
        classPrefix: classPrefix.value.trim() || "icon",
      }),
    });
    if (!res.ok) throw new Error(await readError(res, "创建失败"));
    const data = await res.json();
    closeCreateProject();
    await refreshProjectList();
    await loadProject(data.project.id);
    tipMsg.value = `已创建项目，文件夹：${data.project.folder}/`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "创建失败";
  } finally {
    loading.value = false;
  }
}

async function onSelectProject(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  if (!id || id === currentProjectId.value) return;
  loading.value = true;
  errorMsg.value = "";
  try {
    await loadProject(id);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "切换失败";
  } finally {
    loading.value = false;
  }
}

async function saveProjectMeta(options: { throwOnError?: boolean } = {}) {
  if (!currentProjectId.value) {
    if (options.throwOnError) {
      throw new Error("请先选择一个项目");
    }
    return;
  }
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fontName: fontName.value.trim() || "iconfont",
          classPrefix: classPrefix.value.trim() || "icon",
        }),
      },
    );
    if (!res.ok) throw new Error(await readError(res, "保存配置失败"));
    await refreshProjectList();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "保存配置失败";
    errorMsg.value = msg;
    if (options.throwOnError) throw err;
  }
}

let metaTimer: ReturnType<typeof setTimeout> | undefined;
watch([fontName, classPrefix], () => {
  if (!currentProjectId.value) return;
  clearTimeout(metaTimer);
  metaTimer = setTimeout(() => {
    saveProjectMeta();
  }, 500);
});

async function addFiles(fileList: FileList | File[]) {
  if (!currentProjectId.value) {
    errorMsg.value = "请先新建或选择一个项目";
    return;
  }
  const files = Array.from(fileList).filter(isSvgFile);
  if (!files.length) return;

  clearPendingUploads();
  pendingUploads.value = files.map((file) => ({
    file,
    name: file.name.replace(/\.svg$/i, ""),
    url: URL.createObjectURL(file),
  }));
  uploadDialogOpen.value = true;
  errorMsg.value = "";
  tipMsg.value = "";
}

function clearPendingUploads() {
  for (const item of pendingUploads.value) {
    URL.revokeObjectURL(item.url);
  }
  pendingUploads.value = [];
}

function cancelUploadDialog() {
  clearPendingUploads();
  uploadDialogOpen.value = false;
  // 弹窗内校验错误不必留在主页面
  if (errorMsg.value.includes("名称")) errorMsg.value = "";
}

function removePending(index: number) {
  const item = pendingUploads.value[index];
  if (item) URL.revokeObjectURL(item.url);
  pendingUploads.value = pendingUploads.value.filter((_, i) => i !== index);
  if (!pendingUploads.value.length) cancelUploadDialog();
}

async function confirmUpload(colorMode: "strip" | "keep") {
  if (!currentProjectId.value || !pendingUploads.value.length) return;

  const existingNames = new Set(icons.value.map((i) => i.name));
  const used = new Set<string>();
  for (const item of pendingUploads.value) {
    const name = sanitizeIconName(item.name);
    if (!name) {
      errorMsg.value = "请填写每个图标的名称";
      return;
    }
    if (used.has(name)) {
      errorMsg.value = `本次上传中名称重复：${name}，请修改后再提交`;
      return;
    }
    if (existingNames.has(name)) {
      errorMsg.value = `图标「${name}」已存在，请换一个名称后再保存`;
      return;
    }
    used.add(name);
    item.name = name;
  }

  submittingUpload.value = true;
  loading.value = true;
  errorMsg.value = "";
  tipMsg.value = "";

  try {
    const form = new FormData();
    form.append("colorMode", colorMode);
    for (const item of pendingUploads.value) {
      // 用自定义名作为文件名，服务端据此生成 class
      form.append("svgs", item.file, `${sanitizeIconName(item.name)}.svg`);
    }
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}/icons`,
      { method: "POST", body: form },
    );
    if (!res.ok) throw new Error(await readError(res, "上传失败"));
    const data = await res.json();
    applyIcons(data.icons || []);
    await refreshProjectList();
    const addedCount = data.added?.length ?? 0;
    const modeText = colorMode === "strip" ? "已去除颜色" : "已保留颜色";
    const warnText = (data.warnings || []).join("；");
    tipMsg.value =
      addedCount > 0
        ? `${modeText}并写入 ${addedCount} 个 SVG 到 ${data.project.folder}/svg/，当前共 ${data.icons.length} 个${warnText ? `。${warnText}` : ""}`
        : `未新增（可能重复），当前共 ${data.icons.length} 个`;
    cancelUploadDialog();
  } catch (err) {
    errorMsg.value =
      err instanceof Error
        ? `${err.message}（保存未成功，请修改后重试）`
        : "保存未成功，请修改后重试";
  } finally {
    submittingUpload.value = false;
    loading.value = false;
  }
}

function onInputChange(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) addFiles(input.files);
  input.value = "";
}

function openFilePicker() {
  if (!currentProjectId.value) {
    errorMsg.value = "请先新建或选择一个项目";
    return;
  }
  fileInputRef.value?.click();
}

function onDrop(e: DragEvent) {
  dragOver.value = false;
  const files = e.dataTransfer?.files;
  if (files?.length) addFiles(files);
}

async function removeIcon(item: IconItem) {
  if (!currentProjectId.value) return;
  if (!window.confirm(`确定删除图标「${item.name}」？`)) return;

  errorMsg.value = "";
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}/icons/${encodeURIComponent(item.name)}`,
      { method: "DELETE" },
    );
    if (!res.ok) throw new Error(await readError(res, "删除失败"));
    const data = await res.json();
    applyIcons(data.icons || []);
    await refreshProjectList();
    tipMsg.value = `已删除 ${item.name}`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "删除失败";
  }
}

async function clearIcons() {
  if (!currentProjectId.value || !iconCount.value) return;
  if (!window.confirm("确定清空当前项目下的全部 SVG 缓存？")) return;
  errorMsg.value = "";
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}/icons`,
      { method: "DELETE" },
    );
    if (!res.ok) throw new Error(await readError(res, "清空失败"));
    icons.value = [];
    await refreshProjectList();
    tipMsg.value = "已清空项目内 SVG";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "清空失败";
  }
}

function openColorDialog(iconName: string | null = null) {
  colorTargetName.value = iconName;
  paintMode.value = "solid";
  paintColor.value = "#152028";
  errorMsg.value = "";
  colorDialogOpen.value = true;
}

function closeColorDialog() {
  colorDialogOpen.value = false;
  colorTargetName.value = null;
  submittingColor.value = false;
}

function pickPreset(hex: string) {
  paintMode.value = "solid";
  paintColor.value = hex;
}

async function confirmRecolor() {
  if (!currentProjectId.value) return;
  const color =
    paintMode.value === "current" ? "currentColor" : paintColor.value.trim();
  if (
    paintMode.value === "solid" &&
    !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)
  ) {
    errorMsg.value = "请输入有效的十六进制颜色，如 #333333";
    return;
  }

  submittingColor.value = true;
  loading.value = true;
  errorMsg.value = "";
  tipMsg.value = "";
  try {
    const body: { color: string; names?: string[] } = { color };
    if (colorTargetName.value) body.names = [colorTargetName.value];
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}/icons/recolor`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) throw new Error(await readError(res, "改色失败"));
    const data = await res.json();
    applyIcons(data.icons || []);
    const count = data.updated?.length ?? 0;
    tipMsg.value =
      paintMode.value === "current"
        ? `已将 ${count} 个图标改为 currentColor（可用 CSS color 控制）`
        : `已将 ${count} 个图标改为 ${data.color}`;
    closeColorDialog();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "改色失败";
  } finally {
    submittingColor.value = false;
    loading.value = false;
  }
}

async function deleteProject() {
  if (!currentProjectId.value) return;
  const name = currentProject.value?.name || currentProjectId.value;
  if (
    !window.confirm(
      `确定删除项目「${name}」？会删除整个文件夹 projects/${currentProjectId.value}/`,
    )
  ) {
    return;
  }
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}`,
      { method: "DELETE" },
    );
    if (!res.ok) throw new Error(await readError(res, "删除项目失败"));
    currentProjectId.value = "";
    icons.value = [];
    const list = await refreshProjectList();
    if (list.length) {
      await loadProject(list[0].id);
    } else {
      tipMsg.value = "项目已删除，请新建项目继续使用";
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "删除失败";
  } finally {
    loading.value = false;
  }
}

async function convertAndDownload() {
  if (!canConvert.value) return;
  loading.value = true;
  errorMsg.value = "";
  tipMsg.value = "正在保存项目配置…";

  try {
    await saveProjectMeta({ throwOnError: true });
    tipMsg.value = `正在将 ${iconCount.value} 个 SVG 转为字体，请稍候…`;

    const res = await fetch(
      `/api/projects/${encodeURIComponent(currentProjectId.value)}/convert`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fontName: fontName.value.trim() || "iconfont",
          classPrefix: classPrefix.value.trim() || "icon",
        }),
      },
    );
    if (!res.ok) {
      throw new Error(await readError(res, "转换失败"));
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      throw new Error(await readError(res, "转换失败"));
    }

    const warningsHeader = res.headers.get("X-Convert-Warnings");
    const warnings = warningsHeader ? decodeURIComponent(warningsHeader) : "";

    const blob = await res.blob();
    if (!blob.size) {
      throw new Error("服务器返回空文件，转换可能失败");
    }

    const disposition = res.headers.get("content-disposition") || "";
    const matched = disposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
    const filename = matched
      ? decodeURIComponent(matched[1].replace(/"/g, ""))
      : `${fontName.value || "iconfont"}.zip`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);

    const warnPart = warnings ? ` 注意：${warnings}` : "";
    tipMsg.value = `生成成功！ZIP 已下载，并已写入 ${currentProject.value?.folder || "projects"}/dist/。解压后打开 demo_index.html 预览。${warnPart}`;
  } catch (err) {
    tipMsg.value = "";
    errorMsg.value =
      err instanceof Error
        ? `${err.message}（未更新 dist 目录，请修复后重试）`
        : "转换失败，未更新 dist 目录，请修复后重试";
  } finally {
    loading.value = false;
  }
}

bootstrap();

onBeforeUnmount(() => {
  clearTimeout(metaTimer);
  clearPendingUploads();
});
</script>

<template>
  <div class="page">
    <div class="bg-grid" aria-hidden="true"></div>

    <header class="hero">
      <div class="brand-row">
        <span class="brand-mark" aria-hidden="true">Aa</span>
        <p class="brand">SVG → Font</p>
      </div>
      <h1 class="title">本地图标转字体库</h1>
      <p class="desc">
        按项目缓存 SVG，下次继续追加合并。产物结构仿 iconfont，打开
        <code>demo_index.html</code>
        即可预览。
      </p>
    </header>

    <div class="layout">
      <section class="panel">
        <div class="section">
          <div class="section-head">
            <div>
              <h2>项目</h2>
              <p>切换已有项目，或新建一个独立项目</p>
            </div>
            <button
              type="button"
              class="secondary"
              :disabled="loading"
              @click="openCreateProject"
            >
              + 新建项目
            </button>
          </div>

          <div class="project-bar">
            <label class="field grow">
              <span>当前项目</span>
              <select
                :value="currentProjectId"
                :disabled="bootLoading || !projects.length"
                @change="onSelectProject"
              >
                <option v-if="!projects.length" value="">
                  暂无项目，请先新建
                </option>
                <option v-for="p in projects" :key="p.id" :value="p.id">
                  {{ p.name }}（{{ p.iconCount }} 图标）
                </option>
              </select>
            </label>
            <button
              v-if="currentProjectId"
              type="button"
              class="ghost-btn"
              :disabled="loading"
              @click="deleteProject"
            >
              删除
            </button>
          </div>

          <p v-if="currentProject" class="folder-path">
            <span class="path-pill">缓存</span>
            <code>{{ currentProject.folder }}/svg/</code>
            <span class="path-sep">·</span>
            <span class="path-pill">产物</span>
            <code>{{ currentProject.folder }}/dist/</code>
          </p>
        </div>

        <div class="section">
          <div class="section-head">
            <div>
              <h2>字体配置</h2>
              <p>生成后的 font-family 与 class 前缀</p>
            </div>
          </div>
          <div class="fields">
            <label class="field">
              <span>字体名称 fontName</span>
              <input
                v-model="fontName"
                type="text"
                placeholder="iconfont"
                :disabled="!currentProjectId"
              />
            </label>
            <label class="field">
              <span>类名前缀 classPrefix</span>
              <input
                v-model="classPrefix"
                type="text"
                placeholder="icon"
                :disabled="!currentProjectId"
              />
            </label>
          </div>
        </div>

        <div class="section">
          <div class="section-head">
            <div>
              <h2>上传图标</h2>
              <p>支持多选，提交前可改名并选择是否去色</p>
            </div>
          </div>

          <input
            ref="fileInputRef"
            class="file-input-hidden"
            type="file"
            accept=".svg,image/svg+xml"
            multiple
            tabindex="-1"
            aria-hidden="true"
            @change="onInputChange"
          />
          <div
            class="dropzone"
            :class="{ active: dragOver, disabled: !currentProjectId }"
            role="button"
            tabindex="0"
            @click="openFilePicker"
            @keydown.enter.prevent="openFilePicker"
            @keydown.space.prevent="openFilePicker"
            @dragenter.prevent="dragOver = !!currentProjectId"
            @dragover.prevent="dragOver = !!currentProjectId"
            @dragleave.prevent="dragOver = false"
            @drop.prevent="onDrop"
          >
            <div class="drop-icon" aria-hidden="true">
              <svg viewBox="0 0 48 48" fill="none">
                <rect
                  x="8"
                  y="10"
                  width="32"
                  height="28"
                  rx="4"
                  stroke="currentColor"
                  stroke-width="2"
                />
                <path
                  d="M18 22h12M24 16v12"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
            </div>
            <p class="drop-title">
              {{
                currentProjectId
                  ? "拖拽 SVG 到这里，或点击选择图标"
                  : "请先创建 / 选择项目"
              }}
            </p>
            <p class="drop-hint">
              选择后可自定义名称，并选择去除颜色或保留颜色
            </p>
          </div>

          <div v-if="iconCount || bootLoading" class="toolbar">
            <span class="toolbar-label">
              <i class="dot" aria-hidden="true"></i>
              {{ bootLoading ? "正在读取项目…" : `已缓存 ${iconCount} 个图标` }}
            </span>
            <button
              v-if="iconCount"
              type="button"
              class="link-btn"
              @click="clearIcons"
            >
              清空 SVG
            </button>
          </div>

          <ul v-if="iconCount" class="icon-grid">
            <li v-for="item in icons" :key="item.id" class="icon-card">
              <div class="icon-actions">
                <button
                  type="button"
                  class="recolor"
                  title="改色"
                  @click.stop="openColorDialog(item.name)"
                >
                  改色
                </button>
                <button
                  type="button"
                  class="remove"
                  title="删除"
                  @click.stop="removeIcon(item)"
                >
                  删除
                </button>
              </div>
              <div class="preview-wrap">
                <img :src="item.url" :alt="item.name" class="preview" />
              </div>
              <p class="icon-name" :title="item.name">{{ item.name }}</p>
            </li>
          </ul>
        </div>

        <p v-if="tipMsg" class="tip">{{ tipMsg }}</p>
        <p
          v-if="
            errorMsg &&
            !uploadDialogOpen &&
            !showCreateProject &&
            !colorDialogOpen
          "
          class="error"
        >
          {{ errorMsg }}
        </p>

        <div class="action-bar">
          <button
            type="button"
            class="primary"
            :disabled="!canConvert"
            @click="convertAndDownload"
          >
            <span class="primary-label">
              {{ loading ? "正在生成字体…" : `合并生成并下载 ZIP` }}
            </span>
            <span v-if="!loading && iconCount" class="primary-count">
              {{ iconCount }}
            </span>
          </button>
        </div>
      </section>

      <aside class="guide">
        <h3>怎么用</h3>
        <ol>
          <li>
            <div class="guide-body">
              <strong>建项目</strong>
              <span>小程序一个、H5 一个，互不干扰</span>
            </div>
          </li>
          <li>
            <div class="guide-body">
              <strong>传 SVG</strong>
              <span>
                落在
                <code>projects/项目名/svg/</code>
              </span>
            </div>
          </li>
          <li>
            <div class="guide-body">
              <strong>继续追加</strong>
              <span>同一项目上传会合并成一套字体</span>
            </div>
          </li>
          <li>
            <div class="guide-body">
              <strong>预览</strong>
              <span>
                解压后打开
                <code>demo_index.html</code>
              </span>
            </div>
          </li>
        </ol>
      </aside>
    </div>

    <div
      v-if="uploadDialogOpen"
      class="dialog-mask"
      @click.self="!submittingUpload && cancelUploadDialog()"
    >
      <div class="dialog" role="dialog" aria-modal="true">
        <header class="dialog-head">
          <h2>确认上传</h2>
          <button
            type="button"
            class="dialog-close"
            :disabled="submittingUpload"
            @click="cancelUploadDialog"
          >
            ×
          </button>
        </header>

        <p class="dialog-desc">
          已选择 {{ pendingUploads.length }} 个 SVG。可修改名称（将作为
          class：{{ classPrefix || "icon" }}-名称），再选择颜色处理方式提交。
        </p>

        <ul class="pending-list">
          <li
            v-for="(item, index) in pendingUploads"
            :key="item.url"
            class="pending-row"
            :class="{ conflict: !!pendingNameConflict(item.name, index) }"
          >
            <img :src="item.url" :alt="item.name" class="preview" />
            <label class="pending-name-field">
              <span>名称</span>
              <input
                v-model="item.name"
                type="text"
                :disabled="submittingUpload"
                placeholder="例如 print / home"
                @keyup.enter.prevent
              />
              <em class="pending-class">
                {{ classPrefix || "icon" }}-{{
                  sanitizeIconName(item.name) || "…"
                }}
              </em>
              <em
                v-if="pendingNameConflict(item.name, index)"
                class="pending-conflict"
              >
                {{ pendingNameConflict(item.name, index) }}
              </em>
            </label>
            <button
              type="button"
              class="pending-remove"
              :disabled="submittingUpload"
              @click="removePending(index)"
            >
              移除
            </button>
          </li>
        </ul>

        <p v-if="errorMsg && uploadDialogOpen" class="error dialog-error">
          {{ errorMsg }}
        </p>
        <p v-else-if="hasPendingNameConflict" class="error dialog-error">
          存在重名图标，请修改名称后再保存
        </p>

        <div class="dialog-hint">
          <p>
            <strong>去除颜色</strong>
            ：适合小程序 / CSS 改色的单色图标字体（推荐）
          </p>
          <p>
            <strong>保留颜色</strong>
            ：尽量保留原色；多色图标生成时会启用多色图层
          </p>
        </div>

        <footer class="dialog-actions">
          <button
            type="button"
            class="btn-outline"
            :disabled="
              submittingUpload ||
              !pendingUploads.length ||
              hasPendingNameConflict
            "
            @click="confirmUpload('strip')"
          >
            {{ submittingUpload ? "处理中…" : "去除颜色并提交" }}
          </button>
          <button
            type="button"
            class="btn-keep"
            :disabled="
              submittingUpload ||
              !pendingUploads.length ||
              hasPendingNameConflict
            "
            @click="confirmUpload('keep')"
          >
            {{ submittingUpload ? "处理中…" : "保留颜色并提交" }}
          </button>
        </footer>
      </div>
    </div>

    <div
      v-if="showCreateProject"
      class="dialog-mask"
      @click.self="!loading && closeCreateProject()"
    >
      <div class="dialog dialog-sm" role="dialog" aria-modal="true">
        <header class="dialog-head">
          <h2>新建项目</h2>
          <button
            type="button"
            class="dialog-close"
            :disabled="loading"
            @click="closeCreateProject"
          >
            ×
          </button>
        </header>
        <p class="dialog-desc">
          项目会单独建文件夹保存 SVG，与「当前项目」互不影响。
        </p>
        <label class="field">
          <span>项目名称</span>
          <input
            v-model="newProjectName"
            type="text"
            placeholder="例如 applet-wx / app-history-h5"
            :disabled="loading"
            autofocus
            @keyup.enter="createProject"
          />
        </label>
        <p v-if="errorMsg && showCreateProject" class="error dialog-error">
          {{ errorMsg }}
        </p>
        <footer class="dialog-actions">
          <button
            type="button"
            class="btn-outline"
            :disabled="loading"
            @click="closeCreateProject"
          >
            取消
          </button>
          <button
            type="button"
            class="btn-keep"
            :disabled="loading || !newProjectName.trim()"
            @click="createProject"
          >
            {{ loading ? "创建中…" : "创建并进入" }}
          </button>
        </footer>
      </div>
    </div>

    <div
      v-if="colorDialogOpen"
      class="dialog-mask"
      @click.self="!submittingColor && closeColorDialog()"
    >
      <div class="dialog dialog-sm" role="dialog" aria-modal="true">
        <header class="dialog-head">
          <h2>{{ colorDialogTitle }}</h2>
          <button
            type="button"
            class="dialog-close"
            :disabled="submittingColor"
            @click="closeColorDialog"
          >
            ×
          </button>
        </header>
        <p class="dialog-desc">
          会直接改写项目里的 SVG 文件。选固定色可在预览中看到效果；选
          currentColor 便于生成后用 CSS / 小程序改色。
        </p>

        <div class="color-modes">
          <button
            type="button"
            class="mode-chip"
            :class="{ active: paintMode === 'solid' }"
            :disabled="submittingColor"
            @click="paintMode = 'solid'"
          >
            固定颜色
          </button>
          <button
            type="button"
            class="mode-chip"
            :class="{ active: paintMode === 'current' }"
            :disabled="submittingColor"
            @click="paintMode = 'current'"
          >
            currentColor
          </button>
        </div>

        <div v-if="paintMode === 'solid'" class="color-picker-block">
          <label class="field">
            <span>颜色</span>
            <div class="color-row">
              <input
                v-model="paintColor"
                type="color"
                class="color-swatch"
                :disabled="submittingColor"
              />
              <input
                v-model="paintColor"
                type="text"
                placeholder="#152028"
                :disabled="submittingColor"
                @keyup.enter="confirmRecolor"
              />
            </div>
          </label>
          <div class="preset-row" aria-label="常用色">
            <button
              v-for="hex in COLOR_PRESETS"
              :key="hex"
              type="button"
              class="preset-dot"
              :style="{ background: hex }"
              :title="hex"
              :disabled="submittingColor"
              @click="pickPreset(hex)"
            />
          </div>
          <div class="color-preview-box" :style="{ color: paintColor }">
            <span class="color-preview-icon" aria-hidden="true">◆</span>
            <span>预览色 {{ paintColor }}</span>
          </div>
        </div>

        <p v-else class="dialog-hint color-current-hint">
          将填充/描边统一为
          <code>currentColor</code>
          。用
          <code>&lt;img&gt;</code>
          预览时通常显示为黑色；放入页面后可通过
          <code>color</code>
          控制。
        </p>

        <p v-if="errorMsg && colorDialogOpen" class="error dialog-error">
          {{ errorMsg }}
        </p>

        <footer class="dialog-actions">
          <button
            type="button"
            class="btn-outline"
            :disabled="submittingColor"
            @click="closeColorDialog"
          >
            取消
          </button>
          <button
            type="button"
            class="btn-keep"
            :disabled="submittingColor"
            @click="confirmRecolor"
          >
            {{ submittingColor ? "处理中…" : "应用改色" }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page {
  --ink: #152028;
  --muted: #5a6b7a;
  --line: rgba(21, 32, 40, 0.1);
  --paper: rgba(255, 255, 255, 0.82);
  --accent: #0d7a6f;
  --accent-deep: #0a5c54;
  --accent-soft: #d8f3ef;
  --danger: #c0392b;
  --warn-bg: #fff4e8;
  --radius: 16px;
  --font-ui: "Sora", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-display: "Fraunces", "Songti SC", Georgia, serif;

  position: relative;
  isolation: isolate;
  min-height: 100vh;
  padding: 48px 24px 80px;
  color: var(--ink);
  background:
    radial-gradient(ellipse 70% 50% at 8% -10%, #b8e8e0 0%, transparent 55%),
    radial-gradient(ellipse 55% 40% at 100% 0%, #ffe0b8 0%, transparent 50%),
    linear-gradient(165deg, #f3f7f6 0%, #e8f0ee 45%, #f6f1ea 100%);
  font-family: var(--font-ui);
}

.bg-grid {
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.35;
  background-image:
    linear-gradient(rgba(21, 32, 40, 0.04) 1px, transparent 1px),
    linear-gradient(90deg, rgba(21, 32, 40, 0.04) 1px, transparent 1px);
  background-size: 28px 28px;
  mask-image: linear-gradient(180deg, #000 0%, transparent 78%);
}

.hero {
  max-width: 1040px;
  margin: 0 auto 32px;
  animation: rise 0.55s ease both;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.brand-mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--ink);
  color: #e8fff9;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.02em;
  box-shadow: 0 8px 20px rgba(13, 122, 111, 0.25);
}

.brand {
  margin: 0;
  font-size: 13px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent-deep);
  font-weight: 600;
}

.title {
  margin: 0 0 12px;
  font-family: var(--font-display);
  font-size: clamp(30px, 4.5vw, 44px);
  line-height: 1.15;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.desc {
  margin: 0;
  max-width: 560px;
  color: var(--muted);
  line-height: 1.65;
  font-size: 15px;
}

.desc code,
.folder-path code,
.guide code {
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.75);
  border: 1px solid var(--line);
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 12px;
  color: var(--ink);
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 20px;
  max-width: 1040px;
  margin: 0 auto;
  align-items: start;
  animation: rise 0.65s 0.06s ease both;
}

.panel {
  padding: 8px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--paper);
  backdrop-filter: blur(12px);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.7) inset,
    0 18px 40px rgba(21, 32, 40, 0.06);
}

.section {
  padding: 22px 22px 20px;
}

.section + .section {
  margin-top: 0;
  border-top: 1px solid var(--line);
}

.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.section-head h2 {
  margin: 0 0 4px;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.section-head p {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
  line-height: 1.4;
}

.project-bar {
  display: flex;
  gap: 10px;
  align-items: end;
  margin-bottom: 12px;
}

.grow {
  flex: 1;
  min-width: 0;
}

.folder-path {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}

.path-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-size: 11px;
  font-weight: 600;
}

.path-sep {
  opacity: 0.4;
}

.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}

.field input,
.field select,
.pending-name-field input {
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  color: var(--ink);
  font-family: inherit;
  font-size: 14px;
  outline: none;
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.field input:focus,
.field select:focus,
.pending-name-field input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(13, 122, 111, 0.15);
}

.field input:disabled,
.field select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  background: #f3f6f5;
}

.secondary,
.ghost-btn,
.btn-outline,
.btn-keep,
.primary,
.link-btn,
.dialog-close,
.pending-remove,
.recolor,
.remove,
.mode-chip {
  font-family: inherit;
}

.secondary {
  height: 40px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--ink);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition:
    transform 0.15s ease,
    background 0.15s ease;
}

.secondary:hover:not(:disabled) {
  background: #243542;
  transform: translateY(-1px);
}

.secondary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ghost-btn {
  height: 42px;
  padding: 0 14px;
  border: 1px solid #f0c7c1;
  border-radius: 10px;
  background: #fff8f7;
  color: var(--danger);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease;
}

.ghost-btn:hover:not(:disabled) {
  background: #ffeceb;
}

.dropzone {
  position: relative;
  display: grid;
  place-items: center;
  gap: 6px;
  min-height: 168px;
  padding: 28px 20px;
  border: 1.5px dashed rgba(13, 122, 111, 0.35);
  border-radius: 14px;
  background: linear-gradient(
    180deg,
    rgba(216, 243, 239, 0.45),
    rgba(255, 255, 255, 0.5)
  );
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background 0.2s ease,
    transform 0.2s ease;
}

.dropzone:hover:not(.disabled) {
  border-color: var(--accent);
  transform: translateY(-1px);
}

.dropzone.active {
  border-color: var(--accent);
  border-style: solid;
  background: var(--accent-soft);
  box-shadow: 0 0 0 4px rgba(13, 122, 111, 0.12);
}

.dropzone.disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.file-input-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.drop-icon {
  width: 48px;
  height: 48px;
  margin-bottom: 4px;
  color: var(--accent-deep);
}

.drop-icon svg {
  width: 100%;
  height: 100%;
}

.drop-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  text-align: center;
}

.drop-hint {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
  text-align: center;
  max-width: 320px;
  line-height: 1.45;
}

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin: 18px 0 12px;
  font-size: 13px;
  color: var(--muted);
}

.toolbar-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 500;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(13, 122, 111, 0.18);
}

.link-btn {
  border: 0;
  background: transparent;
  color: var(--danger);
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  padding: 4px 0;
}

.link-btn:hover {
  text-decoration: underline;
}

.icon-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.icon-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 10px 12px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid var(--line);
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.icon-card:hover {
  transform: translateY(-2px);
  border-color: rgba(13, 122, 111, 0.35);
  box-shadow: 0 10px 24px rgba(21, 32, 40, 0.08);
}

.icon-actions {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 1;
  display: flex;
  gap: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.icon-card:hover .icon-actions,
.icon-card:focus-within .icon-actions {
  opacity: 1;
  pointer-events: auto;
}

.preview-wrap {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 12px;
  background:
    linear-gradient(45deg, #e8eeec 25%, transparent 25%) 0 0 / 8px 8px,
    linear-gradient(-45deg, #e8eeec 25%, transparent 25%) 0 4px / 8px 8px,
    linear-gradient(45deg, transparent 75%, #e8eeec 75%) 0 4px / 8px 8px,
    linear-gradient(-45deg, transparent 75%, #e8eeec 75%) 4px 0 / 8px 8px,
    #f7faf9;
}

.preview {
  width: 32px;
  height: 32px;
  object-fit: contain;
}

.icon-name {
  margin: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--muted);
}

.recolor,
.remove {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  color: #fff;
  font-size: 11px;
  line-height: 22px;
  cursor: pointer;
}

.recolor {
  background: rgba(13, 122, 111, 0.95);
}

.remove {
  background: rgba(192, 57, 43, 0.95);
}

.tip {
  margin: 16px 22px 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-size: 13px;
  line-height: 1.5;
}

.error {
  margin: 12px 22px 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: #fff1ef;
  color: var(--danger);
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-line;
}

.action-bar {
  padding: 16px 22px 22px;
}

.primary {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  height: 50px;
  border: 0;
  border-radius: 12px;
  background: linear-gradient(
    135deg,
    var(--accent) 0%,
    var(--accent-deep) 100%
  );
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 10px 24px rgba(13, 122, 111, 0.28);
  transition:
    transform 0.15s ease,
    box-shadow 0.15s ease,
    opacity 0.15s ease;
}

.primary:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 14px 28px rgba(13, 122, 111, 0.34);
}

.primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  box-shadow: none;
}

.primary-count {
  display: inline-grid;
  place-items: center;
  min-width: 26px;
  height: 26px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  font-size: 12px;
  font-weight: 700;
}

.guide {
  position: sticky;
  top: 24px;
  padding: 22px 20px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(10px);
  box-shadow: 0 12px 28px rgba(21, 32, 40, 0.05);
}

.guide h3 {
  margin: 0 0 14px;
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 700;
}

.guide ol {
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;
}

.guide li {
  counter-increment: step;
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  padding: 12px 0;
  border-top: 1px solid var(--line);
  font-size: 13px;
  color: var(--muted);
  line-height: 1.55;
}

.guide li:first-child {
  border-top: 0;
  padding-top: 0;
}

.guide li::before {
  content: counter(step);
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-size: 11px;
  font-weight: 700;
}

.guide-body {
  min-width: 0;
}

.guide-body strong {
  display: block;
  margin-bottom: 4px;
  color: var(--ink);
  font-size: 13px;
}

.guide-body span {
  display: block;
}

.guide-body code {
  word-break: break-all;
}

.dialog-mask {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(12, 22, 28, 0.48);
  backdrop-filter: blur(4px);
  animation: fade 0.18s ease both;
}

.dialog {
  width: min(560px, 100%);
  max-height: min(90vh, 720px);
  overflow: auto;
  padding: 28px 28px 24px;
  border-radius: 16px;
  background: #fff;
  border: 1px solid var(--line);
  box-shadow: 0 24px 60px rgba(12, 22, 28, 0.22);
  animation: pop 0.22s ease both;
}

.dialog-sm {
  width: min(400px, 100%);
  padding: 28px 28px 24px;
}

.dialog-sm .field {
  margin-bottom: 20px;
}

.dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.dialog-head h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 700;
}

.dialog-close {
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 8px;
  background: #f3f6f5;
  color: var(--muted);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.dialog-close:hover {
  background: #e8eeec;
  color: var(--ink);
}

.dialog-desc {
  margin: 0 0 22px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
}

.pending-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 0 16px;
  padding: 0;
  list-style: none;
  max-height: 320px;
  overflow: auto;
}

.pending-row {
  display: grid;
  grid-template-columns: 48px 1fr auto;
  gap: 12px;
  align-items: center;
  padding: 10px 12px;
  border-radius: 12px;
  background: #f6faf9;
  border: 1px solid var(--line);
}

.pending-row.conflict {
  border-color: #f0c7c1;
  background: #fff8f7;
}

.pending-row .preview {
  width: 40px;
  height: 40px;
  object-fit: contain;
  padding: 4px;
  border-radius: 10px;
  background: #fff;
  border: 1px solid var(--line);
}

.pending-name-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: var(--muted);
}

.pending-class {
  font-style: normal;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
  color: #7a8b98;
}

.pending-conflict {
  font-style: normal;
  font-size: 12px;
  font-weight: 600;
  color: var(--danger);
}

.pending-remove {
  border: 0;
  background: transparent;
  color: var(--danger);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.pending-remove:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.dialog-error {
  margin: 0 0 16px;
  padding: 10px 12px;
}

.dialog-hint {
  margin-bottom: 20px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--warn-bg);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.dialog-hint p {
  margin: 0;
}

.dialog-hint p + p {
  margin-top: 6px;
}

.dialog-hint strong {
  color: var(--ink);
}

.dialog-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 4px;
}

.color-modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 18px;
}

.mode-chip {
  height: 38px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}

.mode-chip.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-deep);
}

.color-picker-block {
  margin-bottom: 18px;
}

.color-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.color-swatch {
  width: 42px;
  height: 42px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  cursor: pointer;
  flex-shrink: 0;
}

.color-row input[type="text"] {
  flex: 1;
  min-width: 0;
}

.preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.preset-dot {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid rgba(21, 32, 40, 0.12);
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
}

.preset-dot:hover {
  transform: scale(1.08);
}

.color-preview-box {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f4f8f7;
  font-size: 12px;
  font-weight: 500;
}

.color-preview-icon {
  font-size: 16px;
  line-height: 1;
}

.color-current-hint {
  margin-bottom: 18px;
}

.color-current-hint code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.8);
  border: 1px solid var(--line);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
}

.btn-outline,
.btn-keep {
  height: 44px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition:
    transform 0.15s ease,
    opacity 0.15s ease;
}

.btn-outline {
  border: 1px solid var(--line);
  background: #fff;
  color: var(--ink);
}

.btn-outline:hover:not(:disabled) {
  background: #f6faf9;
}

.btn-keep {
  border: 0;
  background: linear-gradient(
    135deg,
    var(--accent) 0%,
    var(--accent-deep) 100%
  );
  color: #fff;
}

.btn-keep:hover:not(:disabled) {
  transform: translateY(-1px);
}

.btn-outline:disabled,
.btn-keep:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes pop {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (max-width: 860px) {
  .layout {
    grid-template-columns: 1fr;
  }

  .guide {
    position: static;
    order: 2;
  }
}

@media (max-width: 640px) {
  .page {
    padding: 28px 14px 56px;
  }

  .fields,
  .project-bar {
    grid-template-columns: 1fr;
    flex-direction: column;
    align-items: stretch;
  }

  .section-head {
    flex-direction: column;
    align-items: stretch;
  }

  .section {
    padding: 18px 16px;
  }

  .action-bar {
    padding: 12px 16px 18px;
  }

  .dialog-actions {
    grid-template-columns: 1fr;
  }
}
</style>
