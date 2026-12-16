import type { Language } from "../types/settings/settings";

type LabelKey =
  | "manager" | "supervisor" | "worker" | "supplier" | "customer"
  | "active" | "archived" | "disabled" | "pending" | "complete"
  | "under_review" | "accepted" | "rejected" | "cancelled"
  | "payment" | "loan" | "discrepancy" | "new_supply" | "insert_shipment"
  | "consumer" | "business" | "salary" | "bonus" | "absence" | "adjustment"
  | "dm" | "group" | "official_group" | "official_private"
  | "bonus_recorded" | "absence_recorded" | "worker_bonus" | "worker_absence"
  | "account_linked" | "account_unlinked" | "request_submitted" | "request_accepted" | "request_rejected"
  | "archived_action" | "reactivated" | "other";

const LABELS: Record<Language, Record<LabelKey, string>> = {
  en: {
    manager: "Manager", supervisor: "Supervisor", worker: "Worker", supplier: "Supplier", customer: "Customer",
    active: "Active", archived: "Archived", disabled: "Disabled", pending: "Pending", complete: "Complete",
    under_review: "Under review", accepted: "Accepted", rejected: "Rejected", cancelled: "Cancelled",
    payment: "Payment", loan: "Loan", discrepancy: "Discrepancy", new_supply: "Supply request", insert_shipment: "Shipment request",
    consumer: "Consumer", business: "Business",
    salary: "Salary", bonus: "Bonus", absence: "Absence", adjustment: "Adjustment",
    dm: "Direct message", group: "Group", official_group: "Official group", official_private: "Official chat",
    bonus_recorded: "Bonus recorded", absence_recorded: "Absence recorded", worker_bonus: "Bonus recorded", worker_absence: "Absence recorded",
    account_linked: "Portal account linked", account_unlinked: "Portal account unlinked", request_submitted: "Request submitted", request_accepted: "Request accepted", request_rejected: "Request rejected",
    archived_action: "Worker archived", reactivated: "Worker reactivated", other: "Other",
  },
  fr: {
    manager: "Gestionnaire", supervisor: "Superviseur", worker: "Travailleur", supplier: "Fournisseur", customer: "Client",
    active: "Actif", archived: "Archivé", disabled: "Désactivé", pending: "En attente", complete: "Terminé",
    under_review: "En examen", accepted: "Accepté", rejected: "Rejeté", cancelled: "Annulé",
    payment: "Paiement", loan: "Prêt", discrepancy: "Écart", new_supply: "Demande d'approvisionnement", insert_shipment: "Demande d'expédition",
    consumer: "Particulier", business: "Entreprise",
    salary: "Salaire", bonus: "Bonus", absence: "Absence", adjustment: "Ajustement",
    dm: "Message direct", group: "Groupe", official_group: "Groupe officiel", official_private: "Discussion officielle",
    bonus_recorded: "Bonus enregistré", absence_recorded: "Absence enregistrée", worker_bonus: "Bonus enregistré", worker_absence: "Absence enregistrée",
    account_linked: "Compte portail lié", account_unlinked: "Compte portail dissocié", request_submitted: "Demande soumise", request_accepted: "Demande acceptée", request_rejected: "Demande rejetée",
    archived_action: "Travailleur archivé", reactivated: "Travailleur réactivé", other: "Autre",
  },
  ar: {
    manager: "مدير", supervisor: "مشرف", worker: "عامل", supplier: "مورد", customer: "زبون",
    active: "نشط", archived: "مؤرشف", disabled: "معطل", pending: "قيد الانتظار", complete: "مكتمل",
    under_review: "قيد المراجعة", accepted: "مقبول", rejected: "مرفوض", cancelled: "ملغى",
    payment: "دفعة", loan: "قرض", discrepancy: "اختلاف", new_supply: "طلب توريد", insert_shipment: "طلب شحن",
    consumer: "مستهلك", business: "تاجر",
    salary: "راتب", bonus: "مكافأة", absence: "غياب", adjustment: "تسوية",
    dm: "رسالة مباشرة", group: "مجموعة", official_group: "مجموعة رسمية", official_private: "محادثة رسمية",
    bonus_recorded: "تم تسجيل المكافأة", absence_recorded: "تم تسجيل الغياب", worker_bonus: "تم تسجيل المكافأة", worker_absence: "تم تسجيل الغياب",
    account_linked: "تم ربط حساب البوابة", account_unlinked: "تم إلغاء ربط حساب البوابة", request_submitted: "تم تقديم الطلب", request_accepted: "تم قبول الطلب", request_rejected: "تم رفض الطلب",
    archived_action: "تمت أرشفة العامل", reactivated: "تمت إعادة تفعيل العامل", other: "أخرى",
  },
};

export function rvbLabel(value: unknown, language: Language): string {
  const key = String(value ?? "") as LabelKey;
  return LABELS[language][key] ?? LABELS[language].other;
}

export function rvbActivityLabel(action: unknown, language: Language): string {
  const value = String(action ?? "");
  if (value.startsWith("request_submitted:")) return `${LABELS[language].request_submitted}: ${rvbLabel(value.split(":")[1], language)}`;
  if (value.startsWith("request_accepted:")) return `${LABELS[language].request_accepted}: ${rvbLabel(value.split(":")[1], language)}`;
  if (value.startsWith("request_rejected:")) return `${LABELS[language].request_rejected}: ${rvbLabel(value.split(":")[1], language)}`;
  if (value === "archived") return LABELS[language].archived_action;
  return rvbLabel(value, language);
}
