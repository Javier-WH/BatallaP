/**
 * Letter-grade conversion for subjects flagged `usesLiteralGrades` (A, B, C...).
 * The scale lives in the `letter_grades` setting as JSON: either a plain array
 * or `{ scale: [...] }` of `{ letter, max }` entries, where `max` is the top of
 * the range that earns the letter (same conversion boletines and constancias use).
 */

export interface LetterGradeStep {
  letter: string;
  max: number;
}

/** Parse the `letter_grades` setting: accepts { scale: [...] } or a plain array. */
export function parseLetterGrades(raw?: string | null): LetterGradeStep[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.scale)) return parsed.scale;
  } catch { /* ignore malformed setting */ }
  return [];
}

/** Convert a numeric score to its letter grade. Without a configured scale the number is returned as-is. */
export function numericToLetter(numericGrade: number, letterGrades: LetterGradeStep[]): string {
  if (!letterGrades || letterGrades.length === 0) return String(numericGrade);
  const sorted = [...letterGrades].sort((a, b) => b.max - a.max);
  for (let i = 0; i < sorted.length; i++) {
    const current = sorted[i];
    const next = sorted[i + 1];
    if (!next) return numericGrade <= current.max ? current.letter : String(numericGrade);
    if (numericGrade > next.max && numericGrade <= current.max) return current.letter;
  }
  return String(numericGrade);
}
