type DevWorkerOptions = {
  nodeEnv?: string
  supabaseUrl?: string
  mode?: string
  testSupabaseUrls?: string
  workerAck?: string
}

export declare function developmentPort(args: readonly string[]): number
export declare function shouldRunDevTaskWorker(input: DevWorkerOptions): boolean
export declare function shouldRunDevBroadcastWorker(input: DevWorkerOptions): boolean
export declare function shouldRunDevOpenWADeferredWorker(input: DevWorkerOptions): boolean
