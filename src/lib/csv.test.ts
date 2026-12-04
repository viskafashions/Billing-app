import { describe, it, expect } from 'vitest'
import { csvCell, toCsv, rowsToCsv } from './csv'
import { crc32, makeZip } from './zip'
import { todayIST, addDays, monthRange, prevMonthRange, fyRange, daysBetween, isDate } from './dates'

describe('csv', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('x\ny')).toBe('"x\ny"')
  })
  it('guards formulas in text but not numbers', () => {
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('+91 98765')).toBe("'+91 98765")
    expect(csvCell('-x')).toBe("'-x")
    expect(csvCell('@a')).toBe("'@a")
    expect(csvCell(-12.5)).toBe('-12.5')
  })
  it('handles null, boolean, objects', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(true)).toBe('true')
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"')
  })
  it('builds a file with BOM and CRLF', () => {
    const s = toCsv([{ a: 1, b: 'x' }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }])
    expect(s).toBe('﻿A,B\r\n1,x\r\n')
  })
  it('backup csv uses every key; empty table keeps no columns', () => {
    expect(rowsToCsv([{ a: 1 }, { a: 2, b: 3 }])).toBe('﻿a,b\r\n1,\r\n2,3\r\n')
    expect(rowsToCsv([])).toBe('\uFEFF\r\n')
  })
})

describe('zip', () => {
  it('crc32 of "123456789" is cbf43926', () => {
    expect(crc32(new TextEncoder().encode('123456789')).toString(16)).toBe('cbf43926')
  })
  it('has the right signatures and entry count', () => {
    const z = makeZip([{ name: 'a.txt', data: new TextEncoder().encode('hi') }, { name: 'b.csv', data: new Uint8Array(0) }])
    const dv = new DataView(z.buffer)
    expect(dv.getUint32(0, true)).toBe(0x04034b50)
    expect(dv.getUint32(z.length - 22, true)).toBe(0x06054b50)
    expect(dv.getUint16(z.length - 22 + 10, true)).toBe(2)
  })
})

describe('dates', () => {
  it('today in IST rolls over at 18:30 UTC', () => {
    expect(todayIST(new Date('2026-03-31T18:29:00Z'))).toBe('2026-03-31')
    expect(todayIST(new Date('2026-03-31T18:31:00Z'))).toBe('2026-04-01')
  })
  it('adds days across month ends and leap years', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
  it('month ranges', () => {
    expect(monthRange('2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(prevMonthRange('2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' })
  })
  it('financial year', () => {
    expect(fyRange('2026-03-31')).toEqual({ from: '2025-04-01', to: '2026-03-31' })
    expect(fyRange('2026-04-01')).toEqual({ from: '2026-04-01', to: '2027-03-31' })
  })
  it('between and validity', () => {
    expect(daysBetween('2026-01-01', '2026-01-31')).toBe(30)
    expect(isDate('2026-02-30')).toBe(false)
    expect(isDate('2026-02-28')).toBe(true)
  })
})
