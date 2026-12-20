import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtTimeShort, safeUrl } from "@/lib/format";
import {
  ConfirmDialog,
  EmptyBlock,
  KpiCard,
  KpiStrip,
  LoadingGrid,
  PageFrame,
  PageHeader,
  SectionCard,
  StatusPill,
  ToolbarBar,
} from "@/components/page-kit";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectList,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  cn,
} from "@/components/ui";
import {
  ArrowCounterClockwiseIcon,
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  CoinsIcon,
  DownloadSimpleIcon,
  FolderSimpleIcon,
  FunnelIcon,
  GiftIcon,
  HandCoinsIcon,
  ImageIcon,
  KeyIcon,
  ListBulletsIcon,
  LockKeyIcon,
  LockKeyOpenIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  ReceiptIcon,
  ShieldCheckIcon,
  TagIcon,
  TrashIcon,
  UploadSimpleIcon,
  UsersIcon,
  WalletIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";

type LedgerKind = "lend" | "collect" | "borrow" | "repay" | "gift_out" | "gift_in";
type LedgerTab = "entries" | "contacts" | "groups";

interface LockStatus {
  pinConfigured: boolean;
  unlocked: boolean;
  expiresAt: string | null;
}

interface LedgerSummary {
  totalLent: number;
  totalCollected: number;
  netReceivable: number;
  totalBorrowed: number;
  totalRepaid: number;
  netPayable: number;
  totalGiftOut: number;
  totalGiftIn: number;
  contactCount: number;
  entryCount: number;
}

interface LedgerContact {
  person: string;
  lent: number;
  collected: number;
  receivable: number;
  borrowed: number;
  repaid: number;
  payable: number;
  giftOut: number;
  giftIn: number;
  entryCount: number;
  lastDate: string;
}

interface LedgerCategory {
  id: string;
  name: string;
  baseKind: LedgerKind;
  createdAt: string;
}

interface LedgerEntry {
  id: string;
  person: string;
  kind: LedgerKind;
  amount: number;
  date: string;
  channel: string;
  note: string;
  images: string[];
  parentId: string;
  categoryId: string;
  categoryName: string;
  groupId: string;
  groupPaymentId: string;
  paidAmount?: number;
  remainingAmount?: number;
  createdAt: string;
  updatedAt: string;
}

interface LedgerGroupMember {
  id: string;
  person: string;
  kind: "lend" | "borrow";
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  date: string;
  channel: string;
  note: string;
}

interface LedgerGroupPayment {
  id: string;
  groupId: string;
  person: string;
  amount: number;
  date: string;
  channel: string;
  note: string;
  createdAt: string;
  revokedAt: string;
  revoked: boolean;
}

interface LedgerGroup {
  id: string;
  person: string;
  name: string;
  note: string;
  memberIds: string[];
  direction: "" | "lend" | "borrow";
  members: LedgerGroupMember[];
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  payments: LedgerGroupPayment[];
  createdAt: string;
  updatedAt: string;
}

interface LedgerOverview {
  summary: LedgerSummary;
  contacts: LedgerContact[];
  entries: LedgerEntry[];
  groups: LedgerGroup[];
  categories: LedgerCategory[];
}

interface OverpayPending {
  groupId: string;
  groupName: string;
  payload: {
    amount: number;
    date: string;
    channel: string;
    note: string;
  };
  remainingAmount: number;
  requestedAmount: number;
  overpayAmount: number;
}

const LEDGER_CHANNELS = [
  "云闪付",
  "微信",
  "支付宝",
  "银行卡",
  "现金",
  "转账",
  "红包",
  "其他",
] as const;

const KIND_META: Record<
  LedgerKind,
  {
    label: string;
    badgeVariant: "info" | "success" | "warning" | "secondary" | "destructive" | "outline";
    sign: "+" | "-";
    description: string;
  }
> = {
  lend: { label: "借出", badgeVariant: "info", sign: "-", description: "借钱给对方（增加应收）" },
  collect: { label: "收回", badgeVariant: "success", sign: "+", description: "对方还钱（减少应收）" },
  borrow: { label: "借入", badgeVariant: "warning", sign: "+", description: "向对方借钱（增加应付）" },
  repay: { label: "偿还", badgeVariant: "secondary", sign: "-", description: "还钱给对方（减少应付）" },
  gift_out: { label: "随礼", badgeVariant: "destructive", sign: "-", description: "送出礼金 / 红包" },
  gift_in: { label: "收礼", badgeVariant: "success", sign: "+", description: "收到礼金 / 红包" },
};

const ALL_KINDS: LedgerKind[] = ["lend", "collect", "borrow", "repay", "gift_out", "gift_in"];
const MAX_RECEIPT_IMAGES = 3;
const SENTINEL_ALL = "__all__";
const SENTINEL_NONE = "__none__";

function todayIsoDate(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatCents(
  cents: number | null | undefined,
  opts: { signed?: boolean; currency?: boolean } = {}
): string {
  const { signed = false, currency = true } = opts;
  const n = Math.trunc(Number(cents || 0));
  const prefixSign = n < 0 ? "-" : signed && n > 0 ? "+" : "";
  const abs = Math.abs(n);
  const yuan = Math.floor(abs / 100);
  const fen = String(abs % 100).padStart(2, "0");
  const yuanFormatted = yuan.toLocaleString("zh-CN");
  return `${prefixSign}${currency ? "¥" : ""}${yuanFormatted}.${fen}`;
}

function centsToYuanInput(cents: number | null | undefined): string {
  const abs = Math.abs(Math.trunc(Number(cents || 0)));
  if (abs <= 0) return "";
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return fen === 0 ? String(yuan) : `${yuan}.${String(fen).padStart(2, "0")}`;
}

function parseYuanToCents(raw: string): number | null {
  const cleaned = String(raw || "")
    .trim()
    .replace(/,/g, "")
    .replace(/^¥/, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [yuanPart, fracPart = ""] = cleaned.split(".");
  const yuan = Number.parseInt(yuanPart, 10);
  const fen = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null;
  const total = yuan * 100 + fen;
  if (!Number.isSafeInteger(total) || total <= 0 || total > 100_000_000_000) return null;
  return total;
}

function getErrMsg(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

export function LedgerView() {
  const { pushToast } = useApp();

  // Lock state
  const [checkingLock, setCheckingLock] = useState(true);
  const [lockStatus, setLockStatus] = useState<LockStatus>({
    pinConfigured: false,
    unlocked: false,
    expiresAt: null,
  });

  // PIN gate form
  const [pinInput, setPinInput] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinError, setPinError] = useState("");
  const [pinBusy, setPinBusy] = useState(false);

  // Change PIN dialog
  const [changePinOpen, setChangePinOpen] = useState(false);
  const [curPinInput, setCurPinInput] = useState("");
  const [newPinInput, setNewPinInput] = useState("");
  const [newPinConfirm, setNewPinConfirm] = useState("");
  const [changePinError, setChangePinError] = useState("");
  const [changePinBusy, setChangePinBusy] = useState(false);

  // Main data & filters
  const [activeTab, setActiveTab] = useState<LedgerTab>("entries");
  const [overview, setOverview] = useState<LedgerOverview | null>(null);
  const [allUnfilteredEntries, setAllUnfilteredEntries] = useState<LedgerEntry[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>(SENTINEL_ALL);
  const [personFilter, setPersonFilter] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [contactSearch, setContactSearch] = useState("");
  const [groupSearch, setGroupSearch] = useState("");
  const [exportingFormat, setExportingFormat] = useState<"csv" | "json" | null>(null);

  // Entry Create/Edit Dialog
  const [entryDialogOpen, setEntryDialogOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<LedgerEntry | null>(null);
  const [entryPerson, setEntryPerson] = useState("");
  const [entryKind, setEntryKind] = useState<LedgerKind>("lend");
  const [entryCategoryId, setEntryCategoryId] = useState<string>(SENTINEL_NONE);
  const [entryAmountYuan, setEntryAmountYuan] = useState("");
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [entryChannel, setEntryChannel] = useState<string>("微信");
  const [entryGroupId, setEntryGroupId] = useState<string>(SENTINEL_NONE);
  const [entryNote, setEntryNote] = useState("");
  const [entryImages, setEntryImages] = useState<string[]>([]);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);
  const receiptFileRef = useRef<HTMLInputElement | null>(null);

  // Delete entry confirm
  const [deleteEntryTarget, setDeleteEntryTarget] = useState<LedgerEntry | null>(null);
  const [deletingEntry, setDeletingEntry] = useState(false);

  // Categories dialog
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatBaseKind, setNewCatBaseKind] = useState<LedgerKind>("lend");
  const [savingCategory, setSavingCategory] = useState(false);
  const [deletingCatId, setDeletingCatId] = useState<string | null>(null);

  // Person drawer
  const [drawerPerson, setDrawerPerson] = useState<string | null>(null);

  // Group Create/Edit Dialog
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<LedgerGroup | null>(null);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [groupPersonInput, setGroupPersonInput] = useState("");
  const [groupNoteInput, setGroupNoteInput] = useState("");
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);

  // Delete group confirm
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<LedgerGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState(false);

  // Group FIFO Pay Dialog
  const [payGroupTarget, setPayGroupTarget] = useState<LedgerGroup | null>(null);
  const [payAmountYuan, setPayAmountYuan] = useState("");
  const [payDate, setPayDate] = useState(todayIsoDate());
  const [payChannel, setPayChannel] = useState<string>("微信");
  const [payNote, setPayNote] = useState("");
  const [payingGroup, setPayingGroup] = useState(false);
  const [overpayPending, setOverpayPending] = useState<OverpayPending | null>(null);

  // Revoke payment confirm
  const [revokePaymentTarget, setRevokePaymentTarget] = useState<LedgerGroupPayment | null>(null);
  const [revokingPayment, setRevokingPayment] = useState(false);

  // Receipt lightbox
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);

  const handleLockedError = useCallback(
    (err: unknown): boolean => {
      if (err instanceof ApiError && err.status === 423) {
        const data = (err.data || {}) as { pinConfigured?: boolean };
        setLockStatus({
          pinConfigured: data.pinConfigured ?? true,
          unlocked: false,
          expiresAt: null,
        });
        setOverview(null);
        setAllUnfilteredEntries([]);
        setPinInput("");
        setPinError("");
        pushToast("往来账会话已自动锁定，请重新验证二级密码", "warning");
        return true;
      }
      return false;
    },
    [pushToast]
  );

  // Debounce search
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 260);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Initial lock-status check
  const checkLockStatus = useCallback(async () => {
    setCheckingLock(true);
    try {
      const status = await apiGet<LockStatus>("/api/personal/ledger/lock-status");
      setLockStatus({
        pinConfigured: Boolean(status?.pinConfigured),
        unlocked: Boolean(status?.unlocked),
        expiresAt: status?.expiresAt || null,
      });
    } catch (err) {
      pushToast("无法获取往来账锁定状态", "error", getErrMsg(err, "请刷新重试"));
    } finally {
      setCheckingLock(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void checkLockStatus();
  }, [checkLockStatus]);

  const fetchOverview = useCallback(
    async (silent = false) => {
      if (!lockStatus.unlocked) return;
      if (silent) setRefreshing(true);
      else setLoadingData(true);
      try {
        const params = new URLSearchParams();
        if (debouncedQuery) params.set("q", debouncedQuery);
        if (personFilter) params.set("person", personFilter);
        if (kindFilter && kindFilter !== SENTINEL_ALL) params.set("kind", kindFilter);
        if (groupFilter) params.set("groupId", groupFilter);
        const queryStr = params.toString();
        const hasFilters = Boolean(queryStr);

        const [filteredData, fullData] = await Promise.all([
          apiGet<LedgerOverview>(
            queryStr ? `/api/personal/ledger/overview?${queryStr}` : "/api/personal/ledger/overview"
          ),
          hasFilters
            ? apiGet<LedgerOverview>("/api/personal/ledger/overview")
            : Promise.resolve(null),
        ]);
        setOverview(filteredData);
        setAllUnfilteredEntries(fullData ? fullData.entries : filteredData.entries);

        // Refresh lock expiry quietly
        apiGet<LockStatus>("/api/personal/ledger/lock-status")
          .then((st) => {
            if (st?.unlocked) setLockStatus(st);
          })
          .catch(() => {});
      } catch (err) {
        if (handleLockedError(err)) return;
        pushToast("加载往来账数据失败", "error", getErrMsg(err, "请稍后重试"));
      } finally {
        setLoadingData(false);
        setRefreshing(false);
      }
    },
    [lockStatus.unlocked, debouncedQuery, personFilter, kindFilter, groupFilter, handleLockedError, pushToast]
  );

  useEffect(() => {
    if (lockStatus.unlocked) {
      void fetchOverview(false);
    }
  }, [lockStatus.unlocked, fetchOverview]);

  // PIN Setup / Unlock submit
  const handlePinGateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError("");
    const pin = pinInput;
    if (pin.length < 4 || pin.length > 20 || /\s/.test(pin)) {
      setPinError("二级密码须为 4–20 位非空白字符");
      return;
    }
    if (!lockStatus.pinConfigured && pin !== pinConfirm) {
      setPinError("两次输入的二级密码不一致");
      return;
    }

    setPinBusy(true);
    try {
      if (!lockStatus.pinConfigured) {
        const res = await apiPost<LockStatus & { ok: boolean }>("/api/personal/ledger/pin", { pin });
        setLockStatus({
          pinConfigured: true,
          unlocked: Boolean(res?.unlocked ?? true),
          expiresAt: res?.expiresAt || null,
        });
        setPinInput("");
        setPinConfirm("");
        pushToast("二级密码设置成功，已自动解锁", "success");
      } else {
        const res = await apiPost<{ ok: boolean; unlocked: boolean; expiresAt: string | null }>(
          "/api/personal/ledger/unlock",
          { pin }
        );
        setLockStatus({
          pinConfigured: true,
          unlocked: Boolean(res?.unlocked ?? true),
          expiresAt: res?.expiresAt || null,
        });
        setPinInput("");
        pushToast("往来账已解锁", "success");
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const extra = (err.data || {}) as { remainingAttempts?: number; retryAfterSec?: number };
        if (err.status === 429 && extra.retryAfterSec) {
          setPinError(`${err.message}（约 ${Math.ceil(extra.retryAfterSec / 60)} 分钟后可重试）`);
        } else if (typeof extra.remainingAttempts === "number") {
          setPinError(`${err.message}（剩余尝试次数：${extra.remainingAttempts}）`);
        } else {
          setPinError(err.message);
        }
      } else {
        setPinError("验证失败，请稍后重试");
      }
    } finally {
      setPinBusy(false);
    }
  };

  // Lock immediately
  const handleLockNow = async () => {
    try {
      await apiPost("/api/personal/ledger/lock");
    } catch {
      // still lock locally
    }
    setLockStatus((prev) => ({ ...prev, unlocked: false, expiresAt: null }));
    setOverview(null);
    setAllUnfilteredEntries([]);
    setPinInput("");
    setPinError("");
    pushToast("往来账已锁定", "default");
  };

  // Change PIN submit
  const handleChangePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangePinError("");
    if (!curPinInput) {
      setChangePinError("请输入原二级密码");
      return;
    }
    if (newPinInput.length < 4 || newPinInput.length > 20 || /\s/.test(newPinInput)) {
      setChangePinError("新二级密码须为 4–20 位非空白字符");
      return;
    }
    if (newPinInput !== newPinConfirm) {
      setChangePinError("两次输入的新二级密码不一致");
      return;
    }
    setChangePinBusy(true);
    try {
      const res = await apiPost<LockStatus & { ok: boolean }>("/api/personal/ledger/pin", {
        currentPin: curPinInput,
        pin: newPinInput,
      });
      setLockStatus({
        pinConfigured: true,
        unlocked: Boolean(res?.unlocked ?? true),
        expiresAt: res?.expiresAt || null,
      });
      setChangePinOpen(false);
      setCurPinInput("");
      setNewPinInput("");
      setNewPinConfirm("");
      pushToast("二级密码已更新", "success");
    } catch (err) {
      if (err instanceof ApiError) {
        const extra = (err.data || {}) as { remainingAttempts?: number };
        setChangePinError(
          typeof extra.remainingAttempts === "number"
            ? `${err.message}（剩余尝试次数：${extra.remainingAttempts}）`
            : err.message
        );
      } else {
        setChangePinError("修改失败，请重试");
      }
    } finally {
      setChangePinBusy(false);
    }
  };

  // Export CSV/JSON
  const handleExport = async (format: "csv" | "json") => {
    setExportingFormat(format);
    try {
      const res = await fetch(`/api/personal/ledger/export?format=${format}`, {
        credentials: "same-origin",
      });
      if (res.status === 423) {
        handleLockedError(new ApiError("往来账已锁定", 423, { pinConfigured: true }));
        return;
      }
      if (!res.ok) {
        throw new Error(`导出失败 (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "csv" ? "personal-ledger.csv" : "personal-ledger.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      pushToast(format === "csv" ? "已导出 CSV 对账单" : "已导出 JSON 备份", "success");
    } catch (err) {
      pushToast("导出失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setExportingFormat(null);
    }
  };

  // Upload receipt image
  const handleReceiptUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = MAX_RECEIPT_IMAGES - entryImages.length;
    if (remaining <= 0) {
      pushToast(`单笔流水最多上传 ${MAX_RECEIPT_IMAGES} 张凭证图片`, "warning");
      return;
    }
    const picked = Array.from(files).slice(0, remaining);
    setUploadingReceipt(true);
    try {
      const uploaded: string[] = [];
      for (const file of picked) {
        const fd = new FormData();
        fd.append("module", "ledger");
        fd.append("filename", file.name);
        fd.append("file", file);
        const res = await apiPost<{ ok: boolean; attachment: { url: string } }>(
          "/api/personal/attachments",
          fd
        );
        if (res?.attachment?.url) uploaded.push(res.attachment.url);
      }
      if (uploaded.length > 0) {
        setEntryImages((prev) => [...prev, ...uploaded]);
        pushToast(`已上传 ${uploaded.length} 张凭证`, "success");
      }
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("凭证上传失败", "error", getErrMsg(err, "仅支持 PNG/JPEG/WebP/GIF，≤ 5MB"));
    } finally {
      setUploadingReceipt(false);
    }
  };

  // Open Entry Dialog
  const openCreateEntry = (prefillPerson = "", prefillKind: LedgerKind = "lend") => {
    setEditingEntry(null);
    setEntryPerson(prefillPerson);
    setEntryKind(prefillKind);
    setEntryCategoryId(SENTINEL_NONE);
    setEntryAmountYuan("");
    setEntryDate(todayIsoDate());
    setEntryChannel("微信");
    setEntryGroupId(SENTINEL_NONE);
    setEntryNote("");
    setEntryImages([]);
    setEntryDialogOpen(true);
  };

  const openEditEntry = (entry: LedgerEntry) => {
    setEditingEntry(entry);
    setEntryPerson(entry.person);
    setEntryKind(entry.kind);
    setEntryCategoryId(entry.categoryId || SENTINEL_NONE);
    setEntryAmountYuan(centsToYuanInput(entry.amount));
    setEntryDate(entry.date || todayIsoDate());
    setEntryChannel(entry.channel || "其他");
    setEntryGroupId(entry.groupId || SENTINEL_NONE);
    setEntryNote(entry.note || "");
    setEntryImages(Array.isArray(entry.images) ? [...entry.images] : []);
    setEntryDialogOpen(true);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const isGroupChild = Boolean(editingEntry?.groupPaymentId);
    const cleanPerson = entryPerson.trim();
    if (!cleanPerson) {
      pushToast("请填写往来对象姓名", "warning");
      return;
    }
    const cents = parseYuanToCents(entryAmountYuan);
    if (!cents) {
      pushToast("请输入有效的正数金额（最多两位小数）", "warning");
      return;
    }

    setSavingEntry(true);
    try {
      const catId = entryCategoryId === SENTINEL_NONE ? "" : entryCategoryId;
      const grpId =
        (entryKind === "lend" || entryKind === "borrow") && entryGroupId !== SENTINEL_NONE
          ? entryGroupId
          : "";

      if (editingEntry) {
        const patch: Record<string, unknown> = {
          date: entryDate,
          channel: entryChannel,
          note: entryNote.trim(),
          images: entryImages,
          categoryId: catId,
        };
        if (!isGroupChild) {
          patch.person = cleanPerson;
          patch.kind = entryKind;
          patch.amount = cents;
          patch.groupId = grpId;
        }
        await apiPut(`/api/personal/ledger/entries/${encodeURIComponent(editingEntry.id)}`, patch);
        pushToast("流水已更新", "success");
      } else {
        await apiPost("/api/personal/ledger/entries", {
          person: cleanPerson,
          kind: entryKind,
          amount: cents,
          date: entryDate,
          channel: entryChannel,
          note: entryNote.trim(),
          images: entryImages,
          categoryId: catId,
          groupId: grpId,
        });
        pushToast("已记录新流水", "success");
      }
      setEntryDialogOpen(false);
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("保存流水失败", "error", getErrMsg(err, "请检查表单内容"));
    } finally {
      setSavingEntry(false);
    }
  };

  const handleConfirmDeleteEntry = async () => {
    if (!deleteEntryTarget) return;
    setDeletingEntry(true);
    try {
      await apiDelete(`/api/personal/ledger/entries/${encodeURIComponent(deleteEntryTarget.id)}`);
      pushToast("已删除流水记录", "success");
      setDeleteEntryTarget(null);
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("删除失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setDeletingEntry(false);
    }
  };

  // Categories CRUD
  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCatName.trim();
    if (!name) {
      pushToast("请输入自定义类型名称", "warning");
      return;
    }
    setSavingCategory(true);
    try {
      await apiPost("/api/personal/ledger/categories", { name, baseKind: newCatBaseKind });
      setNewCatName("");
      pushToast(`已添加分类「${name}」`, "success");
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("添加分类失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    setDeletingCatId(catId);
    try {
      await apiDelete(`/api/personal/ledger/categories/${encodeURIComponent(catId)}`);
      pushToast("已删除自定义分类", "success");
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("删除分类失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setDeletingCatId(null);
    }
  };

  // Groups CRUD
  const openCreateGroup = () => {
    setEditingGroup(null);
    setGroupNameInput("");
    setGroupPersonInput("");
    setGroupNoteInput("");
    setGroupMemberIds([]);
    setGroupDialogOpen(true);
  };

  const openEditGroup = (grp: LedgerGroup) => {
    setEditingGroup(grp);
    setGroupNameInput(grp.name);
    setGroupPersonInput(grp.person);
    setGroupNoteInput(grp.note || "");
    setGroupMemberIds([...grp.memberIds]);
    setGroupDialogOpen(true);
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = groupNameInput.trim();
    const person = groupPersonInput.trim();
    if (!name || !person) {
      pushToast("请填写分组名称与联系人", "warning");
      return;
    }
    setSavingGroup(true);
    try {
      const payload = {
        name,
        person,
        note: groupNoteInput.trim(),
        memberIds: groupMemberIds,
      };
      if (editingGroup) {
        await apiPut(`/api/personal/ledger/groups/${encodeURIComponent(editingGroup.id)}`, payload);
        pushToast("借款分组已更新", "success");
      } else {
        await apiPost("/api/personal/ledger/groups", payload);
        pushToast("借款分组已创建", "success");
      }
      setGroupDialogOpen(false);
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("保存借款分组失败", "error", getErrMsg(err, "请检查成员流水是否匹配"));
    } finally {
      setSavingGroup(false);
    }
  };

  const handleConfirmDeleteGroup = async () => {
    if (!deleteGroupTarget) return;
    setDeletingGroup(true);
    try {
      await apiDelete(`/api/personal/ledger/groups/${encodeURIComponent(deleteGroupTarget.id)}`);
      pushToast("已删除借款分组", "success");
      if (groupFilter === deleteGroupTarget.id) setGroupFilter("");
      setDeleteGroupTarget(null);
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("删除分组失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setDeletingGroup(false);
    }
  };

  // FIFO Group Payment
  const openPayGroup = (grp: LedgerGroup) => {
    setPayGroupTarget(grp);
    setPayAmountYuan(grp.remainingAmount > 0 ? centsToYuanInput(grp.remainingAmount) : "");
    setPayDate(todayIsoDate());
    setPayChannel("微信");
    setPayNote("");
  };

  const executeGroupPay = async (
    groupId: string,
    groupName: string,
    payload: { amount: number; date: string; channel: string; note: string },
    allowOverpay: boolean
  ) => {
    setPayingGroup(true);
    try {
      const res = await apiPost<{ ok: boolean; entries?: LedgerEntry[]; overpaid?: boolean }>(
        `/api/personal/ledger/groups/${encodeURIComponent(groupId)}/pay`,
        { ...payload, allowOverpay }
      );
      setPayGroupTarget(null);
      setOverpayPending(null);
      pushToast(
        res?.overpaid
          ? `已完成超额 FIFO 分摊还款（共生成 ${res.entries?.length || 0} 笔子流水）`
          : `已完成 FIFO 还款（分摊至 ${res?.entries?.length || 0} 笔本金）`,
        "success"
      );
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      if (err instanceof ApiError && err.status === 400) {
        const data = (err.data || {}) as {
          code?: string;
          remainingAmount?: number;
          requestedAmount?: number;
          overpayAmount?: number;
        };
        if (data.code === "OVERPAY") {
          setOverpayPending({
            groupId,
            groupName,
            payload,
            remainingAmount: Number(data.remainingAmount || 0),
            requestedAmount: Number(data.requestedAmount || payload.amount),
            overpayAmount: Number(data.overpayAmount || 0),
          });
          return;
        }
      }
      pushToast("FIFO 还款失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setPayingGroup(false);
    }
  };

  const handlePayGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payGroupTarget) return;
    const cents = parseYuanToCents(payAmountYuan);
    if (!cents) {
      pushToast("请输入有效的还款金额（元，最多两位小数）", "warning");
      return;
    }
    await executeGroupPay(
      payGroupTarget.id,
      payGroupTarget.name,
      {
        amount: cents,
        date: payDate,
        channel: payChannel,
        note: payNote.trim(),
      },
      false
    );
  };

  const handleConfirmRevokePayment = async () => {
    if (!revokePaymentTarget) return;
    setRevokingPayment(true);
    try {
      const res = await apiPost<{ ok: boolean; revokedEntriesCount?: number }>(
        `/api/personal/ledger/group-payments/${encodeURIComponent(revokePaymentTarget.id)}/revoke`
      );
      pushToast(
        `已撤销该笔组还款（同步撤回 ${res?.revokedEntriesCount ?? 0} 笔分摊流水）`,
        "success"
      );
      setRevokePaymentTarget(null);
      await fetchOverview(true);
    } catch (err) {
      if (handleLockedError(err)) return;
      pushToast("撤销还款失败", "error", getErrMsg(err, "请稍后重试"));
    } finally {
      setRevokingPayment(false);
    }
  };

  // Derived data
  const summary: LedgerSummary = overview?.summary ?? {
    totalLent: 0,
    totalCollected: 0,
    netReceivable: 0,
    totalBorrowed: 0,
    totalRepaid: 0,
    netPayable: 0,
    totalGiftOut: 0,
    totalGiftIn: 0,
    contactCount: 0,
    entryCount: 0,
  };
  const contacts = overview?.contacts ?? [];
  const entries = overview?.entries ?? [];
  const groups = overview?.groups ?? [];
  const categories = overview?.categories ?? [];

  const groupNameMap = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  // Compatible groups for Entry Dialog
  const compatibleEntryGroups = useMemo(() => {
    if (entryKind !== "lend" && entryKind !== "borrow") return [];
    const person = entryPerson.trim();
    if (!person) return [];
    return groups.filter(
      (g) => g.person === person && (!g.direction || g.direction === entryKind)
    );
  }, [groups, entryPerson, entryKind]);

  // Eligible principal entries for Group Dialog
  const eligibleGroupPrincipals = useMemo(() => {
    const person = groupPersonInput.trim();
    if (!person) return [];
    const selectedEntries = allUnfilteredEntries.filter((e) => groupMemberIds.includes(e.id));
    const lockedDir = selectedEntries.length > 0 ? selectedEntries[0].kind : "";
    return allUnfilteredEntries.filter((e) => {
      if (e.person !== person) return false;
      if (e.kind !== "lend" && e.kind !== "borrow") return false;
      if (lockedDir && e.kind !== lockedDir) return false;
      return true;
    });
  }, [allUnfilteredEntries, groupPersonInput, groupMemberIds]);

  const filteredContacts = useMemo(() => {
    const kw = contactSearch.trim().toLowerCase();
    if (!kw) return contacts;
    return contacts.filter((c) => c.person.toLowerCase().includes(kw));
  }, [contacts, contactSearch]);

  const filteredGroups = useMemo(() => {
    const kw = groupSearch.trim().toLowerCase();
    if (!kw) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(kw) ||
        g.person.toLowerCase().includes(kw) ||
        g.note.toLowerCase().includes(kw)
    );
  }, [groups, groupSearch]);

  const drawerContact = useMemo(
    () => (drawerPerson ? contacts.find((c) => c.person === drawerPerson) || null : null),
    [contacts, drawerPerson]
  );

  const drawerEntries = useMemo(
    () =>
      drawerPerson ? allUnfilteredEntries.filter((e) => e.person === drawerPerson) : [],
    [allUnfilteredEntries, drawerPerson]
  );

  // ==================== PIN Gate Render ====================
  if (checkingLock) {
    return (
      <PageFrame>
        <PageHeader title="人情往来账" description="正在检查二级密码锁定状态..." />
        <LoadingGrid count={4} />
      </PageFrame>
    );
  }

  if (!lockStatus.pinConfigured || !lockStatus.unlocked) {
    const isSetup = !lockStatus.pinConfigured;
    return (
      <PageFrame>
        <PageHeader
          title="人情往来账"
          description="私密借贷、礼金往来与分期还款台账，受独立二级密码保护"
          badge={<StatusPill status="warning" label={isSetup ? "待设置二级密码" : "已锁定"} />}
        />

        <div className="mx-auto flex w-full max-w-md flex-col justify-center py-8">
          <Card>
            <CardHeader className="space-y-2 text-center">
              <div className="mx-auto flex size-12 items-center justify-center rounded-xl border border-border bg-muted text-foreground">
                {isSetup ? <ShieldCheckIcon size={24} /> : <LockKeyIcon size={24} />}
              </div>
              <CardTitle className="text-base">
                {isSetup ? "首次使用：设置往来账二级密码" : "往来账已锁定"}
              </CardTitle>
              <CardDescription>
                {isSetup
                  ? "请设置 4–20 位非空白二级密码，用于保护您的借贷流水与凭据附件。解锁后 15 分钟无操作将自动锁定。"
                  : "请输入二级密码以解锁往来账明细与凭据附件。"}
              </CardDescription>
            </CardHeader>

            <CardContent>
              <form onSubmit={(e) => void handlePinGateSubmit(e)} className="space-y-4">
                {pinError && (
                  <Alert variant="destructive">
                    <WarningCircleIcon size={16} />
                    <AlertTitle>验证失败</AlertTitle>
                    <AlertDescription>{pinError}</AlertDescription>
                  </Alert>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="ledger-pin">
                    {isSetup ? "设置二级密码（4–20 位）" : "二级密码"}
                  </Label>
                  <Input
                    id="ledger-pin"
                    type="password"
                    autoFocus
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder={isSetup ? "输入 4–20 位非空白字符" : "输入二级密码"}
                    autoComplete={isSetup ? "new-password" : "current-password"}
                  />
                </div>

                {isSetup && (
                  <div className="space-y-1.5">
                    <Label htmlFor="ledger-pin-confirm">确认二级密码</Label>
                    <Input
                      id="ledger-pin-confirm"
                      type="password"
                      value={pinConfirm}
                      onChange={(e) => setPinConfirm(e.target.value)}
                      placeholder="再次输入二级密码"
                      autoComplete="new-password"
                    />
                  </div>
                )}

                <Button type="submit" className="w-full" disabled={pinBusy || !pinInput}>
                  {pinBusy ? <Spinner className="size-4" /> : <LockKeyOpenIcon size={16} />}
                  <span>{isSetup ? "设置密码并进入" : "解锁往来账"}</span>
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </PageFrame>
    );
  }

  // ==================== Unlocked View Render ====================
  const giftNet = summary.totalGiftIn - summary.totalGiftOut;
  const hasEntryFilters = Boolean(
    debouncedQuery || personFilter || groupFilter || (kindFilter && kindFilter !== SENTINEL_ALL)
  );

  return (
    <PageFrame>
      <PageHeader
        title="人情往来账"
        description="统一管理借贷、收礼随礼与借款分组 FIFO 分摊还款"
        badge={
          <StatusPill
            status="success"
            label={
              lockStatus.expiresAt
                ? `已解锁 · ${fmtTimeShort(lockStatus.expiresAt)} 自动锁`
                : "已解锁"
            }
          />
        }
        actions={
          <>
            <Button size="sm" onClick={() => openCreateEntry(personFilter)}>
              <PlusIcon size={15} />
              <span>记一笔</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCategoriesOpen(true)}>
              <TagIcon size={15} />
              <span>自定义分类</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("csv")}
            >
              <DownloadSimpleIcon size={15} />
              <span>{exportingFormat === "csv" ? "导出中..." : "CSV"}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("json")}
            >
              <DownloadSimpleIcon size={15} />
              <span>{exportingFormat === "json" ? "导出中..." : "JSON"}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCurPinInput("");
                setNewPinInput("");
                setNewPinConfirm("");
                setChangePinError("");
                setChangePinOpen(true);
              }}
            >
              <KeyIcon size={15} />
              <span>修改 PIN</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => void handleLockNow()}>
              <LockKeyIcon size={15} />
              <span>立即锁定</span>
            </Button>
          </>
        }
      />

      {/* KPI Strip */}
      <KpiStrip columns={4}>
        <KpiCard
          label="净应收"
          value={formatCents(summary.netReceivable)}
          hint={`借出 ${formatCents(summary.totalLent)} · 已收回 ${formatCents(summary.totalCollected)}`}
          tone={summary.netReceivable > 0 ? "info" : "default"}
          icon={<HandCoinsIcon size={17} />}
        />
        <KpiCard
          label="净应付"
          value={formatCents(summary.netPayable)}
          hint={`借入 ${formatCents(summary.totalBorrowed)} · 已偿还 ${formatCents(summary.totalRepaid)}`}
          tone={summary.netPayable > 0 ? "warning" : "default"}
          icon={<WalletIcon size={17} />}
        />
        <KpiCard
          label="礼金净额"
          value={formatCents(giftNet, { signed: true })}
          hint={`收礼 ${formatCents(summary.totalGiftIn)} · 随礼 ${formatCents(summary.totalGiftOut)}`}
          tone={giftNet > 0 ? "success" : giftNet < 0 ? "destructive" : "default"}
          icon={<GiftIcon size={17} />}
        />
        <KpiCard
          label="往来人数 / 笔数"
          value={`${summary.contactCount} 人 / ${summary.entryCount} 笔`}
          hint={`${groups.length} 个借款分组 · ${categories.length} 个自定义分类`}
          tone="default"
          icon={<UsersIcon size={17} />}
        />
      </KpiStrip>

      {/* Main 3 Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => {
          if (v) setActiveTab(v as LedgerTab);
        }}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="entries" className="gap-1.5">
              <ListBulletsIcon size={15} />
              <span>明细流水</span>
              <Badge variant="secondary" className="ml-0.5 tabular-nums">
                {entries.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="contacts" className="gap-1.5">
              <UsersIcon size={15} />
              <span>往来人员</span>
              <Badge variant="secondary" className="ml-0.5 tabular-nums">
                {contacts.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="groups" className="gap-1.5">
              <FolderSimpleIcon size={15} />
              <span>借款分组</span>
              <Badge variant="secondary" className="ml-0.5 tabular-nums">
                {groups.length}
              </Badge>
            </TabsTrigger>
          </TabsList>

          <Button
            variant="outline"
            size="icon-sm"
            disabled={refreshing}
            onClick={() => void fetchOverview(true)}
            title="刷新往来账"
          >
            <ArrowsClockwiseIcon size={15} className={refreshing ? "animate-spin" : undefined} />
          </Button>
        </div>

        {/* ==================== Tab 1: 明细流水 ==================== */}
        <TabsContent value="entries" className="space-y-4">
          <ToolbarBar
            left={
              <>
                <div className="relative w-full sm:w-64">
                  <MagnifyingGlassIcon
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="sm"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="搜索姓名、渠道、分类或备注..."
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

                <div className="w-36">
                  <Select
                    size="sm"
                    value={kindFilter}
                    onValueChange={(v) => setKindFilter(String(v || SENTINEL_ALL))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="全部类型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value={SENTINEL_ALL}>
                          <SelectItemText>全部类型</SelectItemText>
                        </SelectItem>
                        {ALL_KINDS.map((k) => (
                          <SelectItem key={k} value={k}>
                            <SelectItemText>{KIND_META[k].label}</SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                {personFilter && (
                  <Badge
                    variant="info"
                    className="cursor-pointer gap-1"
                    onClick={() => setPersonFilter("")}
                  >
                    <UsersIcon size={12} />
                    <span>联系人：{personFilter}</span>
                    <XIcon size={11} />
                  </Badge>
                )}

                {groupFilter && (
                  <Badge
                    variant="secondary"
                    className="cursor-pointer gap-1"
                    onClick={() => setGroupFilter("")}
                  >
                    <FolderSimpleIcon size={12} />
                    <span>分组：{groupNameMap.get(groupFilter) || groupFilter}</span>
                    <XIcon size={11} />
                  </Badge>
                )}

                {hasEntryFilters && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setSearchInput("");
                      setKindFilter(SENTINEL_ALL);
                      setPersonFilter("");
                      setGroupFilter("");
                    }}
                  >
                    重置筛选
                  </Button>
                )}
              </>
            }
            right={
              <Button size="sm" variant="outline" onClick={() => openCreateEntry(personFilter)}>
                <PlusIcon size={14} />
                <span>新增流水</span>
              </Button>
            }
          />

          {loadingData && !overview ? (
            <LoadingGrid count={4} />
          ) : entries.length === 0 ? (
            <EmptyBlock
              icon={<ReceiptIcon size={24} />}
              title={hasEntryFilters ? "未找到匹配的流水" : "暂无往来流水"}
              description={
                hasEntryFilters
                  ? "尝试调整搜索关键词、类型或联系人筛选条件。"
                  : "点击右上角「记一笔」添加第一条借贷或礼金往来记录。"
              }
              action={
                hasEntryFilters ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchInput("");
                      setKindFilter(SENTINEL_ALL);
                      setPersonFilter("");
                      setGroupFilter("");
                    }}
                  >
                    清除筛选
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => openCreateEntry()}>
                    <PlusIcon size={14} />
                    <span>记一笔</span>
                  </Button>
                )
              }
            />
          ) : (
            <SectionCard flush>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">日期</TableHead>
                      <TableHead className="w-28">往来对象</TableHead>
                      <TableHead className="w-36">类型 / 分类</TableHead>
                      <TableHead className="w-36 text-right">金额</TableHead>
                      <TableHead className="w-24">渠道</TableHead>
                      <TableHead>备注 / 凭证</TableHead>
                      <TableHead className="w-24 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {entries.map((entry) => {
                      const meta = KIND_META[entry.kind] || KIND_META.lend;
                      const isPrincipal = entry.kind === "lend" || entry.kind === "borrow";
                      const isGroupChild = Boolean(entry.groupPaymentId);
                      const grpName = entry.groupId ? groupNameMap.get(entry.groupId) : "";
                      return (
                        <TableRow key={entry.id}>
                          <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                            {entry.date}
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-medium">
                            <button
                              type="button"
                              onClick={() => setDrawerPerson(entry.person)}
                              className="text-left text-foreground hover:underline"
                            >
                              {entry.person}
                            </button>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant={meta.badgeVariant}>{meta.label}</Badge>
                              {entry.categoryName && (
                                <Badge variant="outline">{entry.categoryName}</Badge>
                              )}
                              {isGroupChild && (
                                <Badge variant="secondary" title="由借款分组 FIFO 还款自动分摊生成">
                                  分组分摊
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right">
                            <div className="font-semibold tabular-nums text-foreground">
                              {formatCents(entry.amount)}
                            </div>
                            {isPrincipal && typeof entry.remainingAmount === "number" && (
                              <div className="text-[11px] text-muted-foreground tabular-nums">
                                {entry.remainingAmount === 0
                                  ? "已结清"
                                  : `剩 ${formatCents(entry.remainingAmount)}`}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                            {entry.channel || "其他"}
                          </TableCell>
                          <TableCell className="max-w-xs">
                            <div className="space-y-1">
                              {grpName && (
                                <button
                                  type="button"
                                  onClick={() => setGroupFilter(entry.groupId)}
                                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                                >
                                  <FolderSimpleIcon size={12} />
                                  <span>{grpName}</span>
                                </button>
                              )}
                              {entry.note && (
                                <p className="truncate text-xs text-foreground" title={entry.note}>
                                  {entry.note}
                                </p>
                              )}
                              {entry.images && entry.images.length > 0 && (
                                <div className="flex items-center gap-1 pt-0.5">
                                  {entry.images.map((imgUrl, idx) => (
                                    <button
                                      key={`${imgUrl}-${idx}`}
                                      type="button"
                                      onClick={() => setReceiptPreviewUrl(safeUrl(imgUrl))}
                                      className="size-7 overflow-hidden rounded border border-border bg-muted hover:opacity-80"
                                      title="查看凭证"
                                    >
                                      <img
                                        src={safeUrl(imgUrl)}
                                        alt="凭证"
                                        loading="lazy"
                                        className="size-full object-cover"
                                      />
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => openEditEntry(entry)}
                                title="编辑流水"
                              >
                                <PencilSimpleIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                disabled={isGroupChild}
                                className="text-destructive-soft-foreground hover:text-destructive-soft-foreground"
                                onClick={() => setDeleteEntryTarget(entry)}
                                title={
                                  isGroupChild
                                    ? "分组分摊子流水请在「借款分组」中撤销组还款"
                                    : "删除流水"
                                }
                              >
                                <TrashIcon size={14} />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>
          )}
        </TabsContent>

        {/* ==================== Tab 2: 往来人员 ==================== */}
        <TabsContent value="contacts" className="space-y-4">
          <ToolbarBar
            left={
              <div className="relative w-full sm:w-64">
                <MagnifyingGlassIcon
                  size={15}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  size="sm"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="筛选联系人姓名..."
                  className="pl-8 pr-7"
                />
                {contactSearch && (
                  <button
                    type="button"
                    onClick={() => setContactSearch("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon size={13} />
                  </button>
                )}
              </div>
            }
          />

          {filteredContacts.length === 0 ? (
            <EmptyBlock
              icon={<UsersIcon size={24} />}
              title="暂无往来联系人"
              description="新增借贷或礼金流水后，系统会自动按往来对象汇总统计。"
            />
          ) : (
            <SectionCard flush>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>联系人</TableHead>
                      <TableHead className="text-right">净应收</TableHead>
                      <TableHead className="text-right">借出 / 收回</TableHead>
                      <TableHead className="text-right">净应付</TableHead>
                      <TableHead className="text-right">借入 / 偿还</TableHead>
                      <TableHead className="text-right">收礼 / 随礼</TableHead>
                      <TableHead className="text-right">笔数 / 最近往来</TableHead>
                      <TableHead className="w-24 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredContacts.map((c) => (
                      <TableRow
                        key={c.person}
                        className="cursor-pointer"
                        onClick={() => setDrawerPerson(c.person)}
                      >
                        <TableCell className="font-medium text-foreground">{c.person}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {c.receivable !== 0 ? (
                            <Badge variant={c.receivable > 0 ? "info" : "success"}>
                              {formatCents(c.receivable)}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">¥0.00</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {formatCents(c.lent)} / {formatCents(c.collected)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {c.payable !== 0 ? (
                            <Badge variant={c.payable > 0 ? "warning" : "secondary"}>
                              {formatCents(c.payable)}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">¥0.00</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {formatCents(c.borrowed)} / {formatCents(c.repaid)}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {formatCents(c.giftIn)} / {formatCents(c.giftOut)}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          <div>{c.entryCount} 笔</div>
                          <div className="font-mono">{c.lastDate}</div>
                        </TableCell>
                        <TableCell className="text-right" onClick={(ev) => ev.stopPropagation()}>
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => setDrawerPerson(c.person)}
                          >
                            查看明细
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>
          )}
        </TabsContent>

        {/* ==================== Tab 3: 借款分组 ==================== */}
        <TabsContent value="groups" className="space-y-4">
          <ToolbarBar
            left={
              <div className="relative w-full sm:w-64">
                <MagnifyingGlassIcon
                  size={15}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  size="sm"
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                  placeholder="搜索分组名称或联系人..."
                  className="pl-8 pr-7"
                />
                {groupSearch && (
                  <button
                    type="button"
                    onClick={() => setGroupSearch("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon size={13} />
                  </button>
                )}
              </div>
            }
            right={
              <Button size="sm" onClick={openCreateGroup}>
                <PlusIcon size={15} />
                <span>新建借款分组</span>
              </Button>
            }
          />

          {filteredGroups.length === 0 ? (
            <EmptyBlock
              icon={<FolderSimpleIcon size={24} />}
              title="暂无借款分组"
              description="将同一联系人的多笔借出或借入本金归为一组，支持一键 FIFO 先进先出自动分摊还款与撤销。"
              action={
                <Button size="sm" onClick={openCreateGroup}>
                  <PlusIcon size={14} />
                  <span>新建借款分组</span>
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {filteredGroups.map((grp) => {
                const pct =
                  grp.totalAmount > 0
                    ? Math.min(100, Math.round((grp.paidAmount / grp.totalAmount) * 100))
                    : 0;
                const settled = grp.totalAmount > 0 && grp.remainingAmount === 0;
                const dirLabel =
                  grp.direction === "lend"
                    ? "借出分组"
                    : grp.direction === "borrow"
                      ? "借入分组"
                      : "未关联本金";
                return (
                  <Card key={grp.id} size="sm" className="flex flex-col">
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <CardTitle className="text-base font-semibold">{grp.name}</CardTitle>
                            <Badge variant="outline">{grp.person}</Badge>
                            <Badge
                              variant={
                                grp.direction === "lend"
                                  ? "info"
                                  : grp.direction === "borrow"
                                    ? "warning"
                                    : "secondary"
                              }
                            >
                              {dirLabel}
                            </Badge>
                          </div>
                          {grp.note && (
                            <CardDescription className="text-xs">{grp.note}</CardDescription>
                          )}
                        </div>
                        <StatusPill
                          status={
                            grp.members.length === 0
                              ? "secondary"
                              : settled
                                ? "success"
                                : "warning"
                          }
                          label={
                            grp.members.length === 0
                              ? "空分组"
                              : settled
                                ? "已结清"
                                : `待还 ${formatCents(grp.remainingAmount)}`
                          }
                        />
                      </div>
                    </CardHeader>

                    <CardContent className="flex-1 space-y-4">
                      {/* Progress bar */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs tabular-nums">
                          <span className="text-muted-foreground">
                            已还 <strong className="text-foreground">{formatCents(grp.paidAmount)}</strong>{" "}
                            / 总额 {formatCents(grp.totalAmount)}
                          </span>
                          <span className="font-medium text-foreground">{pct}%</span>
                        </div>
                        <Progress
                          value={pct}
                          max={100}
                          tone={settled ? "success" : "default"}
                        />
                      </div>

                      {/* Member principal entries */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                          <span>本金明细（按 FIFO 顺序，共 {grp.members.length} 笔）</span>
                          <span className="tabular-nums">剩余</span>
                        </div>
                        {grp.members.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            尚未绑定借出/借入本金，点击「编辑」勾选关联流水。
                          </p>
                        ) : (
                          <div className="divide-y divide-border rounded-lg border border-border">
                            {grp.members.map((m) => (
                              <div
                                key={m.id}
                                className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <span className="font-mono text-muted-foreground tabular-nums">
                                    {m.date}
                                  </span>
                                  <span className="truncate text-foreground">
                                    {m.note || (m.kind === "lend" ? "借出本金" : "借入本金")}
                                  </span>
                                </div>
                                <div className="shrink-0 text-right tabular-nums">
                                  <span className="font-medium text-foreground">
                                    {formatCents(m.remainingAmount)}
                                  </span>
                                  <span className="ml-1 text-muted-foreground">
                                    / {formatCents(m.amount)}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Group payments history */}
                      {grp.payments.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-xs font-medium text-muted-foreground">
                            组还款记录（{grp.payments.length} 笔）
                          </div>
                          <div className="divide-y divide-border rounded-lg border border-border">
                            {grp.payments.map((p) => (
                              <div
                                key={p.id}
                                className={cn(
                                  "flex items-center justify-between gap-2 px-3 py-1.5 text-xs",
                                  p.revoked && "opacity-55 line-through"
                                )}
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-muted-foreground tabular-nums">
                                      {p.date}
                                    </span>
                                    <span className="font-semibold text-foreground tabular-nums">
                                      {formatCents(p.amount)}
                                    </span>
                                    <Badge variant="outline">
                                      {p.channel}
                                    </Badge>
                                    {p.revoked && (
                                      <Badge variant="secondary">
                                        已撤销
                                      </Badge>
                                    )}
                                  </div>
                                  {p.note && (
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {p.note}
                                    </div>
                                  )}
                                </div>
                                {!p.revoked && (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => setRevokePaymentTarget(p)}
                                  >
                                    <ArrowCounterClockwiseIcon size={13} />
                                    <span>撤销</span>
                                  </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </CardContent>

                    <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      <Button
                        size="sm"
                        disabled={grp.members.length === 0}
                        onClick={() => openPayGroup(grp)}
                      >
                        <CoinsIcon size={15} />
                        <span>FIFO 还款</span>
                      </Button>

                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setGroupFilter(grp.id);
                            setActiveTab("entries");
                          }}
                        >
                          <FunnelIcon size={13} />
                          <span>看流水</span>
                        </Button>
                        <Button variant="outline" size="xs" onClick={() => openEditGroup(grp)}>
                          <PencilSimpleIcon size={13} />
                          <span>编辑</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-destructive-soft-foreground hover:text-destructive-soft-foreground"
                          onClick={() => setDeleteGroupTarget(grp)}
                          title="删除分组"
                        >
                          <TrashIcon size={14} />
                        </Button>
                      </div>
                    </CardFooter>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* ==================== Create / Edit Entry Dialog ==================== */}
      <Dialog open={entryDialogOpen} onOpenChange={setEntryDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingEntry ? "编辑往来流水" : "新增往来流水"}</DialogTitle>
            <DialogDescription>
              {editingEntry?.groupPaymentId
                ? "此记录为分组还款自动分摊生成的子流水，仅支持修改日期、渠道、分类、备注与凭证。"
                : "输入金额以元为单位（如 250.50），提交时自动精确转换为分存储。"}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSaveEntry(e)}>
            <DialogBody className="space-y-3.5 max-h-[68vh] overflow-y-auto">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>往来对象 *</Label>
                  <Input
                    value={entryPerson}
                    onChange={(e) => setEntryPerson(e.target.value)}
                    disabled={Boolean(editingEntry?.groupPaymentId)}
                    placeholder="联系人姓名"
                    maxLength={60}
                  />
                  {!editingEntry?.groupPaymentId && contacts.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {contacts.slice(0, 6).map((c) => (
                        <button
                          key={c.person}
                          type="button"
                          onClick={() => setEntryPerson(c.person)}
                          className={cn(
                            "rounded border border-border px-1.5 py-0.5 text-[11px] transition-colors",
                            entryPerson === c.person
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-muted/60 text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {c.person}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label>金额（元）*</Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={entryAmountYuan}
                    onChange={(e) => setEntryAmountYuan(e.target.value)}
                    disabled={Boolean(editingEntry?.groupPaymentId)}
                    placeholder="例如 500 或 128.50"
                    className="tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>往来类型 *</Label>
                  <Select
                    value={entryKind}
                    disabled={Boolean(editingEntry?.groupPaymentId)}
                    onValueChange={(v) => {
                      if (v) {
                        setEntryKind(v as LedgerKind);
                        setEntryGroupId(SENTINEL_NONE);
                      }
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择类型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {ALL_KINDS.map((k) => (
                          <SelectItem key={k} value={k}>
                            <SelectItemText>
                              {KIND_META[k].label} · {KIND_META[k].description.slice(0, 4)}
                            </SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>自定义分类（可选）</Label>
                  <Select
                    value={entryCategoryId}
                    onValueChange={(v) => {
                      const val = String(v || SENTINEL_NONE);
                      setEntryCategoryId(val);
                      if (val !== SENTINEL_NONE && !editingEntry?.groupPaymentId) {
                        const found = categories.find((c) => c.id === val);
                        if (found) setEntryKind(found.baseKind);
                      }
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="不使用自定义分类" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value={SENTINEL_NONE}>
                          <SelectItemText>不使用自定义分类</SelectItemText>
                        </SelectItem>
                        {categories.map((cat) => (
                          <SelectItem key={cat.id} value={cat.id}>
                            <SelectItemText>
                              {cat.name}（{KIND_META[cat.baseKind]?.label || cat.baseKind}）
                            </SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>日期 *</Label>
                  <Input
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>交易渠道</Label>
                  <Select
                    value={entryChannel}
                    onValueChange={(v) => setEntryChannel(String(v || "其他"))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择渠道" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {LEDGER_CHANNELS.map((ch) => (
                          <SelectItem key={ch} value={ch}>
                            <SelectItemText>{ch}</SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {!editingEntry?.groupPaymentId &&
                (entryKind === "lend" || entryKind === "borrow") &&
                compatibleEntryGroups.length > 0 && (
                  <div className="space-y-1.5">
                    <Label>加入借款分组（可选）</Label>
                    <Select
                      value={entryGroupId}
                      onValueChange={(v) => setEntryGroupId(String(v || SENTINEL_NONE))}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="不加入分组" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value={SENTINEL_NONE}>
                            <SelectItemText>不加入分组</SelectItemText>
                          </SelectItem>
                          {compatibleEntryGroups.map((g) => (
                            <SelectItem key={g.id} value={g.id}>
                              <SelectItemText>
                                {g.name}（剩 {formatCents(g.remainingAmount)}）
                              </SelectItemText>
                            </SelectItem>
                          ))}
                        </SelectList>
                      </SelectContent>
                    </Select>
                  </div>
                )}

              <div className="space-y-1.5">
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={entryNote}
                  onChange={(e) => setEntryNote(e.target.value)}
                  placeholder="用途说明、约定还款日期等..."
                  maxLength={2000}
                />
              </div>

              {/* Receipt upload */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>
                    转账凭证 ({entryImages.length}/{MAX_RECEIPT_IMAGES})
                  </Label>
                  <input
                    ref={receiptFileRef}
                    data-raw-control
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      void handleReceiptUpload(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={uploadingReceipt || entryImages.length >= MAX_RECEIPT_IMAGES}
                    onClick={() => receiptFileRef.current?.click()}
                  >
                    {uploadingReceipt ? (
                      <Spinner className="size-3" />
                    ) : (
                      <UploadSimpleIcon size={13} />
                    )}
                    <span>上传凭证图片</span>
                  </Button>
                </div>

                {entryImages.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {entryImages.map((url, idx) => (
                      <div
                        key={`${url}-${idx}`}
                        className="relative size-16 overflow-hidden rounded-lg border border-border bg-muted"
                      >
                        <img
                          src={safeUrl(url)}
                          alt={`凭证 ${idx + 1}`}
                          className="size-full cursor-pointer object-cover"
                          onClick={() => setReceiptPreviewUrl(safeUrl(url))}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setEntryImages((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full border border-border bg-card text-foreground hover:bg-destructive hover:text-destructive-foreground"
                        >
                          <XIcon size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEntryDialogOpen(false)}
                disabled={savingEntry}
              >
                取消
              </Button>
              <Button type="submit" disabled={savingEntry || uploadingReceipt}>
                {savingEntry && <Spinner className="size-3.5" />}
                <span>{editingEntry ? "保存修改" : "确认记账"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Custom Categories Dialog ==================== */}
      <Dialog open={categoriesOpen} onOpenChange={setCategoriesOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>自定义往来分类</DialogTitle>
            <DialogDescription>
              创建更细分的往来标签（如婚礼随礼、装修借款），关联基础会计方向。
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            <form onSubmit={(e) => void handleCreateCategory(e)} className="flex flex-col gap-2 sm:flex-row">
              <Input
                size="sm"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="新分类名称（1–40 字）"
                maxLength={40}
                className="flex-1"
              />
              <div className="w-full sm:w-28">
                <Select
                  size="sm"
                  value={newCatBaseKind}
                  onValueChange={(v) => {
                    if (v) setNewCatBaseKind(v as LedgerKind);
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {ALL_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          <SelectItemText>{KIND_META[k].label}</SelectItemText>
                        </SelectItem>
                      ))}
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" size="sm" disabled={savingCategory || !newCatName.trim()}>
                {savingCategory ? <Spinner className="size-3.5" /> : <PlusIcon size={14} />}
                <span>添加</span>
              </Button>
            </form>

            <Separator />

            {categories.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                暂无自定义分类，可在上方直接添加。
              </p>
            ) : (
              <div className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {categories.map((cat) => (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate font-medium">{cat.name}</span>
                      <Badge variant={KIND_META[cat.baseKind]?.badgeVariant || "outline"}>
                        {KIND_META[cat.baseKind]?.label || cat.baseKind}
                      </Badge>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={deletingCatId === cat.id}
                      className="text-destructive-soft-foreground hover:text-destructive-soft-foreground"
                      onClick={() => void handleDeleteCategory(cat.id)}
                      title="删除分类"
                    >
                      <TrashIcon size={14} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCategoriesOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ==================== Create / Edit Group Dialog ==================== */}
      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingGroup ? "编辑借款分组" : "新建借款分组"}</DialogTitle>
            <DialogDescription>
              同一分组只能绑定同一联系人的纯「借出」或纯「借入」本金流水。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSaveGroup(e)}>
            <DialogBody className="space-y-3.5 max-h-[65vh] overflow-y-auto">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>分组名称 *</Label>
                  <Input
                    value={groupNameInput}
                    onChange={(e) => setGroupNameInput(e.target.value)}
                    placeholder="例如：买车借款 / 装修周转"
                    maxLength={80}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>联系人 *</Label>
                  <Input
                    value={groupPersonInput}
                    onChange={(e) => {
                      setGroupPersonInput(e.target.value);
                      if (e.target.value.trim() !== groupPersonInput.trim()) {
                        setGroupMemberIds([]);
                      }
                    }}
                    placeholder="往来对象姓名"
                    maxLength={60}
                  />
                </div>
              </div>

              {contacts.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {contacts.slice(0, 8).map((c) => (
                    <button
                      key={c.person}
                      type="button"
                      onClick={() => {
                        if (groupPersonInput !== c.person) {
                          setGroupPersonInput(c.person);
                          setGroupMemberIds([]);
                        }
                      }}
                      className={cn(
                        "rounded border border-border px-2 py-0.5 text-xs transition-colors",
                        groupPersonInput === c.person
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-muted/60 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {c.person}
                    </button>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label>分组备注</Label>
                <Input
                  value={groupNoteInput}
                  onChange={(e) => setGroupNoteInput(e.target.value)}
                  placeholder="可选说明"
                  maxLength={1000}
                />
              </div>

              <div className="space-y-2">
                <Label>
                  关联本金流水（已选 {groupMemberIds.length} 笔）
                </Label>
                {!groupPersonInput.trim() ? (
                  <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                    请先输入或选择联系人，系统将列出该联系人可绑定的借出 / 借入本金流水。
                  </p>
                ) : eligibleGroupPrincipals.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                    暂无匹配的借出 / 借入本金流水，可先创建空分组，后续新增流水时再加入。
                  </p>
                ) : (
                  <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                    {eligibleGroupPrincipals.map((entry) => {
                      const checked = groupMemberIds.includes(entry.id);
                      return (
                        <label
                          key={entry.id}
                          className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/50"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(val) => {
                                const next = Boolean(val);
                                setGroupMemberIds((prev) =>
                                  next
                                    ? Array.from(new Set([...prev, entry.id]))
                                    : prev.filter((id) => id !== entry.id)
                                );
                              }}
                            />
                            <Badge variant={KIND_META[entry.kind].badgeVariant}>
                              {KIND_META[entry.kind].label}
                            </Badge>
                            <span className="font-mono text-muted-foreground tabular-nums">
                              {entry.date}
                            </span>
                            <span className="truncate text-foreground">
                              {entry.note || "无备注"}
                            </span>
                          </div>
                          <span className="shrink-0 font-medium tabular-nums">
                            {formatCents(entry.amount)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setGroupDialogOpen(false)}
                disabled={savingGroup}
              >
                取消
              </Button>
              <Button type="submit" disabled={savingGroup}>
                {savingGroup && <Spinner className="size-3.5" />}
                <span>{editingGroup ? "保存分组" : "创建分组"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== FIFO Group Pay Dialog ==================== */}
      <Dialog
        open={Boolean(payGroupTarget)}
        onOpenChange={(open) => !open && setPayGroupTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>借款分组 FIFO 还款</DialogTitle>
            <DialogDescription>
              {payGroupTarget
                ? `「${payGroupTarget.name}」（${payGroupTarget.person}）当前剩余未还 ${formatCents(
                    payGroupTarget.remainingAmount
                  )}，系统将按最早本金优先顺序自动分摊。`
                : ""}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handlePayGroupSubmit(e)}>
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>本次还款金额（元）*</Label>
                  {payGroupTarget && payGroupTarget.remainingAmount > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setPayAmountYuan(centsToYuanInput(payGroupTarget.remainingAmount))
                      }
                    >
                      填入全部剩余（{formatCents(payGroupTarget.remainingAmount)}）
                    </Button>
                  )}
                </div>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={payAmountYuan}
                  onChange={(e) => setPayAmountYuan(e.target.value)}
                  placeholder="例如 1000.00"
                  className="tabular-nums"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>还款日期 *</Label>
                  <Input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>还款渠道</Label>
                  <Select
                    value={payChannel}
                    onValueChange={(v) => setPayChannel(String(v || "其他"))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {LEDGER_CHANNELS.map((ch) => (
                          <SelectItem key={ch} value={ch}>
                            <SelectItemText>{ch}</SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>备注</Label>
                <Input
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="可选备注，默认自动标注分组名称"
                />
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPayGroupTarget(null)}
                disabled={payingGroup}
              >
                取消
              </Button>
              <Button type="submit" disabled={payingGroup || !payAmountYuan.trim()}>
                {payingGroup ? <Spinner className="size-3.5" /> : <ArrowsLeftRightIcon size={15} />}
                <span>执行 FIFO 分摊</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Change PIN Dialog ==================== */}
      <Dialog open={changePinOpen} onOpenChange={setChangePinOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>修改往来账二级密码</DialogTitle>
            <DialogDescription>
              修改后其余会话将自动锁定，当前会话保持解锁状态。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleChangePinSubmit(e)}>
            <DialogBody className="space-y-3">
              {changePinError && (
                <Alert variant="destructive">
                  <WarningCircleIcon size={15} />
                  <AlertDescription>{changePinError}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-1.5">
                <Label>原二级密码</Label>
                <Input
                  type="password"
                  value={curPinInput}
                  onChange={(e) => setCurPinInput(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
              <div className="space-y-1.5">
                <Label>新二级密码（4–20 位非空白字符）</Label>
                <Input
                  type="password"
                  value={newPinInput}
                  onChange={(e) => setNewPinInput(e.target.value)}
                  autoComplete="new-password"
                />
              </div>
              <div className="space-y-1.5">
                <Label>确认新二级密码</Label>
                <Input
                  type="password"
                  value={newPinConfirm}
                  onChange={(e) => setNewPinConfirm(e.target.value)}
                  autoComplete="new-password"
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setChangePinOpen(false)}
                disabled={changePinBusy}
              >
                取消
              </Button>
              <Button type="submit" disabled={changePinBusy}>
                {changePinBusy && <Spinner className="size-3.5" />}
                <span>确认修改</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Contact Detail Drawer ==================== */}
      <Sheet open={Boolean(drawerPerson)} onOpenChange={(open) => !open && setDrawerPerson(null)}>
        <SheetContent className="flex flex-col sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{drawerPerson || "联系人详情"}</SheetTitle>
            <SheetDescription>
              共 {drawerContact?.entryCount || drawerEntries.length} 笔往来记录 · 最近往来{" "}
              {drawerContact?.lastDate || "—"}
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-2">
            {drawerContact && (
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                  <div className="text-[11px] text-muted-foreground">净应收</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums">
                    {formatCents(drawerContact.receivable)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                  <div className="text-[11px] text-muted-foreground">净应付</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums">
                    {formatCents(drawerContact.payable)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                  <div className="text-[11px] text-muted-foreground">礼金净额</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums">
                    {formatCents(drawerContact.giftIn - drawerContact.giftOut, { signed: true })}
                  </div>
                </div>
              </div>
            )}

            <Separator />

            <div className="space-y-2">
              {drawerEntries.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">暂无该联系人流水</p>
              ) : (
                drawerEntries.map((entry) => {
                  const meta = KIND_META[entry.kind] || KIND_META.lend;
                  return (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 text-sm"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={meta.badgeVariant}>{meta.label}</Badge>
                          {entry.categoryName && (
                            <Badge variant="outline">{entry.categoryName}</Badge>
                          )}
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            {entry.date}
                          </span>
                          <span className="text-xs text-muted-foreground">{entry.channel}</span>
                        </div>
                        {entry.note && (
                          <p className="text-xs text-muted-foreground">{entry.note}</p>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-semibold tabular-nums">
                          {formatCents(entry.amount)}
                        </div>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="mt-1 h-6 px-1.5 text-xs"
                          onClick={() => openEditEntry(entry)}
                        >
                          编辑
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <SheetFooter className="border-t border-border pt-3">
            <Button
              variant="outline"
              onClick={() => {
                if (!drawerPerson) return;
                setPersonFilter(drawerPerson);
                setActiveTab("entries");
                setDrawerPerson(null);
              }}
            >
              <FunnelIcon size={14} />
              <span>在流水中筛选</span>
            </Button>
            <Button
              onClick={() => {
                const p = drawerPerson || "";
                setDrawerPerson(null);
                openCreateEntry(p);
              }}
            >
              <PlusIcon size={14} />
              <span>给 TA 记一笔</span>
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* ==================== Receipt Preview Dialog ==================== */}
      <Dialog
        open={Boolean(receiptPreviewUrl)}
        onOpenChange={(open) => !open && setReceiptPreviewUrl(null)}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5 text-sm">
              <ImageIcon size={16} />
              <span>转账凭证预览</span>
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="flex items-center justify-center rounded-lg bg-muted/40 p-2">
            {receiptPreviewUrl && (
              <img
                src={receiptPreviewUrl}
                alt="凭证大图"
                className="max-h-[70vh] max-w-full rounded-md object-contain"
              />
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      {/* ==================== Confirm Dialogs ==================== */}
      <ConfirmDialog
        open={Boolean(deleteEntryTarget)}
        onOpenChange={(open) => !open && setDeleteEntryTarget(null)}
        title="确认删除该笔往来流水？"
        description={
          deleteEntryTarget
            ? `将删除 ${deleteEntryTarget.date} · ${deleteEntryTarget.person} · ${
                KIND_META[deleteEntryTarget.kind]?.label
              } ${formatCents(deleteEntryTarget.amount)}，此操作不可撤销。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        busy={deletingEntry}
        onConfirm={handleConfirmDeleteEntry}
      />

      <ConfirmDialog
        open={Boolean(deleteGroupTarget)}
        onOpenChange={(open) => !open && setDeleteGroupTarget(null)}
        title="确认删除借款分组？"
        description={
          deleteGroupTarget
            ? `将删除分组「${deleteGroupTarget.name}」（${deleteGroupTarget.person}）。原有本金流水和历史还款流水会保留，仅解除分组关系。`
            : ""
        }
        confirmLabel="删除分组"
        destructive
        busy={deletingGroup}
        onConfirm={handleConfirmDeleteGroup}
      />

      <ConfirmDialog
        open={Boolean(revokePaymentTarget)}
        onOpenChange={(open) => !open && setRevokePaymentTarget(null)}
        title="确认撤销该笔组还款？"
        description={
          revokePaymentTarget
            ? `将撤销 ${revokePaymentTarget.date} 的组还款 ${formatCents(
                revokePaymentTarget.amount
              )}，并同步删除其 FIFO 自动分摊生成的全部子流水。`
            : ""
        }
        confirmLabel="确认撤销"
        destructive
        busy={revokingPayment}
        onConfirm={handleConfirmRevokePayment}
      />

      <ConfirmDialog
        open={Boolean(overpayPending)}
        onOpenChange={(open) => !open && setOverpayPending(null)}
        title="还款金额超出剩余未还余额"
        description={
          overpayPending
            ? `分组「${overpayPending.groupName}」当前剩余未还 ${formatCents(
                overpayPending.remainingAmount
              )}，本次输入还款 ${formatCents(
                overpayPending.requestedAmount
              )}，超出 ${formatCents(
                overpayPending.overpayAmount
              )}。确认后将以超额模式（allowOverpay）继续分摊，多出部分会挂入最后一笔本金。`
            : ""
        }
        confirmLabel="确认超额还款"
        busy={payingGroup}
        onConfirm={async () => {
          if (!overpayPending) return;
          await executeGroupPay(
            overpayPending.groupId,
            overpayPending.groupName,
            overpayPending.payload,
            true
          );
        }}
      />
    </PageFrame>
  );
}
