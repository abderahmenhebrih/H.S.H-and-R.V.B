/**
 * Single shared presentation model for the desktop notification center
 * (sidebar popover + full notifications page). Both surfaces consume these
 * helpers so filters, grouping, importance, icons and deep links stay
 * identical — no duplicated mapping.
 *
 * Importance is DERIVED (the engine stores severity/type/route and rarely
 * sets priority): a notification is important when it needs a human decision
 * or signals failure. Routine success events stay normal. Critical/red
 * treatment is reserved for severity === "critical" only.
 */
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
  Banknote,
  Bell,
  ClipboardCheck,
  Package,
  Receipt,
  RefreshCw,
  Settings,
  ShoppingCart,
  Truck,
  Wallet,
} from "lucide-react";
import type { Notification } from "../types/entities/notification";
import { formatNumberForLanguage, resolveLanguage } from "./i18n";

export type NotificationImportance = "normal" | "important";

export function isArchived(n: Notification): boolean {
  return !!(n as any).archivedAt;
}

export function isUnread(n: Notification): boolean {
  return !n.readAt;
}

/** Non-archived only — the authoritative working set for counts and lists. */
export function visibleNotifications(all: Notification[]): Notification[] {
  return all.filter((n) => !isArchived(n));
}

export function getUnreadCount(all: Notification[]): number {
  return visibleNotifications(all).filter(isUnread).length;
}

/**
 * SINGLE importance mapping. Desktop engine types actually emitted:
 * customer_order, task, payment, purchase, sale, expense, transfer, worker,
 * vehicle, inventory, account, sync, system. (No loan/discrepancy/chat types
 * exist on desktop — nothing invented here.)
 *
 * important = needs review/decision or failure:
 * - explicit priority high/urgent (if ever stored)
 * - severity critical (sync failure, out-of-stock, overdue) or warning
 * - customer_order (order awaiting approval)
 */
export function getNotificationImportance(n: Notification): NotificationImportance {
  const stored = (n as any).priority;
  if (stored === "high" || stored === "urgent") return "important";
  if (n.severity === "critical" || n.severity === "warning") return "important";
  if (n.type === "customer_order") return "important";
  return "normal";
}

export function getImportantCount(all: Notification[]): number {
  return visibleNotifications(all).filter((n) => getNotificationImportance(n) === "important").length;
}

/** Consistent vector icon per ACTUAL notification type (suite uses lucide). */
const TYPE_ICONS: Record<string, LucideIcon> = {
  customer_order: ShoppingCart,
  task: ClipboardCheck,
  payment: Banknote,
  purchase: Package,
  sale: Receipt,
  expense: Receipt,
  transfer: ArrowLeftRight,
  worker: ClipboardCheck,
  vehicle: Truck,
  inventory: Package,
  account: Wallet,
  sync: RefreshCw,
  system: Settings,
};

export function getNotificationIcon(n: Notification): LucideIcon {
  return TYPE_ICONS[n.type] ?? Bell;
}

/**
 * True system-failure red: severity critical on sync/system channels only
 * (sync terminal, system faults). Business-actionable criticals (overdue
 * tasks, out-of-stock) stay amber — half the feed must not look like an
 * outage. Single place where "red" is decided.
 */
export function isCriticalAlert(n: Notification): boolean {
  return n.severity === "critical" && (n.type === "sync" || n.type === "system");
}

/** Severity accent for the icon container (info/neutral, never alarmist). */
export function getNotificationTone(n: Notification): "neutral" | "amber" | "red" | "green" {
  if (isCriticalAlert(n)) return "red";
  if (getNotificationImportance(n) === "important") return "amber";
  if (n.severity === "success") return "green";
  return "neutral";
}

/**
 * Small contextual CTA for actionable types only. Routine events
 * (sale/payment/purchase recorded, …) return null — opening the row itself
 * is sufficient. Labels are resolved per language by the caller via
 * notifLabel("review" | "open").
 */
