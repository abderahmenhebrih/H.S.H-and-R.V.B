import React, { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, StyleSheet, RefreshControl, Pressable, Alert, TextInput, ScrollView } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Loading } from "@/components/common/Loading";
import { ErrorState } from "@/components/common/ErrorState";
import { Empty } from "@/components/common/Empty";
import { SearchField } from "@/components/common/SearchField";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/common/Button";
import { AppModal } from "@/components/common/Modal";
import { useTheme } from "@/theme/useTheme";
import { getWorkers, createWorker, updateWorker, archiveWorker, reactivateWorker, bonusAbsence, getWorkerFinancialEvents, getWorkerActivitiesForWorker, getWorkerRequestsForWorker } from "@/services/management.service";
import { formatCurrency } from "@/utils/currency";
import { formatDateTime } from "@/utils/date";
import { useLanguage } from "@/i18n";

export default function WorkersManagement() {
  const { theme } = useTheme();
  const { t, lang, isRTL: rtl } = useLanguage();
  const [workers, setWorkers] = useState<any[]>([]);
  const [filtered, setFiltered] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", position: "butcher", startingSalary: "1000", monthlySalary: "20000", employmentDate: String(Date.now()) });
  const [submitting, setSubmitting] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ phone: "", position: "", monthlySalary: "" });
  const [editing, setEditing] = useState(false);
  const [bonusForm, setBonusForm] = useState({ amount: "", note: "" });
  const [history, setHistory] = useState<{ events: any[]; activities: any[]; requests: any[] }>({ events: [], activities: [], requests: [] });
  const [historyTab, setHistoryTab] = useState<"events" | "activities" | "requests">("events");

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getWorkers();
      setWorkers(data);
      setFiltered(data);
    } catch {
      setError("workersPage.couldNotLoad");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!search.trim()) setFiltered(workers);
    else {
      const s = search.toLowerCase();
      setFiltered(workers.filter((w) => w.name?.toLowerCase().includes(s) || w.phone?.includes(s) || w.position?.toLowerCase().includes(s)));
    }
  }, [search, workers]);

  const openDetail = async (w: any) => {
    setSelected(w);
    setDetail(w);
    setEditing(false);
    setEditForm({ phone: w.phone || "", position: w.position || "", monthlySalary: String(w.monthlySalary || "") });
    try {
      const [events, activities, requests] = await Promise.all([getWorkerFinancialEvents(w.id).catch(() => []), getWorkerActivitiesForWorker(w.id).catch(() => []), getWorkerRequestsForWorker(w.id).catch(() => [])]);
      setHistory({ events, activities, requests });
    } catch {}
  };

  const handleCreate = async () => {
    if (!form.name.trim() || !form.phone.trim() || !form.position.trim()) {
      Alert.alert(t("workersPage.invalid", "Invalid"), t("workersPage.requiredFields", "Name, phone and position are required"));
      return;
    }
    setSubmitting(true);
    try {
      await createWorker({
        name: form.name.trim(),
        phone: form.phone.trim(),
        position: form.position.trim(),
        startingSalary: Number(form.startingSalary) || 0,
        monthlySalary: Number(form.monthlySalary) || 0,
        employmentDate: Number(form.employmentDate) || Date.now(),
      });
      setShowCreate(false);
      setForm({ name: "", phone: "", position: "butcher", startingSalary: "1000", monthlySalary: "20000", employmentDate: String(Date.now()) });
      load();
      Alert.alert(t("workersPage.success", "Success"), t("workersPage.created", "Worker created"));
    } catch {
      Alert.alert(t("workersPage.failed", "Failed"), t("workersPage.createFailed", "Create failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = async () => {
    if (!detail) return;
    try {
      await updateWorker(detail.id, { phone: editForm.phone.trim() || undefined, position: editForm.position.trim() || undefined, monthlySalary: editForm.monthlySalary ? Number(editForm.monthlySalary) : undefined });
      Alert.alert(t("workersPage.success", "Success"), t("workersPage.updated", "Worker updated"));
      setEditing(false);
      load();
      const updated = await getWorkers().then((ws) => ws.find((x: any) => x.id === detail.id));
      if (updated) setDetail(updated);
    } catch {
      Alert.alert(t("workersPage.failed", "Failed"), t("workersPage.editFailed", "Edit failed"));
    }
  };

  const handleBonus = async (type: "bonus" | "absence") => {
    if (!detail) return;
    const amt = Number(bonusForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      Alert.alert(t("workersPage.invalid", "Invalid"), t("workersPage.amountInvalid", "Amount must be greater than 0"));
      return;
    }
    try {
      await bonusAbsence(detail.id, { type, amount: amt, note: bonusForm.note.trim() || undefined });
      Alert.alert(t("workersPage.success", "Success"), type === "bonus" ? t("workersPage.bonusRecorded", "Bonus recorded") : t("workersPage.absenceRecorded", "Absence recorded"));
      setBonusForm({ amount: "", note: "" });
      const [events] = await Promise.all([getWorkerFinancialEvents(detail.id).catch(() => [])]);
      setHistory((h) => ({ ...h, events }));
      load();
    } catch {
      Alert.alert(t("workersPage.failed", "Failed"), t("workersPage.bonusFailed", "Could not record worker event"));
    }
  };

  const handleArchive = async (w: any) => {
    const confirmation = t("workersPage.archiveConfirm", "Archive {name}? Balance must be 0 (currently {balance}).")
      .replace("{name}", String(w.name))
      .replace("{balance}", String(w.balance));
    Alert.alert(t("workersPage.archiveTitle", "Archive worker"), confirmation, [
      { text: t("workersPage.cancel", "Cancel"), style: "cancel" },
      {
        text: t("workersPage.archiveButton", "Archive"),
        style: "destructive",
        onPress: async () => {
          try {
            await archiveWorker(w.id);
            Alert.alert(t("workersPage.archived", "Worker archived"));
            load();
            setSelected(null);
          } catch {
            Alert.alert(t("workersPage.failed", "Failed"), t("workersPage.archiveFailed", "Archive failed"));
          }
        },
      },
    ]);
  };

  const handleReactivate = async () => {
    if (!detail) return;
    try {
      await reactivateWorker(detail.id);
      await load();
      setSelected(null);
    } catch {
      Alert.alert(t("workersPage.failed", "Failed"), t("workersPage.reactivateFailed", "Could not reactivate worker"));
    }
  };

  if (loading) return <Loading message={t("workersPage.loading", "Loading workers...")} />;
  if (error && workers.length === 0) return <ErrorState title={t("workersPage.couldNotLoad", "Could not load workers")} message={t(error)} onRetry={load} />;

  return (
    <Screen padded={false}>
      <View style={{ padding: 16, backgroundColor: theme.colors.background }}>
        <Text style={[styles.title, { color: theme.colors.text }, rtl && { textAlign: "right" }]}>{t("workersPage.title", "Workers")}</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }, rtl && { textAlign: "right" }]}>{t("workersPage.subtitle", "{count} workers • balances, salaries and requests").replace("{count}", String(workers.length))}</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchField value={search} onChangeText={setSearch} placeholder={t("workersPage.search", "Search name or phone")} />
          </View>
          <Button title={t("workersPage.newButton", "+ New")} onPress={() => setShowCreate(true)} testID="worker-create-open" />
        </View>
        {error ? (
          <View style={{ marginTop: 8 }}>
            <ErrorState title={t("workersPage.error", "Error")} message={t(error)} onRetry={load} />
          </View>
        ) : null}
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListEmptyComponent={<Empty title={t("workersPage.noWorkers", "No workers")} message={search ? t("workersPage.noMatchingWorkers", "No matching workers") : t("workersPage.noWorkersYet", "No workers yet")} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => openDetail(item)} style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }, theme.shadows.xs]}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={[styles.name, { color: theme.colors.text }]}>{item.name}</Text>
              <StatusBadge status={item.status} />
            </View>
            <Text style={[styles.sub, { color: theme.colors.textSecondary }]}>{item.position} • {item.phone}</Text>
            <Text style={[styles.balance, { color: theme.colors.primary }]}>{formatCurrency(item.balance, "DA")} • {t("workersPage.salary", "Salary")} {formatCurrency(item.monthlySalary, "DA")}</Text>
          </Pressable>
        )}
      />
      {/* Create */}
      <AppModal visible={showCreate} onClose={() => setShowCreate(false)} title={t("workersPage.createTitle", "New worker")}>
        <View style={{ gap: 12 }}>
          <TextInput placeholder={t("workersPage.nameRequired", "Name *")} value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="worker-name-input" />
          <TextInput placeholder={t("workersPage.phoneRequired", "Phone *")} value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="worker-phone-input" />
          <TextInput placeholder={t("workersPage.positionRequired", "Position *")} value={form.position} onChangeText={(v) => setForm({ ...form, position: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} />
          <TextInput placeholder={t("workersPage.startingSalary", "Starting salary")} value={form.startingSalary} onChangeText={(v) => setForm({ ...form, startingSalary: v })} keyboardType="numeric" style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} />
          <TextInput placeholder={t("workersPage.monthlySalary", "Monthly salary")} value={form.monthlySalary} onChangeText={(v) => setForm({ ...form, monthlySalary: v })} keyboardType="numeric" style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} />
          <Button title={submitting ? t("workersPage.creating", "Creating...") : t("workersPage.createButton", "Create worker")} onPress={handleCreate} loading={submitting} testID="worker-create-submit" />
          <Button title={t("workersPage.cancel", "Cancel")} variant="secondary" onPress={() => setShowCreate(false)} />
        </View>
      </AppModal>
      {/* Detail */}
      <AppModal visible={!!selected} onClose={() => setSelected(null)} title={detail ? detail.name : t("workersPage.workerDetail", "Worker detail")}>
        {detail ? (
          <ScrollView contentContainerStyle={{ gap: 12 }}>
            <Text style={[styles.name, { color: theme.colors.text }]}>{detail.name}</Text>
            <Text style={[styles.sub, { color: theme.colors.textSecondary }]}>{detail.position} • {detail.phone}</Text>
            <Text style={[styles.balance, { color: theme.colors.primary }]}>{formatCurrency(detail.balance, "DA")} {t("workersPage.balance", "Balance")} • {formatCurrency(detail.monthlySalary, "DA")} {t("workersPage.monthly", "monthly")}</Text>
            <StatusBadge status={detail.status} />
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <Button title={editing ? t("workersPage.cancelEdit", "Cancel edit") : t("workersPage.edit", "Edit")} onPress={() => {
                if (editing) setEditForm({ phone: detail.phone || "", position: detail.position || "", monthlySalary: String(detail.monthlySalary || "") });
                setEditing((current) => !current);
              }} testID="worker-detail-edit" />
              <Button title={detail.status === "active" ? t("workersPage.archiveButton", "Archive") : t("workersPage.reactivate", "Reactivate")} variant="secondary" onPress={() => (detail.status === "active" ? handleArchive(detail) : handleReactivate())} />
            </View>
            {/* Edit Form */}
            {editing ? <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("workersPage.editWorker", "Edit worker")}</Text>
              <TextInput placeholder={t("workersPage.phoneRequired", "Phone")} value={editForm.phone} onChangeText={(v) => setEditForm({ ...editForm, phone: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="worker-edit-phone" />
              <TextInput placeholder={t("workersPage.positionRequired", "Position")} value={editForm.position} onChangeText={(v) => setEditForm({ ...editForm, position: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text, marginTop: 8 }]} placeholderTextColor={theme.colors.textTertiary} />
              <TextInput placeholder={t("workersPage.monthlySalary", "Monthly salary")} value={editForm.monthlySalary} onChangeText={(v) => setEditForm({ ...editForm, monthlySalary: v })} keyboardType="numeric" style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text, marginTop: 8 }]} placeholderTextColor={theme.colors.textTertiary} />
              <View style={{ marginTop: 8 }}>
                <Button title={t("workersPage.saveEdit", "Save edit")} onPress={handleEdit} testID="worker-edit-save" />
              </View>
            </View> : null}
            {/* Bonus/Absence */}
            <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("workersPage.bonusAbsence", "Bonus / absence")}</Text>
              <TextInput placeholder={t("workersPage.amount", "Amount")} value={bonusForm.amount} onChangeText={(v) => setBonusForm({ ...bonusForm, amount: v })} keyboardType="numeric" style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="worker-bonus-amount" />
              <TextInput placeholder={t("workersPage.optionalNote", "Note (optional)")} value={bonusForm.note} onChangeText={(v) => setBonusForm({ ...bonusForm, note: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text, marginTop: 8 }]} placeholderTextColor={theme.colors.textTertiary} />
              <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                <Button title={t("workersPage.addBonus", "Add bonus")} onPress={() => handleBonus("bonus")} testID="worker-bonus-submit" />
                <Button title={t("workersPage.absence", "Absence")} variant="secondary" onPress={() => handleBonus("absence")} testID="worker-absence-submit" />
              </View>
            </View>
            {/* History Tabs */}
            <View style={{ flexDirection: "row", gap: 6, marginTop: 8 }}>
              {(["events", "activities", "requests"] as const).map((tab) => (
                <Pressable key={tab} onPress={() => setHistoryTab(tab)} style={[styles.chip, { borderColor: historyTab === tab ? theme.colors.primary : theme.colors.border, backgroundColor: historyTab === tab ? theme.colors.primarySoft : theme.colors.surface }]}>
                  <Text style={[styles.chipText, { color: historyTab === tab ? theme.colors.primary : theme.colors.textSecondary }]}>{tab === "events" ? t("workersPage.financialEvents", "Financial events") : tab === "activities" ? t("workersPage.activities", "Activities") : t("workersPage.requests", "Requests")}</Text>
                </Pressable>
              ))}
            </View>
            {historyTab === "events" ? (
              <View>
                {history.events.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12, marginTop: 8 }}>{t("workersPage.noFinancialEvents", "No financial events")}</Text> : history.events.slice(0, 10).map((e: any) => <Text key={e.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{e.type} {formatCurrency(e.amount, "DA")} • {e.note || ""} • {formatDateTime(e.createdAt, lang)}</Text>)}
              </View>
            ) : historyTab === "activities" ? (
              <View>
                {history.activities.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12, marginTop: 8 }}>{t("workersPage.noActivities", "No activities")}</Text> : history.activities.slice(0, 10).map((a: any) => <Text key={a.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{a.action} • {a.details || ""}</Text>)}
              </View>
            ) : (
              <View>
                {history.requests.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12, marginTop: 8 }}>{t("workersPage.noRequests", "No requests")}</Text> : history.requests.slice(0, 10).map((r: any) => <Text key={r.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{r.type} {r.amount ? formatCurrency(r.amount, "DA") : ""} • {t(`common.statuses.${String(r.status || "").toLowerCase()}`, String(r.status || "").replace(/_/g, " "))}</Text>)}
              </View>
            )}
            <Button title={t("workersPage.close", "Close")} variant="secondary" onPress={() => setSelected(null)} />
          </ScrollView>
        ) : null}
      </AppModal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: "800" },
  subtitle: { fontSize: 12, marginTop: 4 },
  card: { borderRadius: 12, padding: 12, borderWidth: 1, marginBottom: 10 },
  name: { fontWeight: "700", fontSize: 15 },
  sub: { fontSize: 12, marginTop: 2 },
  balance: { fontWeight: "700", fontSize: 13, marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 13 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  chipText: { fontSize: 11, fontWeight: "600", textTransform: "capitalize" },
  section: { borderRadius: 10, padding: 10, borderWidth: 1, marginTop: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "700", marginBottom: 6 },
});
