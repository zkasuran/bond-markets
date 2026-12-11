// Expo's preset plus ESM dependencies used by device signing and the wallet provider.
const transformPackages = [
  '(jest-)?react-native', '@react-native(-community)?', 'expo(nent)?', '@expo(nent)?/',
  '@expo-google-fonts/', 'react-navigation', '@react-navigation/', 'standard-navigation',
  '@noble/', '@scure/', 'canonicalize', 'ulidx', '@wallet-ui/', '@solana-mobile/', '@solana/',
  'rpc-websockets/', 'uuid/', 'nanostores/', '@nanostores/', 'qr/',
]

module.exports = {
  preset: 'jest-expo',
  setupFiles: ['<rootDir>/jest.setup.js'],
  // A cold clone transforms React Native and Expo from scratch, which can push the first
  // render-heavy test past the 5 s default. Thirty seconds keeps a clean checkout green.
  testTimeout: 30000,
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/dist/'],
  transformIgnorePatterns: [
    `node_modules/(?!(${transformPackages.join('|')}))`,
  ],
}
