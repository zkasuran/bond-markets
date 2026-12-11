import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { MobileWalletProvider, useMobileWallet } from '@wallet-ui/react-native-web3js'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { useEffect } from 'react'
import { Platform } from 'react-native'
import { APP_IDENTITY } from '@/constants/app-identity'
import { useNetwork } from '@/features/network/use-network'
import { DEVNET_RPC, MWA_CHAIN } from '@/solana/config'
import { AppProviders } from '../app-providers'

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('@solana-mobile/mobile-wallet-adapter-protocol', () => ({ transact: jest.fn() }))
let mockOffline = false
let mockNetworkChange: (() => void) | undefined
const mockUnsubscribe = jest.fn()
jest.mock('@/utils/network-state', () => ({
  isOffline: () => mockOffline,
  onNetworkChange: (listener: () => void) => { mockNetworkChange = listener; return mockUnsubscribe },
}))

const originalOS = Platform.OS
afterEach(() => { (Platform as { OS: string }).OS = originalOS })

it('gives screens a query client and a devnet wallet with the Bond signing identity', async () => {
  (Platform as { OS: string }).OS = 'android'
  const ready = jest.fn()
  function Screen() {
    const query = useQueryClient()
    const { selectedNetwork } = useNetwork()
    const { chain, connection, identity } = useMobileWallet()
    useEffect(() => {
      ready(query.getQueryCache(), selectedNetwork.id, chain, connection.rpcEndpoint, identity)
    }, [query, selectedNetwork, chain, connection, identity])
    return null
  }
  let tree: ReactTestRenderer
  await act(async () => { tree = create(<AppProviders><Screen /></AppProviders>) })
  try {
    expect(ready).toHaveBeenCalledWith(expect.anything(), MWA_CHAIN, 'solana:devnet', DEVNET_RPC, APP_IDENTITY)
    expect(APP_IDENTITY).toEqual({
      name: 'Bond Markets', uri: process.env.EXPO_PUBLIC_APP_IDENTITY_URI || 'https://bond.zkasuran.dev', icon: 'favicon.ico',
    })
  } finally {
    await act(async () => tree.unmount())
  }
})

it('keeps chat screens mounted on iOS without the Android wallet module', async () => {
  (Platform as { OS: string }).OS = 'ios'
  function Screen() { return null }
  let tree: ReactTestRenderer
  await act(async () => { tree = create(<AppProviders><Screen /></AppProviders>) })
  try {
    expect(tree!.root.findByType(Screen)).toBeDefined()
    expect(tree!.root.findAllByType(MobileWalletProvider)).toHaveLength(0)
  } finally {
    await act(async () => tree.unmount())
  }
})

it('invalidates market reads on connection changes and releases the observer', async () => {
  (Platform as { OS: string }).OS = 'ios'
  mockOffline = false
  mockUnsubscribe.mockClear()
  const market = ['market', 'test-market']
  const unrelated = ['unrelated', 'test-query']
  let client: QueryClient | undefined
  function Screen() {
    const query = useQueryClient()
    useEffect(() => { client = query }, [query])
    return null
  }
  let tree: ReactTestRenderer | undefined
  await act(async () => { tree = create(<AppProviders><Screen /></AppProviders>) })
  try {
    client!.setQueryData(market, 1)
    client!.setQueryData(unrelated, 2)
    mockNetworkChange!()
    expect(client!.getQueryState(market)?.isInvalidated).toBe(false)

    mockOffline = true
    await act(async () => mockNetworkChange!())
    expect(client!.getQueryState(market)?.isInvalidated).toBe(true)
    expect(client!.getQueryState(unrelated)?.isInvalidated).toBe(false)

    client!.setQueryData(market, 3)
    mockOffline = false
    await act(async () => mockNetworkChange!())
    expect(client!.getQueryState(market)?.isInvalidated).toBe(true)
  } finally {
    await act(async () => tree?.unmount())
    client?.removeQueries({ queryKey: market })
    client?.removeQueries({ queryKey: unrelated })
  }
  expect(mockUnsubscribe).toHaveBeenCalledTimes(1)
})
