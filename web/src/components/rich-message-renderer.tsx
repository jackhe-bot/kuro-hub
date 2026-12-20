import React, { useMemo, useState } from "react";
import {
  Badge,
  Button,
  CopyButton,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  cn,
} from "@/components/ui";
import { fmtBytes, safeUrl } from "@/lib/format";
import {
  buildStandaloneMermaidSvg,
  detectMermaidDiagramType,
  renderMermaidToSvg,
} from "@/lib/mermaid-lite";
import {
  ArrowSquareOutIcon,
  ArrowsOutIcon,
  CaretDownIcon,
  CaretRightIcon,
  CodeIcon,
  DeviceMobileIcon,
  DownloadSimpleIcon,
  EyeIcon,
  FileIcon,
  FilmStripIcon,
  ImageIcon,
  LightningIcon,
  MonitorIcon,
  SparkleIcon,
} from "@phosphor-icons/react";

export interface ExtractedSkillTag {
  command: string;
  title: string;
}

export interface StrippedSkillResult {
  text: string;
  skills: ExtractedSkillTag[];
  skillTitles: Map<string, string>;
}

/**
 * Strips `[Skill /cmd（中文名）：...]` hidden instruction boilerplate while preserving
 * nested brackets inside the prompt body, returning clean text + extracted CJK skill pills.
 */
export function stripSkillPromptNotes(rawText: string): StrippedSkillResult {
  const src = String(rawText || "");
  if (!src || !src.includes("[Skill ")) {
    return { text: src, skills: [], skillTitles: new Map() };
  }
  const skills: ExtractedSkillTag[] = [];
  const skillTitles = new Map<string, string>();
  const seen = new Set<string>();
  const headerRe =
    /(?:\r?\n){0,2}\[Skill\s+(\/[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,24})(?:（([^）\r\n]{1,80})）|\(([^)\r\n]{1,80})\))?[：:]/g;

  let out = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(src)) !== null) {
    const startIdx = match.index;
    if (startIdx < cursor) continue;
    const cmd = String(match[1] || "").trim();
    const title = String(match[2] || match[3] || "").trim();
    const bodyStart = headerRe.lastIndex;
    let depth = 1;
    let endIdx = -1;
    for (let i = bodyStart; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          endIdx = i + 1;
          break;
        }
      }
    }
    if (endIdx < 0) continue;
    out += src.slice(cursor, startIdx);
    cursor = endIdx;
    headerRe.lastIndex = endIdx;
    if (cmd) {
      const key = cmd.toLowerCase();
      if (title && !skillTitles.has(key)) skillTitles.set(key, title);
      if (!seen.has(key)) {
        seen.add(key);
        skills.push({ command: cmd, title });
      }
    }
  }
  if (cursor === 0) {
    return { text: src, skills: [], skillTitles };
  }
  out += src.slice(cursor);
  const cleaned = out.replace(/(?:\r?\n){3,}/g, "\n\n").trim();
  return { text: cleaned, skills, skillTitles };
}

export interface RichAttachment {
  id?: string;
  label?: string;
  title?: string;
  filename?: string;
  category?: string;
  mimeType?: string;
  sizeBytes?: number;
  previewUrl?: string;
}

export interface RichMessageRendererProps {
  content: string;
  attachments?: RichAttachment[];
  compact?: boolean;
  className?: string;
  stripSkills?: boolean;
}

