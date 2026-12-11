import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, type PropsWithChildren } from 'react'
import { Platform } from 'react-native'
import { NetworkProvider } from '@/features/network/network-provider'
import { useNetwork } from '@/features/network/use-network'
import { APP_IDENTITY } from '@/constants/app-identity'
import { isOffline, onNetworkChange } from '@/utils/network-state'
import { MotionPreferences } from '@/components/motion/MotionPreferences'

const queryClient = new QueryClient()
export function AppProviders({ children }: PropsWithChildren) {
  useEffect(() => {
    let offline = isOffline()
    return onNetworkChange(() => {
      const next = isOffline()
      if (offline === next) return
      offline = next
      void queryClient.invalidateQueries({ queryKey: ['market'] })
    })
  }, [])
  return (
    <QueryClientProvider client={queryClient}>
      <NetworkProvider>
        <MotionPreferences><SolanaNetworkProvider>{children}</SolanaNetworkProvider></MotionPreferences>
      </NetworkProvider>
    </QueryClientProvider>
  )
}

// We have this SolanaNetworkProvider because of the network switching logic.
// If you only connect to a single network, use MobileWalletProvider directly.
function SolanaNetworkProvider({ children }: PropsWithChildren) {
  const { selectedNetwork } = useNetwork()
  // The native adapter requires its Android TurboModule at import time. iOS still runs chat.
  if (Platform.OS === 'ios') return children
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { MobileWalletProvider }: typeof import('@wallet-ui/react-native-web3js') = require('@wallet-ui/react-native-web3js')
  return (
    <MobileWalletProvider chain={selectedNetwork.id} endpoint={selectedNetwork.url} identity={APP_IDENTITY}>
      {children}
    </MobileWalletProvider>
  )
}
