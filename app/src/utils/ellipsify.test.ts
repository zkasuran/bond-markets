import { ellipsify } from './ellipsify'

describe('ellipsify', () => {
  it('keeps the start and end of a long address', () => {
    const address = 'So11111111111111111111111111111111111111112'
    const short = ellipsify(address)
    expect(short.startsWith(address.slice(0, 4))).toBe(true)
    expect(short.endsWith(address.slice(-4))).toBe(true)
    expect(short.length).toBeLessThan(address.length)
  })
})
