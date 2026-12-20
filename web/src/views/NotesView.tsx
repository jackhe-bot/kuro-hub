import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtDate, fmtRelative, safeUrl } from "@/lib/format";
import {
  ConfirmDialog,
  EmptyBlock,
  LoadingGrid,
  PageFrame,
  PageHeader,
  SectionCard,
  StatusPill,
  ToolbarBar,
} from "@/components/page-kit";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  SegmentedControl,
  SegmentedControlItem,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Spinner,
  Textarea,
  cn,
} from "@/components/ui";
import {
  ArchiveIcon,
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowsClockwiseIcon,
  CalendarBlankIcon,
  ClockIcon,
  DownloadSimpleIcon,
  HashIcon,
  ImageIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  MapPinIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  PlusIcon,
  SquaresFourIcon,
  TrashIcon,
  UploadSimpleIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";

type NoteStatusFilter = "active" | "archived" | "all";
type NotesLayoutMode = "masonry" | "timeline";

interface PersonalNote {
  id: string;
  title: string;
  body: string;
  occurredAt: string;
  location: string;
  images: string[];
  archivedAt: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

interface NotesListResponse {
  notes: PersonalNote[];
  total: number;
  archivedCount: number;
  calendarCounts: Record<string, number>;
}

interface UploadedAttachment {
  id: string;
  module: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
}

interface LightboxState {
  items: string[];
  index: number;
  title?: string;
}

const MAX_NOTE_MEDIA = 9;
const HEATMAP_WEEKS = 16;
const TAG_REGEX = /(?:^|[\s\u3000(（【\[,，。；;])#([\p{L}\p{N}_\-/]{1,28})/gu;
const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|ogv|ogg)(?:$|\?)/i;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toDatetimeLocalValue(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}T${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function extractTags(text: string): string[] {
  if (!text) return [];
  const tags = new Set<string>();
  TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_REGEX.exec(text)) !== null) {
    const tag = match[1]?.trim();
    if (tag) tags.add(tag);
  }
  return Array.from(tags);
}

function noteTags(note: PersonalNote): string[] {
  return extractTags(`${note.title || ""}\n${note.body || ""}`);
}

function formatDayHeading(dateStr: string): string {
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const today = toLocalDateKey(new Date());
  const yesterday = toLocalDateKey(new Date(Date.now() - 86_400_000));
  const suffix =
    dateStr === today ? "今天" : dateStr === yesterday ? "昨天" : weekdays[parsed.getDay()];
  return `${dateStr} · ${suffix}`;
}

function buildHeatmapWeeks(weeks = HEATMAP_WEEKS): {
  columns: Array<Array<{ date: string; month: number; isFuture: boolean }>>;
  monthLabels: Array<{ colIndex: number; label: string }>;
} {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = toLocalDateKey(today);

  // Align end of grid to Sunday of current week (Mon=0 .. Sun=6)
  const dayOfWeek = (today.getDay() + 6) % 7;
  const endOfWeek = new Date(today);
  endOfWeek.setDate(today.getDate() + (6 - dayOfWeek));

  const start = new Date(endOfWeek);
  start.setDate(endOfWeek.getDate() - weeks * 7 + 1);

  const columns: Array<Array<{ date: string; month: number; isFuture: boolean }>> = [];
  const monthLabels: Array<{ colIndex: number; label: string }> = [];
  let lastMonth = -1;

  for (let w = 0; w < weeks; w++) {
    const col: Array<{ date: string; month: number; isFuture: boolean }> = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(start);
      cur.setDate(start.getDate() + w * 7 + d);
      const date = toLocalDateKey(cur);
      const month = cur.getMonth() + 1;
      const isFuture = date > todayKey;
      col.push({ date, month, isFuture });
      if (d === 0 && month !== lastMonth) {
        monthLabels.push({ colIndex: w, label: `${month}月` });
        lastMonth = month;
      }
    }
    columns.push(col);
  }

  return { columns, monthLabels };
}

function heatmapToneClass(count: number, isFuture: boolean): string {
  if (isFuture) return "bg-muted/30 opacity-40 cursor-default";
  if (count <= 0) return "bg-muted hover:bg-muted-foreground/20";
  if (count === 1) return "bg-primary/25 hover:bg-primary/35";
  if (count === 2) return "bg-primary/45 hover:bg-primary/55";
  if (count <= 4) return "bg-primary/70 hover:bg-primary/80";
  return "bg-primary hover:bg-primary/90";
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

export function NotesView() {
  const { pushToast } = useApp();

  // Filters & view state
  const [status, setStatus] = useState<NoteStatusFilter>("active");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [selectedTag, setSelectedTag] = useState("");
  const [layoutMode, setLayoutMode] = useState<NotesLayoutMode>("masonry");

  // Data state
  const [notes, setNotes] = useState<PersonalNote[]>([]);
  const [total, setTotal] = useState(0);
  const [archivedCount, setArchivedCount] = useState(0);
  const [calendarCounts, setCalendarCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Media MIME detection cache (url -> 'image' | 'video')
  const [mediaKinds, setMediaKinds] = useState<Record<string, "image" | "video">>({});
  const probedUrlsRef = useRef<Set<string>>(new Set());

  // Quick capture state
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftOccurredAt, setDraftOccurredAt] = useState("");
  const [draftLocation, setDraftLocation] = useState("");
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [showMetaFields, setShowMetaFields] = useState(false);
  const [uploadingDraft, setUploadingDraft] = useState(false);
  const [submittingDraft, setSubmittingDraft] = useState(false);
  const draftFileInputRef = useRef<HTMLInputElement | null>(null);

  // Edit Sheet state
  const [editingNote, setEditingNote] = useState<PersonalNote | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editOccurredAt, setEditOccurredAt] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editImages, setEditImages] = useState<string[]>([]);
  const [uploadingEdit, setUploadingEdit] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);

  // Lightbox & delete confirm state
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PersonalNote | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyNoteId, setBusyNoteId] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"md" | "json" | null>(null);

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchNotes = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const params = new URLSearchParams();
        if (debouncedQuery) params.set("q", debouncedQuery);
        params.set("status", status);
        if (selectedDate) params.set("date", selectedDate);
        params.set("limit", "100");
        const data = await apiGet<NotesListResponse>(`/api/personal/notes?${params.toString()}`);
        setNotes(Array.isArray(data?.notes) ? data.notes : []);
        setTotal(Number(data?.total || 0));
        setArchivedCount(Number(data?.archivedCount || 0));
        setCalendarCounts(data?.calendarCounts && typeof data.calendarCounts === "object" ? data.calendarCounts : {});
      } catch (err) {
        pushToast("加载随手记失败", "error", getErrorMessage(err, "请稍后重试"));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [debouncedQuery, status, selectedDate, pushToast]
  );

  useEffect(() => {
    void fetchNotes(false);
  }, [fetchNotes]);

  // Probe attachment Content-Type via HEAD for media URLs without extension so video attachments render properly
  useEffect(() => {
    const allUrls = new Set<string>();
    for (const n of notes) {
      for (const u of n.images || []) allUrls.add(u);
    }
    for (const u of draftImages) allUrls.add(u);
    for (const u of editImages) allUrls.add(u);

    const toProbe: string[] = [];
    for (const u of allUrls) {
      if (probedUrlsRef.current.has(u)) continue;
      if (VIDEO_EXT_RE.test(u)) {
        probedUrlsRef.current.add(u);
        setMediaKinds((prev) => ({ ...prev, [u]: "video" }));
        continue;
      }
      if (u.startsWith("/api/personal/attachments/")) {
        probedUrlsRef.current.add(u);
        toProbe.push(u);
      }
    }
    if (toProbe.length === 0) return;

    let cancelled = false;
    void Promise.all(
      toProbe.map(async (u) => {
        try {
          const res = await fetch(u, { method: "HEAD", credentials: "same-origin" });
          const ct = res.headers.get("content-type") || "";
          const kind: "image" | "video" = ct.toLowerCase().startsWith("video/") ? "video" : "image";
          if (!cancelled) {
            setMediaKinds((prev) => ({ ...prev, [u]: kind }));
          }
        } catch {
          // ignore probe error, default to image
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [notes, draftImages, editImages]);

  const isVideoUrl = useCallback(
    (url: string) => mediaKinds[url] === "video" || VIDEO_EXT_RE.test(url),
    [mediaKinds]
  );

  // Extract all #tags from currently loaded notes
  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      for (const tag of noteTags(note)) {
        map.set(tag, (map.get(tag) || 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);

  // Clear selectedTag if no longer present in loaded notes (unless user just typed)
  const visibleNotes = useMemo(() => {
    if (!selectedTag) return notes;
    return notes.filter((n) => noteTags(n).includes(selectedTag));
  }, [notes, selectedTag]);

  // Timeline grouping
  const timelineGroups = useMemo(() => {
    const groups = new Map<string, PersonalNote[]>();
    for (const n of visibleNotes) {
      const day = (n.occurredAt || n.createdAt || "").slice(0, 10) || "未知日期";
      const list = groups.get(day) || [];
      list.push(n);
      groups.set(day, list);
    }
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [visibleNotes]);

  // 16-week heatmap data
  const heatmap = useMemo(() => buildHeatmapWeeks(HEATMAP_WEEKS), []);
  const heatmapStats = useMemo(() => {
    let activeDays = 0;
    let totalInWindow = 0;
    for (const col of heatmap.columns) {
      for (const cell of col) {
        if (cell.isFuture) continue;
        const c = Number(calendarCounts[cell.date] || 0);
        if (c > 0) {
          activeDays += 1;
          totalInWindow += c;
        }
      }
    }
    return { activeDays, totalInWindow };
  }, [heatmap, calendarCounts]);

  const uploadMediaFiles = useCallback(
    async (
      files: FileList | null,
      currentList: string[],
      onAppend: (urls: string[]) => void,
      setBusy: (b: boolean) => void
    ) => {
      if (!files || files.length === 0) return;
      const remaining = MAX_NOTE_MEDIA - currentList.length;
      if (remaining <= 0) {
        pushToast(`单条随手记最多附带 ${MAX_NOTE_MEDIA} 个媒体附件`, "warning");
        return;
      }
      const picked = Array.from(files).slice(0, remaining);
      if (files.length > remaining) {
        pushToast(`超出上限，仅上传前 ${remaining} 个文件`, "warning");
      }

      setBusy(true);
      const uploadedUrls: string[] = [];
      const detectedKinds: Record<string, "image" | "video"> = {};
      try {
        for (const file of picked) {
          const fd = new FormData();
          fd.append("module", "notes");
          fd.append("filename", file.name);
          fd.append("file", file);
          const res = await apiPost<{ ok: boolean; attachment: UploadedAttachment }>(
            "/api/personal/attachments",
            fd
          );
          const att = res?.attachment;
          if (att?.url) {
            uploadedUrls.push(att.url);
            const isVid = String(att.mimeType || "").toLowerCase().startsWith("video/");
            detectedKinds[att.url] = isVid ? "video" : "image";
            probedUrlsRef.current.add(att.url);
          }
        }
        if (Object.keys(detectedKinds).length > 0) {
          setMediaKinds((prev) => ({ ...prev, ...detectedKinds }));
        }
        if (uploadedUrls.length > 0) {
          onAppend(uploadedUrls);
          pushToast(`已上传 ${uploadedUrls.length} 个附件`, "success");
        }
      } catch (err) {
        pushToast("附件上传失败", "error", getErrorMessage(err, "请检查文件格式与大小限制"));
      } finally {
        setBusy(false);
      }
    },
    [pushToast]
  );

  const handleCreateNote = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (draftBody.trim().length === 0 && draftImages.length === 0) {
      pushToast("正文或媒体附件至少填写一项", "warning");
      return;
    }
    setSubmittingDraft(true);
    try {
      const payload: Record<string, unknown> = {
        title: draftTitle.trim(),
        body: draftBody,
        location: draftLocation.trim(),
        images: draftImages,
      };
      if (draftOccurredAt) {
        payload.occurredAt = new Date(draftOccurredAt).toISOString();
      }
      await apiPost<{ ok: boolean; note: PersonalNote }>("/api/personal/notes", payload);
      setDraftTitle("");
      setDraftBody("");
      setDraftOccurredAt("");
      setDraftLocation("");
      setDraftImages([]);
      pushToast("随手记已保存", "success");
      await fetchNotes(true);
    } catch (err) {
      pushToast("发布失败", "error", getErrorMessage(err, "请稍后重试"));
    } finally {
      setSubmittingDraft(false);
    }
  };

  const openEditSheet = (note: PersonalNote) => {
    if (note.archived) {
      pushToast("已归档的随手记请先恢复再编辑", "warning");
      return;
    }
    setEditingNote(note);
    setEditTitle(note.title || "");
    setEditBody(note.body || "");
    setEditOccurredAt(toDatetimeLocalValue(note.occurredAt));
    setEditLocation(note.location || "");
    setEditImages(Array.isArray(note.images) ? [...note.images] : []);
  };

  const handleSaveEdit = async () => {
    if (!editingNote) return;
    if (editBody.trim().length === 0 && editImages.length === 0) {
      pushToast("正文或媒体附件至少保留一项", "warning");
      return;
    }
    setSavingEdit(true);
    try {
      const payload: Record<string, unknown> = {
        title: editTitle.trim(),
        body: editBody,
        location: editLocation.trim(),
        images: editImages,
      };
      if (editOccurredAt) {
        payload.occurredAt = new Date(editOccurredAt).toISOString();
      }
      await apiPut<{ ok: boolean; note: PersonalNote }>(
        `/api/personal/notes/${encodeURIComponent(editingNote.id)}`,
        payload
      );
      setEditingNote(null);
      pushToast("随手记已更新", "success");
      await fetchNotes(true);
    } catch (err) {
      pushToast("更新失败", "error", getErrorMessage(err, "请稍后重试"));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleArchiveOrRestore = async (note: PersonalNote) => {
    setBusyNoteId(note.id);
    try {
      const endpoint = note.archived
        ? `/api/personal/notes/${encodeURIComponent(note.id)}/restore`
        : `/api/personal/notes/${encodeURIComponent(note.id)}/archive`;
      await apiPost(endpoint);
      pushToast(note.archived ? "已恢复到进行中" : "已归档随手记", "success");
      await fetchNotes(true);
    } catch (err) {
      pushToast("操作失败", "error", getErrorMessage(err, "请稍后重试"));
    } finally {
      setBusyNoteId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/personal/notes/${encodeURIComponent(deleteTarget.id)}?force=1`);
      pushToast("已永久删除随手记", "success");
      setDeleteTarget(null);
      await fetchNotes(true);
    } catch (err) {
      pushToast("删除失败", "error", getErrorMessage(err, "请稍后重试"));
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (format: "md" | "json") => {
    setExportingFormat(format);
    try {
      const res = await fetch(`/api/personal/notes/export?format=${format}`, {
        credentials: "same-origin",
      });
      if (!res.ok) {
        throw new Error(`导出失败 (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "md" ? "personal-notes.md" : "personal-notes.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      pushToast(format === "md" ? "已导出 Markdown 文件" : "已导出 JSON 文件", "success");
    } catch (err) {
      pushToast("导出失败", "error", getErrorMessage(err, "请稍后重试"));
    } finally {
      setExportingFormat(null);
    }
  };

  const renderBodyWithTags = (body: string) => {
    if (!body) return null;
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    const inlineRe = /#([\p{L}\p{N}_\-/]{1,28})/gu;
    let m: RegExpExecArray | null;
    while ((m = inlineRe.exec(body)) !== null) {
      const full = m[0];
      const tag = m[1];
      const idx = m.index;
      // Ensure boundary before '#'
      const prevChar = idx > 0 ? body[idx - 1] : " ";
      if (!/[\s\u3000(（【\[,，。；;]/.test(prevChar)) {
        continue;
      }
      if (idx > lastIndex) {
        parts.push(body.slice(lastIndex, idx));
      }
      parts.push(
        <button
          key={`${idx}-${tag}`}
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            setSelectedTag((cur) => (cur === tag ? "" : tag));
          }}
          className={cn(
            "inline-flex items-center rounded px-1 py-0.5 text-xs font-medium transition-colors",
            selectedTag === tag
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-primary/15"
          )}
        >
          {full}
        </button>
      );
      lastIndex = idx + full.length;
    }
    if (lastIndex < body.length) {
      parts.push(body.slice(lastIndex));
    }
    return parts;
  };

  const renderMediaGallery = (note: PersonalNote) => {
    const items = note.images || [];
    if (items.length === 0) return null;
    const gridClass =
      items.length === 1
        ? "grid-cols-1"
        : items.length === 2
          ? "grid-cols-2"
          : "grid-cols-3";
    return (
      <div className={cn("grid gap-2 pt-1", gridClass)}>
        {items.map((url, idx) => {
          const safe = safeUrl(url);
          const isVid = isVideoUrl(url);
          if (isVid) {
            return (
              <div
                key={`${url}-${idx}`}
                className="relative overflow-hidden rounded-lg border border-border bg-muted"
              >
                <video
                  src={safe}
                  controls
                  preload="metadata"
                  className={cn(
                    "w-full object-cover bg-background",
                    items.length === 1 ? "max-h-72" : "aspect-square"
                  )}
                />
                <button
                  type="button"
                  onClick={() =>
                    setLightbox({ items, index: idx, title: note.title || fmtDate(note.occurredAt) })
                  }
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-foreground shadow-xs hover:bg-muted"
                  title="放大查看"
                >
                  <VideoCameraIcon size={12} />
                  <span>放大</span>
                </button>
              </div>
            );
          }
          return (
            <button
              key={`${url}-${idx}`}
              type="button"
              onClick={() =>
                setLightbox({ items, index: idx, title: note.title || fmtDate(note.occurredAt) })
              }
              className="group relative overflow-hidden rounded-lg border border-border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={safe}
                alt={`附件 ${idx + 1}`}
                loading="lazy"
                className={cn(
                  "w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]",
                  items.length === 1 ? "max-h-72" : "aspect-square"
                )}
              />
            </button>
          );
        })}
      </div>
    );
  };

  const renderNoteCard = (note: PersonalNote, compactTime = false) => {
    const isBusy = busyNoteId === note.id;
    return (
      <Card
        key={note.id}
        size="sm"
        className={cn(
          "break-inside-avoid transition-colors hover:border-foreground/20",
          note.archived && "opacity-85"
        )}
      >
        <CardHeader className="pb-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              {note.title && (
                <CardTitle className="text-sm font-semibold leading-snug text-foreground">
                  {note.title}
                </CardTitle>
              )}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1 tabular-nums" title={fmtDate(note.occurredAt)}>
                  <ClockIcon size={13} />
                  {compactTime
                    ? fmtDate(note.occurredAt).slice(11, 16)
                    : fmtDate(note.occurredAt)}
                </span>
                {note.location && (
                  <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                    <MapPinIcon size={13} />
                    <span className="truncate">{note.location}</span>
                  </span>
                )}
              </div>
            </div>
            {note.archived && <StatusPill status="secondary" label="已归档" />}
          </div>
        </CardHeader>

        <CardContent className="space-y-2.5">
          {note.body && (
            <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
              {renderBodyWithTags(note.body)}
            </div>
          )}
          {renderMediaGallery(note)}
        </CardContent>

        <CardFooter className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
          <span className="text-[11px] text-muted-foreground tabular-nums">
            更新于 {fmtRelative(note.updatedAt || note.createdAt)}
          </span>
          <div className="flex items-center gap-1">
            {!note.archived && (
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => openEditSheet(note)}
                disabled={isBusy}
                title="编辑随手记"
              >
                <PencilSimpleIcon size={14} />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => void handleArchiveOrRestore(note)}
              disabled={isBusy}
              title={note.archived ? "恢复随手记" : "归档随手记"}
            >
              {note.archived ? (
                <ArrowCounterClockwiseIcon size={14} />
              ) : (
                <ArchiveIcon size={14} />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-destructive-soft-foreground hover:text-destructive-soft-foreground"
              onClick={() => setDeleteTarget(note)}
              disabled={isBusy}
              title="删除随手记"
            >
              <TrashIcon size={14} />
            </Button>
          </div>
        </CardFooter>
      </Card>
    );
  };

  const hasActiveFilters = Boolean(debouncedQuery || selectedDate || selectedTag);

  return (
    <PageFrame>
      <PageHeader
        title="个人随手记"
        description="随时捕捉灵感、图文与日常片段，支持 16 周热力图与 #标签 检索"
        badge={
          <Badge variant="secondary" className="tabular-nums">
            {total} 条记录
          </Badge>
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("md")}
            >
              <DownloadSimpleIcon size={15} />
              <span>{exportingFormat === "md" ? "导出中..." : "导出 MD"}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("json")}
            >
              <DownloadSimpleIcon size={15} />
              <span>{exportingFormat === "json" ? "导出中..." : "导出 JSON"}</span>
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              disabled={refreshing}
              onClick={() => void fetchNotes(true)}
              title="刷新随手记"
            >
              <ArrowsClockwiseIcon size={15} className={refreshing ? "animate-spin" : undefined} />
            </Button>
          </>
        }
      />

      {/* Top Row: Quick Capture + 16-week Heatmap */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Quick Capture Card */}
        <SectionCard
          className="xl:col-span-7"
          title={
            <span className="inline-flex items-center gap-1.5">
              <NotePencilIcon size={16} />
              <span>快速记录</span>
            </span>
          }
          action={
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setShowMetaFields((v) => !v)}
            >
              <CalendarBlankIcon size={14} />
              <span>{showMetaFields ? "收起时间地点" : "时间与地点"}</span>
            </Button>
          }
        >
          <form onSubmit={(e) => void handleCreateNote(e)} className="space-y-3">
            <Input
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder="标题（可选，最多 80 字）"
              maxLength={80}
            />

            <Textarea
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleCreateNote();
                }
              }}
              placeholder="写下此刻的想法、摘录或待办… 使用 #标签 可自动归类（Ctrl + Enter 快速发布）"
              rows={3}
            />

            {showMetaFields && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">记录时间</Label>
                  <Input
                    type="datetime-local"
                    value={draftOccurredAt}
                    onChange={(e) => setDraftOccurredAt(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">地点</Label>
                  <Input
                    value={draftLocation}
                    onChange={(e) => setDraftLocation(e.target.value)}
                    placeholder="例如：书房 / 咖啡馆"
                    maxLength={160}
                  />
                </div>
              </div>
            )}

            {draftImages.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {draftImages.map((url, idx) => {
                  const isVid = isVideoUrl(url);
                  return (
                    <div
                      key={`${url}-${idx}`}
                      className="group relative size-18 overflow-hidden rounded-lg border border-border bg-muted"
                    >
                      {isVid ? (
                        <video
                          src={safeUrl(url)}
                          preload="metadata"
                          className="size-full object-cover"
                        />
                      ) : (
                        <img
                          src={safeUrl(url)}
                          alt={`预览 ${idx + 1}`}
                          className="size-full cursor-pointer object-cover"
                          onClick={() => setLightbox({ items: draftImages, index: idx, title: "待发布附件" })}
                        />
                      )}
                      {isVid && (
                        <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-background/85 px-1 text-[10px] text-foreground">
                          视频
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setDraftImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full border border-border bg-card text-foreground opacity-90 hover:bg-destructive hover:text-destructive-foreground"
                        title="移除附件"
                      >
                        <XIcon size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-2">
                <input
                  ref={draftFileInputRef}
                  data-raw-control
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/ogg"
                  className="hidden"
                  onChange={(e) => {
                    const files = e.target.files;
                    void uploadMediaFiles(
                      files,
                      draftImages,
                      (urls) => setDraftImages((prev) => [...prev, ...urls]),
                      setUploadingDraft
                    );
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploadingDraft || draftImages.length >= MAX_NOTE_MEDIA}
                  onClick={() => draftFileInputRef.current?.click()}
                >
                  {uploadingDraft ? <Spinner className="size-3.5" /> : <ImageIcon size={15} />}
                  <span>
                    上传图片/视频 ({draftImages.length}/{MAX_NOTE_MEDIA})
                  </span>
                </Button>
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  图片 ≤ 5MB · 视频 ≤ 100MB
                </span>
              </div>

              <Button
                type="submit"
                size="sm"
                disabled={submittingDraft || uploadingDraft || (draftBody.trim().length === 0 && draftImages.length === 0)}
              >
                {submittingDraft ? <Spinner className="size-3.5" /> : <PlusIcon size={15} />}
                <span>发布随手记</span>
              </Button>
            </div>
          </form>
        </SectionCard>

        {/* 16-Week Activity Heatmap */}
        <SectionCard
          className="xl:col-span-5"
          title={
            <span className="inline-flex items-center gap-1.5">
              <CalendarBlankIcon size={16} />
              <span>近 16 周记录热力图</span>
            </span>
          }
          description={`活跃 ${heatmapStats.activeDays} 天 · 共 ${heatmapStats.totalInWindow} 条记录`}
          action={
            selectedDate ? (
              <Button variant="outline" size="xs" onClick={() => setSelectedDate("")}>
                <XIcon size={12} />
                <span className="tabular-nums">{selectedDate}</span>
              </Button>
            ) : null
          }
        >
          <div className="space-y-2.5 overflow-x-auto">
            {/* Month labels */}
            <div className="flex items-center pl-7 text-[11px] text-muted-foreground">
              <div className="grid flex-1 grid-cols-16 gap-1 min-w-[280px]">
                {heatmap.columns.map((_, colIdx) => {
                  const found = heatmap.monthLabels.find((m) => m.colIndex === colIdx);
                  return (
                    <span key={colIdx} className="truncate">
                      {found ? found.label : ""}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Grid: 7 rows (Mon..Sun) x 16 cols */}
            <div className="flex gap-2 min-w-[312px]">
              <div className="flex w-5 shrink-0 flex-col justify-between py-0.5 text-[10px] text-muted-foreground">
                <span>一</span>
                <span>三</span>
                <span>五</span>
                <span>日</span>
              </div>
              <div className="grid flex-1 grid-cols-16 gap-1">
                {heatmap.columns.map((col, colIdx) => (
                  <div key={colIdx} className="flex flex-col gap-1">
                    {col.map((cell) => {
                      const count = Number(calendarCounts[cell.date] || 0);
                      const isSelected = selectedDate === cell.date;
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={cell.isFuture}
                          title={`${cell.date} · ${count} 条记录`}
                          onClick={() => {
                            if (cell.isFuture) return;
                            setSelectedDate((cur) => (cur === cell.date ? "" : cell.date));
                          }}
                          className={cn(
                            "aspect-square w-full min-w-[12px] rounded-[3px] transition-all",
                            heatmapToneClass(count, cell.isFuture),
                            isSelected &&
                              "ring-2 ring-foreground ring-offset-1 ring-offset-card"
                          )}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1 text-[11px] text-muted-foreground">
              <span>点击任意日期筛选当天记录</span>
              <div className="flex items-center gap-1">
                <span>少</span>
                <span className="size-2.5 rounded-[2px] bg-muted" />
                <span className="size-2.5 rounded-[2px] bg-primary/25" />
                <span className="size-2.5 rounded-[2px] bg-primary/50" />
                <span className="size-2.5 rounded-[2px] bg-primary/75" />
                <span className="size-2.5 rounded-[2px] bg-primary" />
                <span>多</span>
              </div>
            </div>
          </div>
        </SectionCard>
      </div>

      {/* Filter Toolbar */}
      <ToolbarBar
        left={
          <>
            <SegmentedControl
              size="sm"
              value={status}
              onValueChange={(v) => {
                if (v) setStatus(v as NoteStatusFilter);
              }}
            >
              <SegmentedControlItem value="active">进行中</SegmentedControlItem>
              <SegmentedControlItem value="archived">
                已归档 ({archivedCount})
              </SegmentedControlItem>
              <SegmentedControlItem value="all">全部</SegmentedControlItem>
            </SegmentedControl>

            <div className="relative w-full sm:w-64">
              <MagnifyingGlassIcon
                size={15}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                size="sm"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索标题、正文或地点..."
                className="pl-8 pr-7"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <XIcon size={13} />
                </button>
              )}
            </div>

            {selectedDate && (
              <Badge variant="info" className="gap-1 cursor-pointer" onClick={() => setSelectedDate("")}>
                <CalendarBlankIcon size={12} />
                <span className="tabular-nums">{selectedDate}</span>
                <XIcon size={11} />
              </Badge>
            )}

            {selectedTag && (
              <Badge variant="default" className="gap-1 cursor-pointer" onClick={() => setSelectedTag("")}>
                <HashIcon size={12} />
                <span>{selectedTag}</span>
                <XIcon size={11} />
              </Badge>
            )}
          </>
        }
        right={
          <SegmentedControl
            size="sm"
            value={layoutMode}
            onValueChange={(v) => {
              if (v) setLayoutMode(v as NotesLayoutMode);
            }}
          >
            <SegmentedControlItem value="masonry">
              <span className="inline-flex items-center gap-1">
                <SquaresFourIcon size={14} />
                <span>瀑布流</span>
              </span>
            </SegmentedControlItem>
            <SegmentedControlItem value="timeline">
              <span className="inline-flex items-center gap-1">
                <ListBulletsIcon size={14} />
                <span>时间轴</span>
              </span>
            </SegmentedControlItem>
          </SegmentedControl>
        }
      />

      {/* #tag Extraction Filter Strip */}
      {tagCounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground mr-1">
            <HashIcon size={13} />
            <span>标签筛选</span>
          </span>
          {tagCounts.map(([tag, count]) => {
            const active = selectedTag === tag;
            return (
              <Button
                key={tag}
                variant={active ? "default" : "outline"}
                size="xs"
                onClick={() => setSelectedTag((cur) => (cur === tag ? "" : tag))}
                className="h-6 px-2 text-xs"
              >
                <span>#{tag}</span>
                <span className="ml-1 opacity-70 tabular-nums">{count}</span>
              </Button>
            );
          })}
        </div>
      )}

      {/* Notes Display */}
      {loading ? (
        <LoadingGrid count={6} />
      ) : visibleNotes.length === 0 ? (
        <EmptyBlock
          icon={<NotePencilIcon size={24} />}
          title={hasActiveFilters ? "未找到匹配的随手记" : "暂无随手记"}
          description={
            hasActiveFilters
              ? "尝试清除搜索词、日期或 #标签 筛选条件。"
              : "在上方快速记录框中输入文字或上传图片，开始记录第一条随手记。"
          }
          action={
            hasActiveFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchInput("");
                  setSelectedDate("");
                  setSelectedTag("");
                }}
              >
                清除全部筛选
              </Button>
            ) : undefined
          }
        />
      ) : layoutMode === "masonry" ? (
        <div className="columns-1 gap-4 space-y-4 md:columns-2 xl:columns-3">
          {visibleNotes.map((note) => renderNoteCard(note, false))}
        </div>
      ) : (
        <div className="space-y-6">
          {timelineGroups.map(([day, dayNotes]) => (
            <div key={day} className="space-y-3">
              <div className="flex items-center gap-2.5">
                <Badge variant="outline" className="font-medium tabular-nums">
                  {formatDayHeading(day)}
                </Badge>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {dayNotes.length} 条
                </span>
                <Separator className="flex-1" />
              </div>
              <div className="ml-2 space-y-3 border-l border-border pl-4">
                {dayNotes.map((note) => renderNoteCard(note, true))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Edit Note Sheet */}
      <Sheet open={Boolean(editingNote)} onOpenChange={(open) => !open && setEditingNote(null)}>
        <SheetContent className="flex flex-col sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>编辑随手记</SheetTitle>
            <SheetDescription>修改标题、正文、时间地点或媒体附件后保存</SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-2">
            <div className="space-y-1.5">
              <Label>标题</Label>
              <Input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="标题（可选，最多 80 字）"
                maxLength={80}
              />
            </div>

            <div className="space-y-1.5">
              <Label>正文</Label>
              <Textarea
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                rows={7}
                placeholder="输入正文，支持 #标签..."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>发生时间</Label>
                <Input
                  type="datetime-local"
                  value={editOccurredAt}
                  onChange={(e) => setEditOccurredAt(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>地点</Label>
                <Input
                  value={editLocation}
                  onChange={(e) => setEditLocation(e.target.value)}
                  placeholder="可选地点"
                  maxLength={160}
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>
                  媒体附件 ({editImages.length}/{MAX_NOTE_MEDIA})
                </Label>
                <input
                  ref={editFileInputRef}
                  data-raw-control
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/ogg"
                  className="hidden"
                  onChange={(e) => {
                    const files = e.target.files;
                    void uploadMediaFiles(
                      files,
                      editImages,
                      (urls) => setEditImages((prev) => [...prev, ...urls]),
                      setUploadingEdit
                    );
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={uploadingEdit || editImages.length >= MAX_NOTE_MEDIA}
                  onClick={() => editFileInputRef.current?.click()}
                >
                  {uploadingEdit ? <Spinner className="size-3" /> : <UploadSimpleIcon size={13} />}
                  <span>添加附件</span>
                </Button>
              </div>

              {editImages.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {editImages.map((url, idx) => {
                    const isVid = isVideoUrl(url);
                    return (
                      <div
                        key={`${url}-${idx}`}
                        className="relative aspect-square overflow-hidden rounded-lg border border-border bg-muted"
                      >
                        {isVid ? (
                          <video
                            src={safeUrl(url)}
                            preload="metadata"
                            className="size-full object-cover"
                          />
                        ) : (
                          <img
                            src={safeUrl(url)}
                            alt={`附件 ${idx + 1}`}
                            className="size-full object-cover"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => setEditImages((prev) => prev.filter((_, i) => i !== idx))}
                          className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full border border-border bg-card text-foreground hover:bg-destructive hover:text-destructive-foreground"
                          title="移除"
                        >
                          <XIcon size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <SheetFooter className="border-t border-border pt-3">
            <Button variant="outline" onClick={() => setEditingNote(null)} disabled={savingEdit}>
              取消
            </Button>
            <Button onClick={() => void handleSaveEdit()} disabled={savingEdit || uploadingEdit}>
              {savingEdit && <Spinner className="size-3.5" />}
              <span>保存更改</span>
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* Media Lightbox Dialog */}
      <Dialog open={Boolean(lightbox)} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between pr-8 text-sm">
              <span className="truncate">{lightbox?.title || "媒体预览"}</span>
              {lightbox && lightbox.items.length > 1 && (
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {lightbox.index + 1} / {lightbox.items.length}
                </span>
              )}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="flex items-center justify-center bg-muted/40 rounded-lg p-2 min-h-[260px]">
            {lightbox &&
              (() => {
                const currentUrl = lightbox.items[lightbox.index] || "";
                const safe = safeUrl(currentUrl);
                if (isVideoUrl(currentUrl)) {
                  return (
                    <video
                      key={safe}
                      src={safe}
                      controls
                      autoPlay
                      className="max-h-[70vh] max-w-full rounded-md"
                    />
                  );
                }
                return (
                  <img
                    src={safe}
                    alt="预览图片"
                    className="max-h-[70vh] max-w-full rounded-md object-contain"
                  />
                );
              })()}
          </DialogBody>
          <DialogFooter className="flex items-center justify-between sm:justify-between">
            <div className="flex items-center gap-1.5">
              {lightbox && lightbox.items.length > 1 && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setLightbox((prev) =>
                        prev
                          ? {
                              ...prev,
                              index: (prev.index - 1 + prev.items.length) % prev.items.length,
                            }
                          : null
                      )
                    }
                  >
                    <ArrowLeftIcon size={14} />
                    <span>上一张</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setLightbox((prev) =>
                        prev ? { ...prev, index: (prev.index + 1) % prev.items.length } : null
                      )
                    }
                  >
                    <span>下一张</span>
                    <ArrowRightIcon size={14} />
                  </Button>
                </>
              )}
            </div>
            {lightbox && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(safeUrl(lightbox.items[lightbox.index]), "_blank", "noopener,noreferrer")
                }
              >
                新标签页打开原图
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="确认删除随手记？"
        description={
          deleteTarget
            ? `将永久删除「${deleteTarget.title || deleteTarget.body.slice(0, 32) || "无标题记录"}」，此操作不可撤销。`
            : ""
        }
        confirmLabel="永久删除"
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}
