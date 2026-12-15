import { isTestSupabaseUrl, TEST_WORKERS_ACK } from './test-environment.mjs'

export function shouldRunDevTaskWorker({ nodeEnv, supabaseUrl, mode, testSupabaseUrls, workerAck }) {
  return nodeEnv === 'development' && mode === 'on' && workerAck === TEST_WORKERS_ACK &&
    isTestSupabaseUrl(supabaseUrl, testSupabaseUrls)
}

export function developmentPort(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    const text = arg === '-p' || arg === '--port'
      ? args[index + 1] : arg.startsWith('--port=') ? arg.slice(7) : null
    if (text != null) {
      const port = Number(text)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Invalid Next.js development port')
      }
      return port
    }
  }
  return 3000
}


/** TEST only, off unless explicitly enabled. */
export function shouldRunDevBroadcastWorker(options) {
  return shouldRunDevTaskWorker(options)
}


/** TEST-only deferred identity/ACK recovery; no unrelated production schedulers. */
export function shouldRunDevOpenWADeferredWorker(options) {
  return shouldRunDevTaskWorker(options)
}