export function getNotificationAction(n: Notification): "review" | "open" | null {
  if (n.type === "customer_order") return "review";
  if (n.type === "task") return "open";
  if (n.type === "sync" && n.severity === "critical") return "open";
  if (n.type === "inventory" && n.severity === "critical") return "open";
  return null;
}

/** Deep link: the stored per-notification route (most specific available). */
export function getNotificationRoute(n: Notification): string | null {
  const route = (n.route || "").trim();
  return route ? route : null;
}

export type DayGroupKey = "today" | "yesterday" | "earlier";

export type DayGroup = {
  key: DayGroupKey;
  items: Notification[];
};

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Groups newest-first items into Today / Yesterday / Earlier (local days).
 * Empty groups are omitted. Input order is preserved within groups.
 */
export function groupNotificationsByDay(items: Notification[]): DayGroup[] {
  const todayStart = startOfDay(Date.now());
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const buckets: Record<DayGroupKey, Notification[]> = { today: [], yesterday: [], earlier: [] };
  for (const n of items) {
    const day = startOfDay(n.createdAt);
    if (day >= todayStart) buckets.today.push(n);
    else if (day >= yesterdayStart) buckets.yesterday.push(n);
    else buckets.earlier.push(n);
  }
  return (Object.keys(buckets) as DayGroupKey[])
    .map((key) => ({ key, items: buckets[key] }))
    .filter((g) => g.items.length > 0);
}

export type NotifLabelKey =
  | "all"
  | "unread"
  | "important"
  | "today"
  | "yesterday"
  | "earlier"
  | "review"
  | "open"
  | "markAllRead"
  | "viewAll"
  | "emptyAllTitle"
  | "emptyAllBody"
  | "emptyUnreadTitle"
  | "emptyUnreadBody"
  | "emptyImportantTitle"
  | "emptyImportantBody";

const LABELS: Record<NotifLabelKey, { en: string; fr: string; ar: string }> = {
  all: { en: "All", fr: "Tous", ar: "الكل" },
  unread: { en: "Unread", fr: "Non lus", ar: "غير مقروءة" },
  important: { en: "Important", fr: "Importants", ar: "المهمة" },
  today: { en: "Today", fr: "Aujourd'hui", ar: "اليوم" },
  yesterday: { en: "Yesterday", fr: "Hier", ar: "أمس" },
  earlier: { en: "Earlier", fr: "Plus tôt", ar: "سابقا" },
  review: { en: "Review", fr: "Examiner", ar: "مراجعة" },
  open: { en: "Open", fr: "Ouvrir", ar: "فتح" },
  markAllRead: { en: "Mark all as read", fr: "Tout marquer comme lu", ar: "تحديد الكل كمقروء" },
  viewAll: { en: "View all notifications", fr: "Voir toutes les notifications", ar: "عرض كل الإشعارات" },
  emptyAllTitle: { en: "No notifications yet", fr: "Aucune notification", ar: "لا توجد إشعارات بعد" },
  emptyAllBody: { en: "New activity will appear here.", fr: "Les nouvelles activités apparaîtront ici.", ar: "ستظهر الأنشطة الجديدة هنا." },
  emptyUnreadTitle: { en: "You're all caught up", fr: "Vous êtes à jour", ar: "أنت على اطلاع دائم" },
  emptyUnreadBody: { en: "No unread notifications.", fr: "Aucune notification non lue.", ar: "لا توجد إشعارات غير مقروءة." },
  emptyImportantTitle: { en: "No important notifications", fr: "Aucune notification importante", ar: "لا توجد إشعارات مهمة" },
  emptyImportantBody: { en: "Requests needing review will appear here.", fr: "Les demandes à examiner apparaîtront ici.", ar: "ستظهر طلبات المراجعة هنا." },
};

export function notifLabel(key: NotifLabelKey, language: string): string {
  const entry = LABELS[key];
  if (language === "fr") return entry.fr;
  if (language === "ar") return entry.ar;
  return entry.en;
}

