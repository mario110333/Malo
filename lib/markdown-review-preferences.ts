type Preference = { rules: string[]; style: boolean };
const STORAGE = 'malo.markdown-review.preferences.v1', MAX_DOCUMENTS = 24;
export function markdownReviewPreference(documentId: string): Preference {
  try { const rows: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]'); if (Array.isArray(rows)) { const row = rows.find(item => Array.isArray(item) && item[0] === documentId); if (row && Array.isArray(row[1])) return { rules: row[1].filter((rule: unknown): rule is string => typeof rule === 'string' && /^MDF-(?:0[1-9]|1[0-4])$/.test(rule)).slice(0, 14), style: row[2] === true }; } } catch { /* View preferences never block the document. */ }
  return { rules: [], style: false };
}
export function saveMarkdownReviewPreference(documentId: string, preference: Preference) {
  try { const raw: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]'); const rows = Array.isArray(raw) ? raw.filter(row => Array.isArray(row) && typeof row[0] === 'string' && row[0].length <= 300 && row[0] !== documentId) : [];
    rows.push([documentId, [...new Set(preference.rules)].filter(rule => /^MDF-(?:0[1-9]|1[0-4])$/.test(rule)).slice(0, 14), preference.style]); localStorage.setItem(STORAGE, JSON.stringify(rows.slice(-MAX_DOCUMENTS)));
  } catch { /* An unavailable preference store does not affect source or approval. */ }
}
