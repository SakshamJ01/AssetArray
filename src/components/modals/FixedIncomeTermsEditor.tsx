import React from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  COUPON_FREQUENCIES, COUPON_STATES, MAX_COUPON_DATES, readFixedIncomeTerms,
  type FixedIncomeTerms, type ScheduledCoupon,
} from "../../../backend/portfolios/fixedIncomeTerms";
import { newPinSalt } from "../../services/pinCrypto";
import type { AppTheme } from "../../theme";

const frequencies = ["Annual", "Semiannual", "Quarterly", "Monthly", "Irregular", "Zero coupon"];
const statuses = ["Expected", "Confirmed date", "Cancelled"];

export function FixedIncomeTermsEditor({ value, onChange, theme }: {
  value?: FixedIncomeTerms;
  onChange: (value: FixedIncomeTerms) => void;
  theme: AppTheme;
}) {
  const terms = value ?? readFixedIncomeTerms();
  const color = theme.colors.textPrimary;
  const borderColor = theme.colors.border;

  function change(patch: Partial<FixedIncomeTerms>) {
    // A changed term requires the advisor to verify the source again.
    const updated = { ...terms, ...patch, status: "RECORDED" as const, verificationDate: null };
    onChange({ ...updated, schedule: updated.schedule.map(row => row.status === "CONFIRMED" ? { ...row, status: "EXPECTED" } : row) });
  }

  function input(label: string, value: string | null, update: (value: string) => void, maxLength: number, placeholder?: string) {
    return (
      <View style={styles.field}>
        <Text style={{ color }}>{label}</Text>
        <TextInput accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={theme.colors.textSecondary}
          value={value ?? ""} onChangeText={update} maxLength={maxLength} style={[styles.input, { color, borderColor }]} />
      </View>
    );
  }

  function choice(label: string, selected: boolean, action: () => void) {
    return (
      <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={label} onPress={action} style={[styles.button, { borderColor: selected ? theme.colors.brand : borderColor }]}>
        <Text style={{ color }}>{label}</Text>
      </Pressable>
    );
  }

  function updateCoupon(id: string, patch: Partial<ScheduledCoupon>) {
    const schedule = terms.schedule.map(row => row.id === id ? { ...row, ...patch } : row);
    if (patch.status) onChange({ ...terms, schedule });
    else change({ schedule });
  }

  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={[styles.heading, { color }]}>Fixed-income terms</Text>
      <Text style={{ color: theme.colors.textSecondary }}>Leave unavailable dates and rates blank. Add coupon dates only from the source schedule.</Text>
      {input("Issue date", terms.issueDate, issueDate => change({ issueDate }), 10, "YYYY-MM-DD")}
      {input("Maturity date", terms.maturityDate, maturityDate => change({ maturityDate }), 10, "YYYY-MM-DD")}
      {input("Coupon rate (%)", terms.couponRatePct, couponRatePct => change({ couponRatePct }), 12)}
      <Text style={{ color }}>Coupon frequency</Text>
      <View style={styles.choices}>
        {choice("Unknown frequency", terms.couponFrequency === null, () => change({ couponFrequency: null }))}
        {COUPON_FREQUENCIES.map((frequency, index) =>
          choice(frequencies[index], terms.couponFrequency === frequency, () => change({ couponFrequency: frequency })))}
      </View>
      {input("Terms source", terms.source, source => change({ source }), 240, "Instrument document or statement reference")}
      {input("Calendar time zone", terms.calendarTimeZone, calendarTimeZone => change({ calendarTimeZone }), 80)}
      <View style={styles.choices}>
        {choice("Recorded", terms.status !== "VERIFIED", () => change({}))}
        {choice("Source verified", terms.status === "VERIFIED", () => onChange({ ...terms, status: "VERIFIED" }))}
      </View>
      {terms.status === "VERIFIED" ? input("Verification date", terms.verificationDate,
        verificationDate => onChange({ ...terms, verificationDate }), 10, "YYYY-MM-DD") : null}

      <Text style={[styles.heading, { color }]}>Coupon schedule</Text>
      {terms.schedule.map((row, index) => (
        <View key={row.id} style={[styles.coupon, { borderColor }]}>
          {input(`Coupon ${index + 1} payment date`, row.paymentDate, paymentDate => updateCoupon(row.id, { paymentDate }), 10, "YYYY-MM-DD")}
          {input(`Coupon ${index + 1} record date`, row.recordDate, recordDate => updateCoupon(row.id, { recordDate }), 10, "YYYY-MM-DD")}
          <View style={styles.choices}>
            {COUPON_STATES.map((status, index) => status === "CONFIRMED" && terms.status !== "VERIFIED" ? null :
              choice(statuses[index], row.status === status, () => updateCoupon(row.id, { status })))}
            {choice(`Remove coupon ${index + 1}`, false, () => change({ schedule: terms.schedule.filter(item => item.id !== row.id) }))}
          </View>
        </View>
      ))}
      {terms.couponFrequency !== "NONE" && terms.schedule.length < MAX_COUPON_DATES ?
        choice("Add coupon date", false, () => change({ schedule: [...terms.schedule, {
          id: newPinSalt(), paymentDate: "", recordDate: null, status: "EXPECTED",
        }] })) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 8, paddingVertical: 10 },
  field: { gap: 4 },
  heading: { fontSize: 16, fontWeight: "700" },
  input: { padding: 10, borderWidth: 1, borderRadius: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  button: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  coupon: { gap: 8, padding: 10, borderWidth: 1, borderRadius: 8 },
});