/** Locale-grouped notification amount; presentation only, no financial rounding. */
export function formatNotificationAmount(amount: number, currency: string, language: string): string {
  const formatted = formatNumberForLanguage(amount, resolveLanguage(language), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (currency === "€") return `${formatted} €`;
  if (currency === "$") return `$${formatted}`;
  if (currency === "DA") return `${formatted} DA`;
  return `${formatted} ${currency}`;
}

/** Relative time for compact rows (popover). */
export function formatRelativeTime(createdAt: number, language: string): string {
  const diff = Date.now() - createdAt;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return language === "ar" ? "الآن" : language === "fr" ? "À l'instant" : "Just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return language === "ar" ? `منذ ${min} د` : language === "fr" ? `il y a ${min} min` : `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return language === "ar" ? `منذ ${hr} س` : language === "fr" ? `il y a ${hr} h` : `${hr} h ago`;
  const days = Math.floor(hr / 24);
  if (days === 1) return language === "ar" ? "أمس" : language === "fr" ? "Hier" : "Yesterday";
  return language === "ar" ? `منذ ${days} يوم` : language === "fr" ? `il y a ${days} j` : `${days} d ago`;
}

/**
 * Language-independent notification copy. The engine stores a stable
 * `titleKey` (+ raw `titleParams`) at creation; renderers resolve it here in
 * the viewer's language. User-generated values (names) travel inside params
 * and are never translated; amounts are formatted at render so grouping
 * follows the viewer locale. Rows without a key (legacy rows, sync engine
 * diagnostics) fall back to the stored English strings — never blank.
 */
export type NotifTitleKey =
  | "customer_order.submitted"
  | "task.dueTomorrow"
  | "task.dueToday"
  | "task.overdue"
  | "task.reminder"
  | "payment.recorded"
  | "payment.reversed"
  | "transfer.completed"
  | "transfer.reversed"
  | "expense.recorded"
  | "expense.reversed"
  | "sale.recorded"
  | "purchase.recorded"
  | "inventory.restored"
  | "inventory.outOfStock"
  | "worker.archived"
  | "worker.salaryDone"
  | "sync.attention";

export type NotifMessageKey =
  | "customer_order.submittedBody"
  | "payment.recordedBody"
  | "payment.reversedBody"
  | "transfer.completedBody"
  | "transfer.reversedBody"
  | "expense.recordedBody"
  | "expense.reversedBody"
  | "sale.recordedBody"
  | "purchase.recordedBody";

const NOTIF_TITLES: Record<string, { en: string; fr: string; ar: string }> = {
  "customer_order.submitted": { en: "New customer order", fr: "Nouvelle commande client", ar: "طلب زبون جديد" },
  "task.dueTomorrow": { en: "Task due tomorrow", fr: "Tâche due demain", ar: "مهمة مستحقة غدًا" },
  "task.dueToday": { en: "Task due today", fr: "Tâche due aujourd'hui", ar: "مهمة مستحقة اليوم" },
  "task.overdue": { en: "Task overdue", fr: "Tâche en retard", ar: "مهمة متأخرة" },
  "task.reminder": { en: "Task reminder", fr: "Rappel de tâche", ar: "تذكير بمهمة" },
  "payment.recorded": { en: "Payment recorded", fr: "Paiement enregistré", ar: "تم تسجيل الدفعة" },
  "payment.reversed": { en: "Payment reversed", fr: "Paiement annulé", ar: "تم عكس الدفعة" },
  "transfer.completed": { en: "Transfer completed", fr: "Transfert effectué", ar: "تم إتمام التحويل" },
  "transfer.reversed": { en: "Transfer reversed", fr: "Transfert annulé", ar: "تم عكس التحويل" },
  "expense.recorded": { en: "Expense recorded", fr: "Dépense enregistrée", ar: "تم تسجيل المصروف" },
  "expense.reversed": { en: "Expense reversed", fr: "Dépense annulée", ar: "تم عكس المصروف" },
  "sale.recorded": { en: "Sale recorded", fr: "Vente enregistrée", ar: "تم تسجيل البيع" },
  "purchase.recorded": { en: "Purchase recorded", fr: "Achat enregistré", ar: "تم تسجيل الشراء" },
  "inventory.restored": { en: "Stock restored", fr: "Stock rétabli", ar: "تمت استعادة المخزون" },
  "inventory.outOfStock": { en: "Out of stock", fr: "Rupture de stock", ar: "نفد المخزون" },
  "worker.archived": { en: "Worker archived", fr: "Travailleur archivé", ar: "تمت أرشفة العامل" },
  "worker.salaryDone": { en: "Salary operation completed", fr: "Opération de salaire terminée", ar: "تمت عملية الراتب" },
  "sync.attention": { en: "Synchronization requires attention", fr: "La synchronisation nécessite une attention", ar: "المزامنة تتطلب انتباهًا" },
};

const RVB_LEGACY_TITLES: Record<string, { en: string; fr: string; ar: string }> = {
  "New customer order": { en: "New customer order", fr: "Nouvelle commande client", ar: "طلب زبون جديد" },
  "Order accepted": { en: "Order accepted", fr: "Commande acceptée", ar: "تم قبول الطلب" },
  "Order rejected": { en: "Order rejected", fr: "Commande rejetée", ar: "تم رفض الطلب" },
  "New customer shipment request": { en: "New customer shipment request", fr: "Nouvelle demande d'expédition client", ar: "طلب شحن جديد من الزبون" },
  "Shipment request accepted": { en: "Shipment request accepted", fr: "Demande d'expédition acceptée", ar: "تم قبول طلب الشحن" },
  "Shipment request rejected": { en: "Shipment request rejected", fr: "Demande d'expédition rejetée", ar: "تم رفض طلب الشحن" },
  "New payment request": { en: "New payment request", fr: "Nouvelle demande de paiement", ar: "طلب دفع جديد" },
  "New loan application": { en: "New loan application", fr: "Nouvelle demande de prêt", ar: "طلب قرض جديد" },
  "New worker discrepancy": { en: "New worker discrepancy", fr: "Nouvel écart signalé par un travailleur", ar: "اختلاف جديد من العامل" },
  "Request accepted": { en: "Request accepted", fr: "Demande acceptée", ar: "تم قبول الطلب" },
  "Request rejected": { en: "Request rejected", fr: "Demande rejetée", ar: "تم رفض الطلب" },
  "New supply request": { en: "New supply request", fr: "Nouvelle demande d'approvisionnement", ar: "طلب توريد جديد" },
  "New supplier discrepancy": { en: "New supplier discrepancy", fr: "Nouvel écart signalé par un fournisseur", ar: "اختلاف جديد من المورد" },
  "Supply request accepted": { en: "Supply request accepted", fr: "Demande d'approvisionnement acceptée", ar: "تم قبول طلب التوريد" },
  "Supply request rejected": { en: "Supply request rejected", fr: "Demande d'approvisionnement rejetée", ar: "تم رفض طلب التوريد" },
};

const RVB_TITLE_TEMPLATES: Array<{ prefix: string; suffix?: string; en: string; fr: string; ar: string }> = [
  { prefix: "New message from ", en: "New message from {name}", fr: "Nouveau message de {name}", ar: "رسالة جديدة من {name}" },
  { prefix: "New message in ", en: "New message in {name}", fr: "Nouveau message dans {name}", ar: "رسالة جديدة في {name}" },
  { prefix: "You were mentioned in ", en: "You were mentioned in {name}", fr: "Vous avez été mentionné dans {name}", ar: "تمت الإشارة إليك في {name}" },
  { prefix: "Reminder: you were mentioned in ", en: "Reminder: you were mentioned in {name}", fr: "Rappel : vous avez été mentionné dans {name}", ar: "تذكير: تمت الإشارة إليك في {name}" },
  { prefix: "Message sent in ", en: "Message sent in {name}", fr: "Message envoyé dans {name}", ar: "تم إرسال رسالة في {name}" },
];

function resolveRvbLegacyTitle(title: string, language: string): string | null {
  const exact = RVB_LEGACY_TITLES[title];
  if (exact) return language === "fr" ? exact.fr : language === "ar" ? exact.ar : exact.en;
  for (const template of RVB_TITLE_TEMPLATES) {
    if (!title.startsWith(template.prefix)) continue;
    const name = title.slice(template.prefix.length);
    const localized = language === "fr" ? template.fr : language === "ar" ? template.ar : template.en;
    return localized.replace("{name}", name);
  }
  return null;
}

const NOTIF_MESSAGES: Record<string, { en: string; fr: string; ar: string }> = {
  "customer_order.submittedBody": { en: "{customerName} submitted a new order.", fr: "{customerName} a soumis une nouvelle commande.", ar: "{customerName} قدّم طلبًا جديدًا." },
  "payment.recordedBody": { en: "{amount} · {entity}", fr: "{amount} · {entity}", ar: "{amount} · {entity}" },
  "payment.reversedBody": { en: "{amount} reversed", fr: "{amount} annulé", ar: "تم عكس {amount}" },
  "transfer.completedBody": { en: "{amount} {from} → {to}", fr: "{amount} {from} → {to}", ar: "{amount} {from} ← {to}" },
  "transfer.reversedBody": { en: "{amount} {from} → {to} (reversed)", fr: "{amount} {from} → {to} (annulé)", ar: "{amount} {from} ← {to} (معكوس)" },
  "expense.recordedBody": { en: "{name} · {amount}", fr: "{name} · {amount}", ar: "{name} · {amount}" },
  "expense.reversedBody": { en: "{name} · {amount} (reversed)", fr: "{name} · {amount} (annulé)", ar: "{name} · {amount} (معكوس)" },
  "sale.recordedBody": { en: "{total}", fr: "{total}", ar: "{total}" },
  "purchase.recordedBody": { en: "{total}", fr: "{total}", ar: "{total}" },
};

function fillTemplate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => {
    const v = params[k];
    return v === undefined || v === null ? m : String(v);
  });
}

