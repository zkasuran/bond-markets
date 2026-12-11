import { Buffer } from 'buffer'

// Browsers provide Web Crypto. Quick Crypto uses native modules on mobile.
globalThis.Buffer ??= Buffer
