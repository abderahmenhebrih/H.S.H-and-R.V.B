import React, { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, StyleSheet, RefreshControl, Pressable, Alert } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Loading } from "@/components/common/Loading";
import { ErrorState } from "@/components/common/ErrorState";
import { Empty } from "@/components/common/Empty";
import { SearchField } from "@/components/common/SearchField";
import { StatusBadge } from "@/components/common/StatusBadge";
import { useTheme } from "@/theme/useTheme";
import { getRequests, reviewRequest } from "@/services/management.service";
import { formatDateTime } from "@/utils/date";
import { formatCurrency } from "@/utils/currency";
import { useLanguage } from "@/i18n";

export default function RequestsManagement() {
  const { theme } = useTheme();
  const { t, lang, isRTL: rtl } = useLanguage();
  const [requests, setRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<string>("under_review");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await getRequests({ status, source, search: search.trim() || undefined, limit: 50 });
      const list = res.requests || [];
      setRequests(list);
    } catch {
      setError("requestsManagementPage.loadFailed");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [status, source, search]);

  useEffect(() => {
    const t = setTimeout(load, 400);
    return () => clearTimeout(t);
  }, [load]);

  const handleReview = async (r: any, newStatus: "accepted" | "rejected") => {
    const action = t(`requestsManagementPage.${newStatus}`, newStatus);
    const sourceLabel = t(`roles.${r.source}`, r.source);
    const typeLabel = t(`requestsManagementPage.types.${String(r.type || "").toLowerCase()}`, String(r.type || "").replace(/_/g, " "));
    const title = t(newStatus === "accepted" ? "requestsManagementPage.acceptTitle" : "requestsManagementPage.rejectTitle", `${action} request`);
    const confirmation = t("requestsManagementPage.confirmReview", "{action} {source} {type}?")
      .replace("{action}", action)
      .replace("{source}", sourceLabel)
      .replace("{type}", typeLabel);
    Alert.alert(title, confirmation, [
      { text: t("requestsManagementPage.cancel", "Cancel"), style: "cancel" },
      {
        text: action,
        style: newStatus === "accepted" ? "default" : "destructive",
        onPress: async () => {
          try {
            await reviewRequest(r.source, r.id, { status: newStatus });
            const statusText = t(`common.statuses.${newStatus}`, newStatus);
            Alert.alert(t("requestsManagementPage.success", "Success"), t("requestsManagementPage.reviewed", "Request {status}").replace("{status}", statusText));
            load();
          } catch {
            Alert.alert(t("common.error", "Something went wrong"), t("requestsManagementPage.reviewFailed", "Could not review the request"));
          }
        },
      },
    ]);
  };

  if (loading) return <Loading message={t("requestsManagementPage.loading", "Loading requests...")} />;

  return (
    <Screen padded={false}>
      <View style={{ padding: 16, backgroundColor: theme.colors.background }}>
        <Text style={[styles.title, { color: theme.colors.text }, rtl && { textAlign: "right" }]}>{t("requestsManagementPage.title", "Requests")}</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }, rtl && { textAlign: "right" }]}>{t("requestsManagementPage.subtitle", "Worker • Supplier • Customer • server prices are authoritative")}</Text>
        <View style={{ flexDirection: "row", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
          {["under_review", "accepted", "rejected", ""].map((s) => (
            <Pressable key={s || "all"} onPress={() => setStatus(s || "under_review")} style={[styles.chip, { borderColor: status === (s || "under_review") ? theme.colors.primary : theme.colors.border, backgroundColor: status === (s || "under_review") ? theme.colors.primarySoft : theme.colors.surface }]}>
              <Text style={[styles.chipText, { color: status === (s || "under_review") ? theme.colors.primary : theme.colors.textSecondary }]}>{s ? t(`common.statuses.${s}`, s.replace(/_/g, " ")) : t("requestsManagementPage.all", "All")}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          {[undefined, "worker", "supplier", "customer"].map((src) => (
            <Pressable key={src || "all"} onPress={() => setSource(src)} style={[styles.chip, { borderColor: source === src ? theme.colors.primary : theme.colors.border, backgroundColor: source === src ? theme.colors.primarySoft : theme.colors.surface }]}>
              <Text style={[styles.chipText, { color: source === src ? theme.colors.primary : theme.colors.textSecondary }]}>{src ? t(`roles.${src}`, src) : t("requestsManagementPage.all", "All")}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ marginTop: 12 }}>
          <SearchField value={search} onChangeText={setSearch} placeholder={t("requestsManagementPage.search", "Search requests")} />
        </View>
        {error ? (
          <View style={{ marginTop: 8 }}>
            <ErrorState title={t("requestsManagementPage.error", "Error")} message={t(error)} onRetry={load} />
          </View>
        ) : null}
      </View>
      <FlatList
        data={requests}
        keyExtractor={(item) => `${item.source}-${item.id}`}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListEmptyComponent={<Empty title={t("requestsManagementPage.noRequests", "No requests")} message={t("requestsManagementPage.noRequestsForFilter", "No requests for this filter")} />}
        renderItem={({ item }) => (
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }, theme.shadows.xs]}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={[styles.type, { color: theme.colors.text }]}>
                {t(`roles.${item.source}`, item.source)} • {t(`requestsManagementPage.types.${String(item.type || "").toLowerCase()}`, String(item.type || "").replace(/_/g, " "))}
              </Text>
              <StatusBadge status={item.status} />
            </View>
            {item.amount !== null && item.amount !== undefined ? <Text style={[styles.amount, { color: theme.colors.primary }]}>{formatCurrency(item.amount, "DA")}</Text> : null}
            {item.total ? <Text style={[styles.amount, { color: theme.colors.primary }]}>{formatCurrency(item.total, "DA")}</Text> : null}
            {item.description ? (
              <Text style={[styles.desc, { color: theme.colors.textSecondary }]} numberOfLines={2}>
                {item.description}
              </Text>
            ) : null}
            <Text style={[styles.date, { color: theme.colors.textTertiary }]}>{formatDateTime(item.submittedAt || item.createdAt, lang)}</Text>
            {item.status === "under_review" ? (
              <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                <Pressable onPress={() => handleReview(item, "accepted")} style={[styles.btn, { backgroundColor: theme.colors.successSoft, borderColor: theme.colors.success }]}>
                  <Text style={[styles.btnText, { color: theme.colors.success }]}>{t("requestsManagementPage.accept", "Accept")}</Text>
                </Pressable>
                <Pressable onPress={() => handleReview(item, "rejected")} style={[styles.btn, { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error }]}>
                  <Text style={[styles.btnText, { color: theme.colors.error }]}>{t("requestsManagementPage.reject", "Reject")}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: "800" },
  subtitle: { fontSize: 12, marginTop: 4 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  chipText: { fontSize: 11, fontWeight: "600", textTransform: "capitalize" },
  card: { borderRadius: 12, padding: 12, borderWidth: 1, marginBottom: 10 },
  type: { fontWeight: "700", fontSize: 13, textTransform: "capitalize" },
  amount: { fontWeight: "700", fontSize: 13, marginTop: 4 },
  desc: { fontSize: 12, marginTop: 4, lineHeight: 16 },
  date: { fontSize: 11, marginTop: 4 },
  btn: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, alignItems: "center" },
  btnText: { fontWeight: "700", fontSize: 12 },
});