function pickTableText(table: Record<string, { en: string; fr: string; ar: string }>, key: string | undefined, language: string): string | null {
  if (!key) return null;
  const entry = table[key];
  if (!entry) {
    if (process.env.NODE_ENV !== "production") console.warn(`[i18n] unknown notification key "${key}"; using stored text.`);
    return null;
  }
  if (language === "fr") return entry.fr;
  if (language === "ar") return entry.ar;
  return entry.en;
}

/** Viewer-language title: keyed lookup first, stored legacy text as fallback. */
export function resolveNotificationTitle(n: { title: string; titleKey?: string; titleParams?: Record<string, string | number> }, language: string): string {
  const t = pickTableText(NOTIF_TITLES, n.titleKey, language);
  if (t === null) return resolveRvbLegacyTitle(n.title, language) ?? n.title;
  return fillTemplate(t, n.titleParams);
}

/** Viewer-language message: keyed lookup first, stored text (often user data) as fallback. */
export function resolveNotificationMessage(
  n: { message: string; messageKey?: string; messageParams?: Record<string, string | number> },
  language: string,
  formatAmount?: (amount: number, currency: string) => string,
): string {
  const t = pickTableText(NOTIF_MESSAGES, n.messageKey, language);
  if (t === null) return n.message;
  const params = { ...(n.messageParams ?? {}) };
  // Amounts arrive raw ({amount, currency}) and are formatted at render time
  // so grouping follows the viewer's locale. Pre-formatted fallbacks stay.
  if (typeof params.amount === "number" && typeof params.currency === "string" && formatAmount) {
    try {
      params.amount = formatAmount(params.amount, params.currency);
    } catch {}
  } else if (typeof params.total === "number" && typeof params.currency === "string" && formatAmount) {
    try {
      params.total = formatAmount(params.total, params.currency);
    } catch {}
  }
  return fillTemplate(t, params);
}