function isSafeMediaSrc(url?: string | null): string {
  const trimmed = String(url || "").trim();
  if (!trimmed) return "";
  if (/^(?:https?:\/\/|\/api\/|\/assets\/|\/icon-|data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,)/i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

function isVideoUrl(url: string, mime?: string): boolean {
  if (mime && mime.toLowerCase().startsWith("video/")) return true;
  return /\.(?:mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(url);
}

function isImageUrl(url: string, mime?: string): boolean {
  if (mime && mime.toLowerCase().startsWith("image/")) return true;
  if (/^data:image\//i.test(url)) return true;
  return /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:[?#].*)?$/i.test(url);
}

function extractHtmlTitle(code: string, fallback: string): string {
  const m = code.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m && m[1]) {
    const clean = m[1].replace(/\s+/g, " ").trim().slice(0, 64);
    if (clean) return clean;
  }
  return fallback;
}

function normalizePreviewDoc(lang: string, rawCode: string): { doc: string; isSvg: boolean; ext: string } {
  const code = String(rawCode || "").trim();
  if (lang === "svg" || (!/<html[\s>]/i.test(code) && /^<svg[\s>]/i.test(code))) {
    const doc = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;min-height:100%;display:flex;align-items:center;justify-content:center;background:#ffffff;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${code}</body></html>`;
    return { doc, isSvg: true, ext: "svg" };
  }
  if (/<!doctype\s+html/i.test(code) || /<html[\s>]/i.test(code)) {
    return { doc: code, isSvg: false, ext: "html" };
  }
  const doc = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#ffffff;color:#18181b;box-sizing:border-box;}</style></head><body>${code}</body></html>`;
  return { doc, isSvg: false, ext: "html" };
}

function openSandboxedDocInNewTab(doc: string, title: string) {
  const escapedSrcdoc = doc
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const safeTitle = title.replace(/[<>&"]/g, "");
  const shell = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fff;}</style></head><body><iframe sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerpolicy="no-referrer" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="${escapedSrcdoc}"></iframe></body></html>`;
  try {
    const blobUrl = URL.createObjectURL(new Blob([shell], { type: "text/html;charset=utf-8" }));
    window.open(blobUrl, "_blank", "noopener,noreferrer");
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    }, 60_000);
  } catch {
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(shell)}`;
    window.open(dataUrl, "_blank", "noopener,noreferrer");
  }
}

function downloadBlobText(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// =============================================================================
// Sub-Components: Mermaid Card, Sandboxed HTML/SVG Preview Card, Code Block
// =============================================================================

const MERMAID_SCOPED_STYLES = `
.kuro-mmd-stage svg.ac-mermaid-svg { max-width: 100%; height: auto; display: block; margin: 0 auto; font-family: var(--font-sans, system-ui, sans-serif); }
.kuro-mmd-stage .mmd-node-shape { fill: var(--card); stroke: var(--input); stroke-width: 1.4; }
.kuro-mmd-stage .mmd-node-shape.is-decision { fill: var(--info-soft); stroke: var(--info-border); }
.kuro-mmd-stage .mmd-node-shape.is-stadium { fill: var(--muted); stroke: var(--input); }
.kuro-mmd-stage .mmd-node-txt { fill: var(--foreground); font-size: 13px; font-weight: 500; }
.kuro-mmd-stage .mmd-edge { stroke: var(--muted-foreground); }
.kuro-mmd-stage .mmd-arrow-head { fill: var(--muted-foreground); }
.kuro-mmd-stage .mmd-edge-bg { fill: var(--background); stroke: var(--border); stroke-width: 1; }
.kuro-mmd-stage .mmd-edge-txt { fill: var(--muted-foreground); font-size: 11px; }
.kuro-mmd-stage .mmd-seq-life { stroke: var(--input); stroke-width: 1.2; }
`;

function MermaidCard({ code }: { code: string }) {
  const [mode, setMode] = useState<"diagram" | "source">("diagram");
  const svgMarkup = useMemo(() => renderMermaidToSvg(code), [code]);
  const kindLabel = useMemo(() => detectMermaidDiagramType(code), [code]);

  if (!svgMarkup) {
    return <CodeBlockCard lang="mermaid" code={code} />;
  }

  function handleDownloadSvg() {
    const isDark = document.documentElement.classList.contains("dark");
    const standalone = buildStandaloneMermaidSvg(svgMarkup, isDark);
    downloadBlobText(standalone, `mermaid-${Date.now()}.svg`, "image/svg+xml;charset=utf-8");
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-border bg-card">
      <style>{MERMAID_SCOPED_STYLES}</style>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <Badge variant="info" rounded="default">
            Mermaid · {kindLabel}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant={mode === "diagram" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setMode("diagram")}
          >
            图表
          </Button>
          <Button
            variant={mode === "source" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setMode("source")}
          >
            源码
          </Button>
          <Button variant="ghost" size="xs" onClick={handleDownloadSvg} title="下载 SVG 矢量图">
            <DownloadSimpleIcon size={13} />
            <span>SVG</span>
          </Button>
          <CopyButton value={code} size="xs" variant="ghost">
            复制
          </CopyButton>
        </div>
      </div>

      {mode === "diagram" ? (
        <div
          className="kuro-mmd-stage overflow-x-auto bg-background/60 p-4"
          // SVG is generated deterministically by our CSP-safe zero-script mermaid-lite.ts
          dangerouslySetInnerHTML={{ __html: svgMarkup }}
        />
      ) : (
        <pre className="overflow-x-auto bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

function SandboxedHtmlPreviewCard({
  lang,
  code,
  titleHint,
  previewUrl,
}: {
  lang: string;
  code: string;
  titleHint?: string;
  previewUrl?: string;
}) {
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [collapsed, setCollapsed] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  const normalized = useMemo(() => normalizePreviewDoc(lang, code), [lang, code]);
  const title = useMemo(
    () => titleHint || extractHtmlTitle(code, normalized.isSvg ? "SVG 矢量预览" : "交互式 HTML 预览"),
    [code, titleHint, normalized.isSvg]
  );

  function handleDownload() {
    if (previewUrl) {
      const a = document.createElement("a");
      a.href = `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}download=1`;
      a.download = `${title}.${normalized.ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    const content = normalized.isSvg ? code : normalized.doc;
    const mime = normalized.isSvg ? "image/svg+xml;charset=utf-8" : "text/html;charset=utf-8";
    downloadBlobText(content, `preview-${Date.now()}.${normalized.ext}`, mime);
  }

  function handleOpenNewTab() {
    if (previewUrl) {
      window.open(previewUrl, "_blank", "noopener,noreferrer");
      return;
    }
    openSandboxedDocInNewTab(normalized.doc, title);
  }

  const iframeProps = previewUrl
    ? { src: previewUrl }
    : { srcDoc: normalized.doc };

  return (
    <>
      <div className="my-3 overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={collapsed ? "展开预览" : "收起预览"}
            >
              {collapsed ? <CaretRightIcon size={13} /> : <CaretDownIcon size={13} />}
            </button>
            <Badge variant={normalized.isSvg ? "secondary" : "info"} rounded="default">
              {normalized.isSvg ? "SVG 预览" : "实时预览"}
            </Badge>
            <span className="truncate text-xs font-medium text-foreground" title={title}>
              {title}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {viewMode === "preview" && !collapsed && (
              <div className="mr-1 inline-flex items-center rounded-md border border-border bg-background p-0.5">
                <button
                  type="button"
                  onClick={() => setViewport("desktop")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                    viewport === "desktop"
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  title="桌面宽屏预览"
                >
                  <MonitorIcon size={12} />
                  <span>桌面</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewport("mobile")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                    viewport === "mobile"
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  title="手机端 390px 预览"
                >
                  <DeviceMobileIcon size={12} />
                  <span>390px</span>
                </button>
              </div>
            )}

            {code && (
              <Button
                variant={viewMode === "source" ? "secondary" : "ghost"}
                size="xs"
                onClick={() => {
                  setCollapsed(false);
                  setViewMode((m) => (m === "preview" ? "source" : "preview"));
                }}
              >
                {viewMode === "preview" ? <CodeIcon size={13} /> : <EyeIcon size={13} />}
                <span>{viewMode === "preview" ? "源码" : "预览"}</span>
              </Button>
            )}

            {code && (
              <CopyButton value={code} size="xs" variant="ghost">
                复制
              </CopyButton>
            )}

            <Button variant="ghost" size="xs" onClick={handleDownload} title="下载文件">
              <DownloadSimpleIcon size={13} />
              <span>下载</span>
            </Button>

            <Button
              variant="ghost"
              size="xs"
              onClick={() => setFullscreenOpen(true)}
              title="全屏交互预览"
            >
              <ArrowsOutIcon size={13} />
              <span>全屏</span>
            </Button>

            <Button variant="ghost" size="xs" onClick={handleOpenNewTab} title="在新标签页打开">
              <ArrowSquareOutIcon size={13} />
              <span>新标签</span>
            </Button>
          </div>
        </div>

        {!collapsed &&
          (viewMode === "preview" ? (
            <div className="flex justify-center bg-muted/25 p-2.5">
              <div
                className={cn(
                  "overflow-hidden rounded-lg border border-border bg-white transition-[width] duration-200",
                  viewport === "mobile" ? "w-[390px] max-w-full" : "w-full"
                )}
              >
                <iframe
                  {...iframeProps}
                  title={title}
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  referrerPolicy="no-referrer"
                  className={cn(
                    "block w-full border-0 bg-white",
                    viewport === "mobile" ? "h-[540px]" : "h-[380px]"
                  )}
                />
              </div>
            </div>
          ) : (
            <pre className="max-h-[380px] overflow-auto bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground">
              <code>{code}</code>
            </pre>
          ))}
      </div>

      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent size="xl" className="sm:max-w-[92vw]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <Badge variant="info" rounded="default">
                全屏预览
              </Badge>
              <span className="truncate">{title}</span>
              <div className="ml-auto flex items-center gap-1.5">
                <Button
                  variant={viewport === "desktop" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setViewport("desktop")}
                >
                  <MonitorIcon size={13} />
                  桌面
                </Button>
                <Button
                  variant={viewport === "mobile" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setViewport("mobile")}
                >
                  <DeviceMobileIcon size={13} />
                  390px
                </Button>
                <Button variant="outline" size="xs" onClick={handleOpenNewTab}>
                  <ArrowSquareOutIcon size={13} />
                  新标签
                </Button>
              </div>
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="flex justify-center bg-muted/25 p-3">
            <div
              className={cn(
                "overflow-hidden rounded-lg border border-border bg-white transition-[width] duration-200",
                viewport === "mobile" ? "w-[390px] max-w-full" : "w-full"
              )}
            >
              <iframe
                {...iframeProps}
                title={`${title} (全屏)`}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
                referrerPolicy="no-referrer"
                className="block h-[74vh] w-full border-0 bg-white"
              />
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CodeBlockCard({ lang, code }: { lang: string; code: string }) {
  const displayLang = lang ? lang.toLowerCase() : "text";
  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-border bg-muted/30">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {displayLang}
        </span>
        <CopyButton value={code} size="xs" variant="ghost">
          复制
        </CopyButton>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

// =============================================================================
// Markdown Block & Inline Tokenizer (Zero-Dep, Safe React Elements)
// =============================================================================

type MdBlock =
  | { type: "code"; lang: string; code: string }
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "blockquote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: Array<{ text: string; checked?: boolean | null }> }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "paragraph"; text: string };

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length >= 2 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = String(raw || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (handles unclosed fences during SSE streaming)
    const fenceMatch = line.match(/^(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const fenceChar = fenceMarker[0];
      const fenceLen = fenceMarker.length;
      const lang = (fenceMatch[2] || "").trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s*${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Heading
    const headMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headMatch) {
      blocks.push({ type: "heading", level: headMatch[1].length, text: headMatch[2] });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", lines: qLines });
      continue;
    }

    // Unordered / Ordered list
    const ulMatch = line.match(/^\s*[-*+•]\s+(.*)$/);
    const olMatch = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: Array<{ text: string; checked?: boolean | null }> = [];
      const itemRe = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+•]\s+(.*)$/;
      while (i < lines.length) {
        const m = lines[i].match(itemRe);
        if (!m) break;
        let itemText = m[1];
        let checked: boolean | null = null;
        if (!ordered) {
          const taskM = itemText.match(/^\[([ xX])\]\s+(.*)$/);
          if (taskM) {
            checked = taskM[1].toLowerCase() === "x";
            itemText = taskM[2];
          }
        }
        items.push({ text: itemText, checked });
        i += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^(`{3,}|~{3,})/.test(next) ||
        /^#{1,6}\s+/.test(next) ||
        /^\s*>\s?/.test(next) ||
        /^\s*[-*+•]\s+/.test(next) ||
        /^\s*\d+[.)]\s+/.test(next) ||
        /^(?:[-*_]\s*){3,}$/.test(nextTrim) ||
        (nextTrim.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

function shouldRenderHtmlPreview(lang: string, code: string): boolean {
  if (lang === "svg") return /<svg[\s>]/i.test(code);
  if (lang === "html" || lang === "htm") {
    const trimmed = code.trim();
    return (
      trimmed.length >= 40 &&
      (/<!doctype\s+html/i.test(trimmed) ||
        /<(?:html|body|div|section|main|header|canvas|svg|table|style|script)\b/i.test(trimmed))
    );
  }
  return false;
}

function renderInlineNodes(
  text: string,
  onOpenImage: (src: string, alt: string) => void,
  keyPrefix = "in"
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Combined inline token regex:
  // 1: inline code `...`
  // 2: image ![alt](url)
  // 3: link [label](url)
  // 4: bold **...** or __...__
  // 5: strikethrough ~~...~~
  // 6: italic *...*
  // 7: @mention
  const tokenRe =
    /(`[^`\n]+`)|(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*|__([^_\n]+)__)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)|((?:^|(?<=[\s(（【「]))@[\u4e00-\u9fa5A-Za-z0-9_-]{1,24})/g;

  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }

    const k = `${keyPrefix}-${idx++}`;
    if (match[1]) {
      const codeVal = match[1].slice(1, -1);
      nodes.push(
        <code
          key={k}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {codeVal}
        </code>
      );
    } else if (match[2]) {
      const alt = match[3] || "图片";
      const rawSrc = match[4] || "";
      const safeSrc = isSafeMediaSrc(rawSrc);
      if (safeSrc && isVideoUrl(safeSrc)) {
        nodes.push(
          <span key={k} className="my-2 block max-w-md overflow-hidden rounded-lg border border-border bg-black">
            <video src={safeSrc} controls preload="metadata" className="max-h-72 w-full" />
          </span>
        );
      } else if (safeSrc) {
        nodes.push(
          <button
            key={k}
            type="button"
            onClick={() => onOpenImage(safeSrc, alt)}
            className="group my-2 block max-w-sm overflow-hidden rounded-lg border border-border bg-muted/30 text-left transition-colors hover:border-foreground/30"
          >
            <img
              src={safeSrc}
              alt={alt}
              loading="lazy"
              className="max-h-72 w-auto max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
            />
            {alt && alt !== "图片" && (
              <span className="block truncate border-t border-border bg-card px-2.5 py-1 text-[11px] text-muted-foreground">
                {alt}
              </span>
            )}
          </button>
        );
      } else {
        nodes.push(
          <span key={k} className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            <ImageIcon size={12} />
            {alt}
          </span>
        );
      }
    } else if (match[5]) {
      const label = match[6];
      const rawHref = match[7];
      const href = safeUrl(rawHref);
      if (href === "#") {
        nodes.push(
          <span key={k} className="font-medium text-foreground underline decoration-border underline-offset-2">
            {label}
          </span>
        );
      } else {
        nodes.push(
          <a
            key={k}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-info-soft-foreground underline decoration-info-border underline-offset-2 hover:opacity-85"
          >
            {label}
          </a>
        );
      }
    } else if (match[8]) {
      const boldText = match[9] ?? match[10] ?? "";
      nodes.push(
        <strong key={k} className="font-semibold text-foreground">
          {renderInlineNodes(boldText, onOpenImage, `${k}-b`)}
        </strong>
      );
    } else if (match[11]) {
      nodes.push(
        <del key={k} className="text-muted-foreground line-through">
          {match[12]}
        </del>
      );
    } else if (match[13]) {
      nodes.push(
        <em key={k} className="italic">
          {match[14]}
        </em>
      );
    } else if (match[15]) {
      nodes.push(
        <span
          key={k}
          className="inline-flex items-center rounded-md bg-info-soft px-1.5 py-0.5 text-[0.9em] font-medium text-info-soft-foreground"
        >
          {match[15]}
        </span>
      );
    }

    last = match.index + match[0].length;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function renderMultilineInline(
  text: string,
  onOpenImage: (src: string, alt: string) => void,
  keyPrefix: string
): React.ReactNode {
  const lines = text.split("\n");
  return lines.map((line, i) => (
    <React.Fragment key={`${keyPrefix}-l${i}`}>
      {i > 0 && <br />}
      {renderInlineNodes(line, onOpenImage, `${keyPrefix}-l${i}`)}
    </React.Fragment>
  ));
}

// =============================================================================
// Main Export: RichMessageRenderer
// =============================================================================

export function RichMessageRenderer({
  content,
  attachments,
  compact = false,
  className,
  stripSkills = true,
}: RichMessageRendererProps) {
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  const stripped = useMemo(
    () => (stripSkills ? stripSkillPromptNotes(content) : { text: content, skills: [], skillTitles: new Map() }),
    [content, stripSkills]
  );

  const blocks = useMemo(() => parseMarkdownBlocks(stripped.text), [stripped.text]);

  const openImage = (src: string, alt: string) => {
    setLightbox({ src, alt });
  };

  const validAttachments = useMemo(
    () => (Array.isArray(attachments) ? attachments.filter(Boolean) : []),
    [attachments]
  );

  return (
    <div className={cn("min-w-0 space-y-2 text-sm leading-relaxed text-foreground break-words", compact && "text-[13px]", className)}>
      {stripped.skills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
          {stripped.skills.map((sk) => (
            <Badge key={sk.command} variant="info" rounded="full" className="gap-1">
              <SparkleIcon size={11} weight="fill" />
              <span className="font-mono text-[11px]">{sk.command}</span>
              {sk.title && <span className="opacity-85">· {sk.title}</span>}
            </Badge>
          ))}
        </div>
      )}

      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        switch (block.type) {
          case "code": {
            if (block.lang === "mermaid") {
              return <MermaidCard key={key} code={block.code} />;
            }
            if (shouldRenderHtmlPreview(block.lang, block.code)) {
              return <SandboxedHtmlPreviewCard key={key} lang={block.lang} code={block.code} />;
            }
            return <CodeBlockCard key={key} lang={block.lang} code={block.code} />;
          }

          case "heading": {
            const cls =
              block.level === 1
                ? "mt-3 text-base font-semibold tracking-tight text-foreground"
                : block.level === 2
                  ? "mt-3 text-[15px] font-semibold tracking-tight text-foreground"
                  : "mt-2 text-sm font-semibold text-foreground";
            return (
              <div key={key} className={cls}>
                {renderInlineNodes(block.text, openImage, key)}
              </div>
            );
          }

          case "hr":
            return <hr key={key} className="my-3 border-border" />;

          case "blockquote":
            return (
              <blockquote
                key={key}
                className="border-l-2 border-input bg-muted/30 py-1.5 pl-3 pr-2 text-muted-foreground rounded-r-md"
              >
                {renderMultilineInline(block.lines.join("\n"), openImage, key)}
              </blockquote>
            );

          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag
                key={key}
                className={cn(
                  "space-y-1 pl-5",
                  block.ordered ? "list-decimal" : "list-disc"
                )}
              >
                {block.items.map((item, j) => (
                  <li key={`${key}-${j}`} className={cn(item.checked !== null && item.checked !== undefined && "list-none -ml-4 flex items-start gap-2")}>
                    {item.checked !== null && item.checked !== undefined && (
                      <span
                        className={cn(
                          "mt-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded border text-[10px]",
                          item.checked
                            ? "border-success bg-success text-success-foreground"
                            : "border-input bg-background"
                        )}
                      >
                        {item.checked ? "✓" : ""}
                      </span>
                    )}
                    <span className={cn(item.checked && "text-muted-foreground line-through")}>
                      {renderInlineNodes(item.text, openImage, `${key}-${j}`)}
                    </span>
                  </li>
                ))}
              </Tag>
            );
          }

          case "table":
            return (
              <div key={key} className="my-2.5 overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                      {block.headers.map((h, ci) => (
                        <th key={`${key}-h-${ci}`} className="border-b border-border px-3 py-2 font-medium whitespace-nowrap">
                          {renderInlineNodes(h, openImage, `${key}-h-${ci}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border bg-card">
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r-${ri}`} className="hover:bg-muted/30">
                        {block.headers.map((_, ci) => (
                          <td key={`${key}-c-${ri}-${ci}`} className="px-3 py-2 align-top text-foreground tabular-nums">
                            {renderInlineNodes(row[ci] || "", openImage, `${key}-c-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case "paragraph":
            return (
              <p key={key} className="whitespace-pre-wrap">
                {renderMultilineInline(block.text, openImage, key)}
              </p>
            );
        }
      })}

      {/* Inline Attachments Gallery */}
      {validAttachments.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {validAttachments.map((att, idx) => {
            const url = isSafeMediaSrc(
              att.previewUrl || (att.id ? `/api/agent-chat/artifacts/${encodeURIComponent(att.id)}/content` : "")
            );
            const title = att.title || att.filename || att.label || "附件";
            const mime = att.mimeType || "";
            const isHtml = att.category === "html" || mime.includes("text/html") || /\.html?$/i.test(att.filename || "");

            if (isHtml && url) {
              return (
                <div key={att.id || idx} className="w-full">
                  <SandboxedHtmlPreviewCard lang="html" code="" titleHint={title} previewUrl={url} />
                </div>
              );
            }

            if (url && (att.category === "image" || isImageUrl(url, mime))) {
              return (
                <button
                  key={att.id || idx}
                  type="button"
                  onClick={() => openImage(url, title)}
                  className="group overflow-hidden rounded-lg border border-border bg-muted/30 text-left transition-colors hover:border-foreground/30"
                >
                  <img
                    src={url}
                    alt={title}
                    loading="lazy"
                    className="h-28 w-auto max-w-[220px] object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                  />
                  <div className="flex items-center justify-between gap-2 border-t border-border bg-card px-2 py-1 text-[11px] text-muted-foreground">
                    <span className="max-w-[140px] truncate">{title}</span>
                    {att.sizeBytes ? <span className="tabular-nums">{fmtBytes(att.sizeBytes)}</span> : null}
                  </div>
                </button>
              );
            }

            if (url && (att.category === "video" || isVideoUrl(url, mime))) {
              return (
                <div key={att.id || idx} className="w-full max-w-md overflow-hidden rounded-lg border border-border bg-black">
                  <video src={url} controls preload="metadata" className="max-h-72 w-full" />
                  <div className="flex items-center justify-between bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 truncate">
                      <FilmStripIcon size={13} />
                      {title}
                    </span>
                    {att.sizeBytes ? <span className="tabular-nums">{fmtBytes(att.sizeBytes)}</span> : null}
                  </div>
                </div>
              );
            }

            return (
              <a
                key={att.id || idx}
                href={url ? `${url}${url.includes("?") ? "&" : "?"}download=1` : "#"}
                download={att.filename || title}
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
              >
                <FileIcon size={14} className="shrink-0 text-muted-foreground" />
                <span className="max-w-[200px] truncate font-medium">{title}</span>
                {att.sizeBytes ? (
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {fmtBytes(att.sizeBytes)}
                  </span>
                ) : null}
                <DownloadSimpleIcon size={13} className="text-muted-foreground" />
              </a>
            );
          })}
        </div>
      )}

      {/* Image Lightbox Modal */}
      <Dialog open={Boolean(lightbox)} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogContent size="xl" className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <ImageIcon size={16} className="text-muted-foreground" />
              <span className="truncate">{lightbox?.alt || "图片预览"}</span>
              {lightbox?.src && (
                <div className="ml-auto flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => window.open(lightbox.src, "_blank", "noopener,noreferrer")}
                  >
                    <ArrowSquareOutIcon size={13} />
                    原图
                  </Button>
                </div>
              )}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="flex items-center justify-center bg-muted/30 p-4">
            {lightbox && (
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                className="max-h-[75vh] max-w-full rounded-md object-contain"
              />
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Re-export icon convenience if needed
export { LightningIcon };
