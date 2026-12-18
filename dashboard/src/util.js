// Small formatting helpers shared by every view.

import { VOLUME_STATS } from './state.js';

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const round = n => Math.round(n).toLocaleString();
export const capitalise = s => s.charAt(0).toUpperCase() + s.slice(1);
// 'hero' is the one irregular word the dashboard counts.
export const plural = (n, word, many = word === 'hero' ? 'heroes' : /(ch|sh|s|x)$/.test(word) ? `${word}es` : `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function formatStat(stat, value) {
  if (value === null || value === undefined) return '&mdash;';
  return VOLUME_STATS.has(stat) ? round(value) : value.toFixed(1);
}

export function formatPct(pct) { return pct === null ? '&mdash;' : `${Math.round(pct)}%`; }

export function formatDuration(seconds) {
  if (!seconds) return '-';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function parseDuration(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const match = text.match(/^(\d{1,3})\s*:\s*([0-5]\d)$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// The small "go to that tab" arrow in a card's top-right corner.
export const ARROW_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
