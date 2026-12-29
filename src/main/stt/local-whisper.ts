import { baseLanguageCode } from '../../shared/conversation-languages'
import type { AudioSource, PcmFormat, SttStatus, TranscriptUpdate } from '../../shared/contracts'

export type LocalWhisperProfile = { endpoint: string; apiModel: string; format: PcmFormat }
type Callbacks = { onStatus(status: SttStatus): void; onTranscript(update: TranscriptUpdate): void }
const SAMPLE_RATE = 16_000
const SILENCE_SAMPLES = SAMPLE_RATE * 0.6
const MAX_SAMPLES = SAMPLE_RATE * 8
const MIN_SPEECH_SAMPLES = SAMPLE_RATE * 0.2
const MAX_QUEUED_CLIPS = 2
const REQUEST_TIMEOUT_MS = 30_000
const STOP_TIMEOUT_MS = 20_000

/** Local, bounded PCM clips; the Python service never receives an audio file path. */
export class LocalWhisperManager {
  private readonly streams = new Map<AudioSource, WhisperStream>()
  constructor(private readonly profile: LocalWhisperProfile, private readonly language: string, private readonly callbacks: Callbacks) {}

  start(source: AudioSource): void {
    this.streams.get(source)?.cancel()
    const stream = new WhisperStream(source, this.profile, this.language, this.callbacks)
    this.streams.set(source, stream)
    stream.start()
  }

  async stop(source: AudioSource): Promise<void> {
    const stream = this.streams.get(source)
    if (!stream) return
    await stream.stop()
    if (this.streams.get(source) === stream) this.streams.delete(source)
  }

  push(source: AudioSource, frame: Uint8Array, format: PcmFormat): void {
    const stream = this.streams.get(source)
    if (!stream) return
    if (format.encoding !== 'pcm_s16le' || format.sampleRateHz !== SAMPLE_RATE || format.channels !== 1 || frame.byteLength % 2 !== 0) {
      stream.fail()
      return
    }
    stream.push(frame)
  }
}

class WhisperStream {
  private active = true
  private accepting = true
  private ready = false
  private frames: Uint8Array[] = []
  private samples = 0
  private speechSamples = 0
  private silenceSamples = 0
  private readonly queue: Uint8Array[] = []
  private running: Promise<void> | undefined
  private initialization: Promise<void> = Promise.resolve()
  private readonly abort = new AbortController()
  private finalText = ''

  constructor(private readonly source: AudioSource, private readonly profile: LocalWhisperProfile, private readonly language: string, private readonly callbacks: Callbacks) {}

  start(): void {
    this.status('connecting')
    this.initialization = this.connect()
  }

  private async connect(): Promise<void> {
    try {
      const response = await fetch(this.url('/health'), { signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(5_000)]), redirect: 'error' })
      const health: unknown = await response.json()
      if (!response.ok || !isRecord(health) || health.status !== 'ready' || health.model !== this.profile.apiModel) throw new Error('whisper.notReady')
      if (!this.active) return
      this.ready = true
      this.status('streaming')
      this.drain()
    } catch { if (this.active) this.fail() }
  }

  push(frame: Uint8Array): void {
    if (!this.active || !this.accepting || frame.byteLength === 0) return
    // Split oversized input as well as normal 100 ms pipeline frames.
    for (let offset = 0; offset < frame.byteLength; offset += 3_200) {
      if (!this.active) return
      const part = frame.slice(offset, Math.min(offset + 3_200, frame.byteLength))
      const count = part.byteLength / 2
      const view = new DataView(part.buffer, part.byteOffset, part.byteLength)
      let sum = 0
      for (let index = 0; index < count; index += 1) sum += (view.getInt16(index * 2, true) / 32_768) ** 2
      const speech = Math.sqrt(sum / count) >= 0.008
      // Do not collect unbounded silence or send it to Whisper (hallucinations).
      if (!speech && this.samples === 0) continue
      this.frames.push(part)
      this.samples += count
      if (speech) { this.speechSamples += count; this.silenceSamples = 0 }
      else this.silenceSamples += count
      if (this.samples >= MAX_SAMPLES || this.silenceSamples >= SILENCE_SAMPLES) this.flush()
    }
  }

  private flush(): void {
    if (this.samples > 0 && this.speechSamples >= MIN_SPEECH_SAMPLES) {
      if (this.queue.length >= MAX_QUEUED_CLIPS) { this.fail(); return }
      const clip = new Uint8Array(this.samples * 2)
      let offset = 0
      for (const frame of this.frames) { clip.set(frame, offset); offset += frame.byteLength }
      this.queue.push(clip)
    }
    this.frames = []
    this.samples = this.speechSamples = this.silenceSamples = 0
    this.drain()
  }

  private drain(): void {
    if (!this.ready || this.running || !this.active || this.queue.length === 0) return
    this.running = this.processQueue().finally(() => { this.running = undefined; this.drain() })
  }

  private async processQueue(): Promise<void> {
    while (this.active && this.queue.length) {
      const clip = this.queue.shift()!
      try {
        const url = this.url('/transcribe')
        url.searchParams.set('language', baseLanguageCode(this.language))
        const response = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
          body: Buffer.from(clip), redirect: 'error',
          signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        })
        const result: unknown = await response.json()
        if (!response.ok || !isRecord(result) || typeof result.text !== 'string' || result.text.length > 20_000) throw new Error('whisper.invalidResponse')
        if (!this.active) return
        const text = result.text.trim()
        if (text) {
          const delta = this.finalText ? ` ${text}` : text
          this.finalText += delta
          this.callbacks.onTranscript({ source: this.source, finalText: this.finalText, interimText: '', finalDelta: delta })
        }
      } catch { if (this.active) this.fail(); return }
    }
  }

  async stop(): Promise<void> {
    if (!this.active) return
    this.accepting = false
    this.flush()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(() => { this.fail(); resolve() }, STOP_TIMEOUT_MS) })
    try {
      await Promise.race([this.finish(), timeout])
      if (this.active) { this.cancel(); this.status('idle') }
    } finally { if (timer) clearTimeout(timer) }
  }

  private async finish(): Promise<void> {
    await this.initialization
    this.drain()
    await this.running
  }

  fail(): void {
    if (!this.active) return
    this.cancel()
    this.status('error')
  }

  cancel(): void {
    this.active = false
    this.accepting = false
    this.abort.abort()
    this.frames = []
    this.queue.length = 0
  }

  private url(path: string): URL {
    const url = new URL(this.profile.endpoint)
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('whisper.invalidEndpoint')
    return new URL(path, url)
  }

  private status(state: SttStatus['state']): void {
    this.callbacks.onStatus({ source: this.source, provider: 'whisper', state })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
