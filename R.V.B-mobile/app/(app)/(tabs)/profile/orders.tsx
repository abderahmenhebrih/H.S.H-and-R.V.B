import React, { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, StyleSheet, RefreshControl, Pressable, Alert } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Loading } from "@/components/common/Loading";
import { ErrorState } from "@/components/common/ErrorState";
import { Empty } from "@/components/common/Empty";
import { SearchField } from "@/components/common/SearchField";
import { StatusBadge } from "@/components/common/StatusBadge";
import { useTheme } from "@/theme/useTheme";
import { getCustomerOrders, reviewCustomerOrderMgmt } from "@/services/management.service";
import { formatCurrency } from "@/utils/currency";
import { formatDateTime } from "@/utils/date";
import { useLanguage } from "@/i18n";

export default function OrdersManagement() {
  const { theme } = useTheme();
  const { t, lang, isRTL: rtl } = useLanguage();
  const [orders, setOrders] = useState<any[]>([]);
  const [filtered, setFiltered] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("under_review");

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getCustomerOrders(statusFilter ? { status: statusFilter } : undefined);
      setOrders(data);
      setFiltered(data);
    } catch {
      setError("ordersPage.loadFailed");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!search.trim()) setFiltered(orders);
    else {
      const s = search.toLowerCase();
      setFiltered(orders.filter((o) => o.id?.toLowerCase().includes(s) || o.customerName?.toLowerCase().includes(s) || o.status?.includes(s)));
    }
  }, [search, orders]);

  const handleReview = async (order: any, status: "accepted" | "rejected") => {
    const action = t(`ordersPage.${status}`, status);
    const title = t(status === "accepted" ? "ordersPage.acceptTitle" : "ordersPage.rejectTitle", `${action} order`);
    const confirm = t("ordersPage.confirmReview", "{action} order {id}?")
      .replace("{action}", action)
      .replace("{id}", order.id.slice(0, 8));
    Alert.alert(title, confirm, [
      { text: t("ordersPage.cancel", "Cancel"), style: "cancel" },
      {
        text: action,
        style: status === "accepted" ? "default" : "destructive",
        onPress: async () => {
          try {
            await reviewCustomerOrderMgmt(order.id, { status });
            const statusText = t(`common.statuses.${status}`, status);
            Alert.alert(t("ordersPage.success", "Success"), t("ordersPage.reviewed", "Order {status}").replace("{status}", statusText));
            load();
          } catch {
            Alert.alert(t("common.error", "Something went wrong"), t("ordersPage.reviewFailed", "Could not review the order"));
          }
        },
      },
    ]);
  };

  if (loading) return <Loading message={t("ordersPage.loading", "Loading orders...")} />;
  if (error && orders.length === 0) return <ErrorState title={t("ordersPage.couldNotLoad", "Could not load orders")} message={t(error)} onRetry={load} />;

  return (
    <Screen padded={false}>
      <View style={{ padding: 16, backgroundColor: theme.colors.background }}>
        <Text style={[styles.title, { color: theme.colors.text }, rtl && { textAlign: "right" }]}>{t("ordersPage.title", "Customer orders")}</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }, rtl && { textAlign: "right" }]}>{t("ordersPage.subtitle", "Review customer orders • server prices are authoritative")}</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {["under_review", "accepted", "rejected", "cancelled", ""].map((s) => (
            <Pressable key={s || "all"} onPress={() => setStatusFilter(s)} style={[styles.chip, { borderColor: statusFilter === s ? theme.colors.primary : theme.colors.border, backgroundColor: statusFilter === s ? theme.colors.primarySoft : theme.colors.surface }]}>
              <Text style={[styles.chipText, { color: statusFilter === s ? theme.colors.primary : theme.colors.textSecondary }]}>{s ? t(`common.statuses.${s}`, s.replace(/_/g, " ")) : t("notifications.all", "All")}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ marginTop: 12 }}>
          <SearchField value={search} onChangeText={setSearch} placeholder={t("ordersPage.search", "Search order or customer")} />
        </View>
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListEmptyComponent={<Empty title={t("ordersPage.noOrders", "No orders")} message={search ? t("ordersPage.noMatchingOrders", "No matching orders") : t("ordersPage.noOrdersForStatus", "No orders for this status")} />}
        renderItem={({ item }) => (
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }, theme.shadows.xs]}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={[styles.id, { color: theme.colors.text }]}>{t("ordersPage.order", "Order")} {item.id.slice(0, 8)}</Text>
              <StatusBadge status={item.status} />
            </View>
            <Text style={[styles.customer, { color: theme.colors.textSecondary }]}>{item.customerName || item.customerId?.slice(0, 8)} • {item.items?.length || 0} {t("ordersPage.items", "items")}</Text>
            <Text style={[styles.total, { color: theme.colors.primary }]}>{formatCurrency(item.total, "DA")}</Text>
            <Text style={[styles.date, { color: theme.colors.textTertiary }]}>{t("ordersPage.submitted", "Submitted")} {formatDateTime(item.submittedAt, lang)}</Text>
            {item.status === "under_review" ? (
              <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                <Pressable onPress={() => handleReview(item, "accepted")} style={[styles.btn, { backgroundColor: theme.colors.successSoft, borderColor: theme.colors.success }]}>
                  <Text style={[styles.btnText, { color: theme.colors.success }]}>{t("ordersPage.accept", "Accept")}</Text>
                </Pressable>
                <Pressable onPress={() => handleReview(item, "rejected")} style={[styles.btn, { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error }]}>
                  <Text style={[styles.btnText, { color: theme.colors.error }]}>{t("ordersPage.reject", "Reject")}</Text>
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
  id: { fontWeight: "700", fontSize: 14 },
  customer: { fontSize: 12, marginTop: 2 },
  total: { fontWeight: "700", fontSize: 13, marginTop: 6 },
  date: { fontSize: 11, marginTop: 4 },
  btn: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, alignItems: "center" },
  btnText: { fontWeight: "700", fontSize: 12 },
});
