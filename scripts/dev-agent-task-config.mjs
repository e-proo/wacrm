/** A local developer must never start a task scheduler on another project. */
export const DEV_TASK_TEST_URL = 'https://pqirsnfupofhulmewakq.supabase.co'

export const DEV_TASK_TEST1_URL = 'https://lsfrjqeqranzicjdupxt.supabase.co'
export function shouldRunDevTaskWorker({nodeEnv, supabaseUrl, mode, test1Runtime, workerAck}) {
  if (nodeEnv !== 'development') return false
  if (supabaseUrl === DEV_TASK_TEST_URL) return (mode ?? 'on') === 'on'
  return supabaseUrl === DEV_TASK_TEST1_URL && test1Runtime === 'on' &&
    workerAck === 'I_ACCEPT_TEST_WHATSAPP_SENDS' && mode === 'on'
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


/** Same pinned TEST project; explicit opt-out to prevent unintended sends. */
export function shouldRunDevBroadcastWorker(options) {
  return shouldRunDevTaskWorker(options)
}


/** TEST-only deferred identity/ACK recovery; no unrelated production schedulers. */
export function shouldRunDevOpenWADeferredWorker(options) {
  return shouldRunDevTaskWorker(options)
}
