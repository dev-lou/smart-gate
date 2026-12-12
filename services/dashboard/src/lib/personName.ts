/**
 * A free-text value typed in capitals ("MEETING") reads as a label. Set it back
 * to sentence case for display. Mixed-case text is returned unchanged.
 */
export function sentenceCase(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  const lower = trimmed.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * The roster stores some names in capitals and some in lower case, and either
 * one reads as a shout or as a typo. A name that is all upper case or all lower
 * case is set to title case for display only — the database keeps its row.
 * A name already in mixed case ("McDonald") is returned unchanged.
 */
export function personName(name: string | null | undefined): string {
  if (!name) return "Unknown person";
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (trimmed !== trimmed.toUpperCase() && trimmed !== trimmed.toLowerCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(
      /(^|[\s'-])([a-z])/g,
      (_match, separator: string, letter: string) => separator + letter.toUpperCase(),
    );
}
