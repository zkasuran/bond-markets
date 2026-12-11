import { clusterApiUrl } from '@solana/web3.js'
import type { SolanaCluster } from '@wallet-ui/react-native-web3js'
import { APP_IDENTITY } from './app-identity'
import { DEVNET_RPC, MWA_CHAIN } from '@/solana/config'

export class AppConfig {
  static name = APP_IDENTITY.name
  static uri = APP_IDENTITY.uri
  static networks: SolanaCluster[] = [
    {
      id: MWA_CHAIN,
      label: 'Devnet',
      url: DEVNET_RPC,
    },
    {
      id: 'solana:testnet',
      label: 'Testnet',
      url: clusterApiUrl('testnet'),
    },
  ]
}
