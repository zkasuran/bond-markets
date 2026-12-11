import type { AppIdentity } from '@solana-mobile/mobile-wallet-adapter-protocol'

export const APP_IDENTITY = {
  name: 'Bond Markets',
  uri: process.env.EXPO_PUBLIC_APP_IDENTITY_URI || 'https://bond.zkasuran.dev',
  icon: 'favicon.ico',
} as const satisfies AppIdentity
