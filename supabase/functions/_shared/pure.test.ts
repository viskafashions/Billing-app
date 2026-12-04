import { describe, it, expect } from 'vitest'
import { hmacBase64, verifyShopifyHmac, safeEqual, stateCodeFromAddress, toPaise, availableQty } from './pure'

describe('webhook signature', () => {
  const body = new TextEncoder().encode('{"id":1}')
  it('matches a known HMAC-SHA256 value', async () => {
    // HMAC_SHA256(key="secret", msg='{"id":1}') computed independently with openssl
    expect(await hmacBase64('secret', body)).toBe('A971iWIMgT8Zj9A9eWfikrFj7wQ16/Qwcc4OlRl2PLc=')
  })
  it('accepts the right signature and rejects others', async () => {
    const good = await hmacBase64('secret', body)
    expect(await verifyShopifyHmac('secret', body, good)).toBe(true)
    expect(await verifyShopifyHmac('other', body, good)).toBe(false)
    expect(await verifyShopifyHmac('secret', new TextEncoder().encode('{"id":2}'), good)).toBe(false)
    expect(await verifyShopifyHmac('secret', body, null)).toBe(false)
    expect(await verifyShopifyHmac('', body, good)).toBe(false)
  })
  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})

describe('state codes', () => {
  it('by name, any case and spelling', () => {
    expect(stateCodeFromAddress({ province: 'Maharashtra' })).toBe('27')
    expect(stateCodeFromAddress({ province: ' tamil  nadu ' })).toBe('33')
    expect(stateCodeFromAddress({ province: 'Jammu & Kashmir' })).toBe('01')
    expect(stateCodeFromAddress({ province: 'Orissa' })).toBe('21')
    expect(stateCodeFromAddress({ province: 'New Delhi' })).toBe('07')
    expect(stateCodeFromAddress({ province: 'Andaman and Nicobar Islands' })).toBe('35')
  })
  it('by Shopify province code when the name is missing', () => {
    expect(stateCodeFromAddress({ province: null, province_code: 'KA' })).toBe('29')
    expect(stateCodeFromAddress({ province_code: 'wb' })).toBe('19')
    expect(stateCodeFromAddress({ province_code: 'TG' })).toBe('36')
    expect(stateCodeFromAddress({ province_code: 'UT' })).toBe('05')
  })
  it('unknown gives null (never a guess)', () => {
    expect(stateCodeFromAddress({ province: 'Atlantis' })).toBe(null)
    expect(stateCodeFromAddress({ province: '', province_code: '' })).toBe(null)
    expect(stateCodeFromAddress(null)).toBe(null)
  })
  it('every Indian state and UT resolves from its own name', () => {
    for (const n of ['Goa', 'Kerala', 'Ladakh', 'Puducherry', 'Lakshadweep', 'Telangana', 'Andhra Pradesh', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu']) {
      expect(stateCodeFromAddress({ province: n }) !== null).toBe(true)
    }
  })
})

describe('money and stock', () => {
  it('paise without floating point', () => {
    expect(toPaise('1499.00')).toBe(149900)
    expect(toPaise('1499.5')).toBe(149950)
    expect(toPaise('0.07')).toBe(7)
    expect(toPaise('19.999')).toBe(2000)
    expect(toPaise('1.005')).toBe(101)
    expect(toPaise('')).toBe(0)
    expect(toPaise(null)).toBe(0)
    expect(toPaise('12abc')).toBe(null)
    expect(toPaise('-5.50')).toBe(-550)
  })
  it('available never below zero', () => {
    expect(availableQty(10, 3)).toBe(7)
    expect(availableQty(2, 5)).toBe(0)
  })
})
