// CSV helpers. Opens correctly in Excel (UTF-8 BOM, Windows line breaks).
// Safety: a text cell starting with = + - @ (or tab / carriage return) is prefixed with ' so that
// Excel cannot run it as a formula (a customer name like "=HYPERLINK(...)" must stay plain text).

export type CsvColumn<T> = { key: string; label: string; get?: (row: T) => unknown }

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return ''
  let s: string
  if (typeof v === 'number') {
    s = Number.isFinite(v) ? String(v) : ''
    return s // numbers are never formulas, so no guard (a negative number stays -123)
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'object') s = JSON.stringify(v)
  else s = String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"'
  return s
}

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[], withBom = true): string {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')]
  for (const r of rows) {
    lines.push(
      columns.map((c) => csvCell(c.get ? c.get(r) : (r as Record<string, unknown>)[c.key])).join(',')
    )
  }
  return (withBom ? '﻿' : '') + lines.join('\r\n') + '\r\n'
}

// For the backup: every column of every row, in the order the database gave them.
export function rowsToCsv(rows: Record<string, unknown>[], fallbackColumns: string[] = []): string {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); keys.push(k) }
  const cols = (keys.length ? keys : fallbackColumns).map((k) => ({ key: k, label: k }))
  return toCsv(rows, cols)
}

export function downloadBlob(name: string, data: Blob) {
  const url = URL.createObjectURL(data)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadCsv(name: string, csv: string) {
  downloadBlob(name, new Blob([csv], { type: 'text/csv;charset=utf-8' }))
}
