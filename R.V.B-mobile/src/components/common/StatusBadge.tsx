import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { useLanguage } from "@/i18n";
import { useTheme } from "@/theme/useTheme";

type Status = "under_review" | "accepted" | "rejected" | "cancelled" | "active" | "archived" | string;

export function StatusBadge({ status }: { status: Status }) {
  const { theme } = useTheme();
  const { t } = useLanguage();
  const s = String(status || "").trim().toLowerCase();
  let bg: string = theme.colors.statusUnderReviewBg as string;
  let border: string = theme.colors.statusUnderReviewBorder as string;
  let text: string = theme.colors.statusUnderReviewText as string;
  const fallbackLabel = s ? s.replace(/_/g, " ") : t("common.statuses.unknown", "Unknown");
  let label = t(`common.statuses.${s}`, fallbackLabel);

  if (s === "accepted" || s === "active") {
    bg = theme.colors.statusAcceptedBg;
    border = theme.colors.statusAcceptedBorder;
    text = theme.colors.statusAcceptedText;
    label = t(`common.statuses.${s}`, fallbackLabel);
  } else if (s === "rejected" || s === "archived") {
    bg = theme.colors.statusRejectedBg;
    border = theme.colors.statusRejectedBorder;
    text = theme.colors.statusRejectedText;
    label = t(`common.statuses.${s}`, fallbackLabel);
  } else if (s === "cancelled") {
    bg = theme.colors.statusCancelledBg;
    border = theme.colors.statusCancelledBorder;
    text = theme.colors.statusCancelledText;
    label = t("common.statuses.cancelled", "Cancelled");
  } else if (s === "under_review") {
    label = t("common.statuses.under_review", "Under review");
  }

  return (
    <View style={[styles.badge, { backgroundColor: bg, borderColor: border }]}>
      <Text style={[styles.text, { color: text }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, alignSelf: "flex-start" },
  text: { fontSize: 10, fontWeight: "700", letterSpacing: 0.3 },
});
