import { describe, it, expect } from 'vitest'
import { returnValue } from './returns'

describe('returnValue', () => {
  it('returns the whole line when everything comes back', () => {
    expect(returnValue(129900, 1, 0, 0, 1)).toBe(129900)
  })
  it('is proportional for a partial return', () => {
    expect(returnValue(300000, 3, 0, 0, 1)).toBe(100000)
  })
  it('rounds half up', () => {
    expect(returnValue(100, 8, 0, 0, 1)).toBe(13) // 12.5
  })
  it('several returns add up exactly to the line total', () => {
    const total = 100001
    const sold = 3
    let qtyBack = 0
    let valueBack = 0
    for (let i = 0; i < 3; i++) {
      const v = returnValue(total, sold, qtyBack, valueBack, 1)
      qtyBack += 1
      valueBack += v
    }
    expect(valueBack).toBe(total)
  })
  it('refuses more than is left', () => {
    expect(returnValue(1000, 2, 1, 500, 2)).toBe(0)
    expect(returnValue(1000, 2, 0, 0, 0)).toBe(0)
  })
})
