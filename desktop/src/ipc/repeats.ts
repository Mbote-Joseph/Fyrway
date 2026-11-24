/** Repeats of an unanswered reminder: keys are "<id>~r<n>@<instant>" (client core/domain/reminders.ts). Pure. */
export function isRepeat(key: string): boolean {
  return /~r\d+@/.test(key);
}

export function withoutRepeats<T extends { key: string }>(items: readonly T[]): T[] {
  return items.filter((i) => !isRepeat(i.key));
}

/** OS ids to show when several alerts of one reminder are due at once: the latest of each. */
export function latestPerReminder(due: readonly { osId: number; reminderId: string; at: string }[]): Set<number> {
  const best = new Map<string, { osId: number; at: number }>();
  for (const i of due) {
    const at = Date.parse(i.at);
    const b = best.get(i.reminderId);
    if (!b || at > b.at) best.set(i.reminderId, { osId: i.osId, at });
  }
  return new Set([...best.values()].map((b) => b.osId));
}
