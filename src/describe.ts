import type { Day, MinuteWindow, Rule, When } from "./types.ts";
import type { ScheduleRuleSummary } from "./status.ts";

const DAY_ORDER: readonly Day[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function formatClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function formatWindow(window: MinuteWindow): string {
  const suffix = window.start > window.end ? " (next day)" : "";
  return `${formatClock(window.start)}–${formatClock(window.end)}${suffix}`;
}

function formatDays(days: readonly Day[]): string {
  const sorted = [...new Set(days)].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
  if (sorted.length === DAY_ORDER.length) return "Every day";
  const runs: string[] = [];
  let start = 0;
  for (let i = 1; i <= sorted.length; i++) {
    const previous = i < sorted.length ? DAY_ORDER.indexOf(sorted[i - 1]!) : -10;
    const current = i < sorted.length ? DAY_ORDER.indexOf(sorted[i]!) : -10;
    if (i === sorted.length || current !== previous + 1) {
      const from = sorted[start]!;
      const to = sorted[i - 1]!;
      runs.push(i - start > 1 ? `${from}–${to}` : from);
      start = i;
    }
  }
  return runs.join(", ");
}

/** Describe a rule's `when` clause in plain language. */
export function describeWhen(when: When | undefined): string {
  if (!when) return "Always";
  const parts: string[] = [];
  const days = when.days && when.days.length > 0 ? formatDays(when.days) : undefined;
  const windows = when.windows && when.windows.length > 0 ? when.windows.map(formatWindow).join(", ") : undefined;
  if (days || windows) {
    let part = days && windows ? `${days} ${windows}` : (days ?? `Daily ${windows}`);
    if (when.tz) part += ` (${when.tz})`;
    parts.push(part);
  }
  if (when.dateRange) {
    let range = `${when.dateRange.from} → ${when.dateRange.to}`;
    if (when.tz && !days && !windows) range += ` (${when.tz})`;
    parts.push(range);
  }
  if (when.holidays) {
    parts.push(
      when.holidays.mode === "include"
        ? `only on ${when.holidays.country} holidays`
        : `except ${when.holidays.country} holidays`,
    );
  }
  if (parts.length === 0) return "Always";
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Summarize valid rules for display in the TUI and Desktop panels. */
export function describeSchedule(rules: readonly Rule[], activeRuleIndex?: number): ScheduleRuleSummary[] {
  return rules.map((rule) => ({
    index: rule.index,
    when: describeWhen(rule.when),
    providerID: rule.model.providerID,
    modelID: rule.model.modelID,
    active: activeRuleIndex === rule.index,
  }));
}
