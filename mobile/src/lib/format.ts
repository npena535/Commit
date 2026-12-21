// Small text helpers shared by screens.

export const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

export const capitalise = (text: string | null | undefined) => (text ? text[0].toUpperCase() + text.slice(1) : '');

/** "Purple · Overhang · 3 attempts" (DESIGN.md "Project"). */
export function projectLine(input: { colorLabel: string | null; wallStyle: string | null; topOut?: boolean; attempts: number }): string {
  return [
    capitalise(input.colorLabel) || 'Custom',
    input.wallStyle ? capitalise(input.wallStyle) : null,
    input.topOut ? 'Top-out' : null,
    plural(input.attempts, 'attempt'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "12 Dec", or "12 Dec 2025" outside the current year. */
export function shortDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** Local IDs. Not security sensitive; unique enough for one person's phone. */
export function newId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A safe file name stem from a photo name. */
export const stem = (name: string | null | undefined) => (name || 'wall').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-');

/** "19 Dec, 14:05" for attempts and notes, so several goes on one day stay apart. */
export function shortDateTime(iso: string, now: Date = new Date()): string {
  const time = new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${shortDate(iso, now)}, ${time}`;
}

/** A file-safe version of a problem name ("V3. Crimpy left" -> "V3.-Crimpy-left"); never empty. */
export const safeFileName = (name: string) => name.trim().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'problem';
