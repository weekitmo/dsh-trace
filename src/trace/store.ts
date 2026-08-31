import { createReadStream } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type {
  TraceListQuery, TraceListResult, TraceRequestRecord, TraceRequestSummary,
} from './types.ts'
import { requestSummary } from './types.ts'

export interface TraceStoreOptions {
  readonly path: string
  readonly retentionMs: number
  readonly maxRecords: number
  readonly maxStorageBytes: number
  readonly now?: () => number
}

function isRecord(value: unknown): value is TraceRequestRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Partial<TraceRequestRecord>
  return typeof record.id === 'string'
    && typeof record.logicalRequestId === 'string'
    && typeof record.startedAt === 'number'
    && typeof record.completedAt === 'number'
    && typeof record.provider === 'string'
    && typeof record.model === 'string'
    && typeof record.method === 'string'
    && typeof record.url === 'string'
}

export class TraceJsonlStore {
  private readonly now: () => number
  private retentionMs: number
  private writes = Promise.resolve()
  private recordCount = 0
  private storageBytes = 0
  private oldestStartedAt: number | undefined
  private summaries: TraceRequestSummary[] = []
  private offsets = new Map<string, { offset: number; length: number }>()

  constructor(private readonly options: TraceStoreOptions) {
    this.now = options.now ?? Date.now
    this.retentionMs = options.retentionMs
    if (!Number.isSafeInteger(this.retentionMs) || this.retentionMs < 1) {
      throw new Error('dsh-trace: retentionMs must be a positive safe integer')
    }
  }

  initialize(): Promise<void> {
    return this.enqueue(async () => {
      await mkdir(dirname(this.options.path), { recursive: true, mode: 0o700 })
      await this.compact(await this.readAll())
    })
  }

  append(record: TraceRequestRecord): Promise<void> {
    return this.enqueue(async () => {
      const line = `${JSON.stringify(record)}\n`
      const offset = this.storageBytes
      await this.appendLine(line)
      this.recordCount += 1
      this.storageBytes += Buffer.byteLength(line)
      this.oldestStartedAt = Math.min(this.oldestStartedAt ?? record.startedAt, record.startedAt)
      if (this.cleanupRequired()) await this.compact(await this.readAll())
      else {
        this.offsets.set(record.id, { offset, length: Buffer.byteLength(line) })
        this.insertSummary(requestSummary(record))
      }
    })
  }

  async list(query: TraceListQuery): Promise<TraceListResult> {
    await this.cleanupIfRequired()
    const records = this.summaries
      .filter(record => query.sessionId === undefined || record.sessionId === query.sessionId)
      .filter(record => query.before === undefined
        || record.startedAt < query.before.startedAt
        || record.startedAt === query.before.startedAt && record.id.localeCompare(query.before.id) < 0)
    return {
      requests: records.slice(0, query.limit),
      hasMore: records.length > query.limit,
    }
  }

  async get(id: string): Promise<TraceRequestRecord | undefined> {
    await this.cleanupIfRequired()
    return this.enqueue(async () => {
      const location = this.offsets.get(id)
      if (location === undefined) return undefined
      const file = await open(this.options.path, 'r')
      try {
        const buffer = Buffer.alloc(location.length)
        const { bytesRead } = await file.read(buffer, 0, location.length, location.offset)
        if (bytesRead !== location.length) return undefined
        const value = JSON.parse(buffer.toString('utf8')) as unknown
        return isRecord(value) && value.id === id ? value : undefined
      } catch (error) {
        if (error instanceof SyntaxError) return undefined
        throw error
      } finally {
        await file.close()
      }
    })
  }

  setRetentionMs(retentionMs: number): Promise<void> {
    if (!Number.isSafeInteger(retentionMs) || retentionMs < 1) {
      return Promise.reject(new Error('dsh-trace: retentionMs must be a positive safe integer'))
    }
    return this.enqueue(async () => {
      if (retentionMs === this.retentionMs) return
      this.retentionMs = retentionMs
      await this.compact(await this.readAll())
    })
  }

  cleanup(): Promise<void> {
    return this.cleanupIfRequired()
  }

  clear(): Promise<void> {
    return this.enqueue(() => this.compact([]))
  }

  async flush(): Promise<void> {
    await this.writes
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation, operation)
    this.writes = result.then(() => undefined, () => undefined)
    return result
  }

  private async readAll(): Promise<TraceRequestRecord[]> {
    const records: TraceRequestRecord[] = []
    try {
      const lines = createInterface({ input: createReadStream(this.options.path), crlfDelay: Infinity })
      for await (const line of lines) {
        if (line.trim().length === 0) continue
        try {
          const value = JSON.parse(line) as unknown
          if (isRecord(value)) records.push(value)
        } catch {
          // Cleanup rewrites the valid subset, so one damaged line cannot hide later records.
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return records
  }

  private cleanupRequired(): boolean {
    return this.recordCount > this.options.maxRecords
      || this.storageBytes > this.options.maxStorageBytes
      || this.oldestStartedAt !== undefined
        && this.oldestStartedAt < this.now() - this.retentionMs
  }

  private async cleanupIfRequired(): Promise<void> {
    await this.writes
    if (!this.cleanupRequired()) return
    await this.enqueue(async () => {
      if (this.cleanupRequired()) await this.compact(await this.readAll())
    })
  }

  private async appendLine(line: string): Promise<void> {
    await mkdir(dirname(this.options.path), { recursive: true, mode: 0o700 })
    const file = await open(this.options.path, 'a', 0o600)
    try {
      await file.writeFile(line, 'utf8')
    } finally {
      await file.close()
    }
  }

  private insertSummary(summary: TraceRequestSummary): void {
    let low = 0
    let high = this.summaries.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      const current = this.summaries[middle]!
      const currentBefore = current.startedAt > summary.startedAt
        || current.startedAt === summary.startedAt && current.id.localeCompare(summary.id) > 0
      if (currentBefore) low = middle + 1
      else high = middle
    }
    this.summaries.splice(low, 0, summary)
  }

  private async retained(records: readonly TraceRequestRecord[]): Promise<TraceRequestRecord[]> {
    const cutoff = this.now() - this.retentionMs
    const newest = records
      .filter(record => record.startedAt >= cutoff)
      .sort((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id))
      .slice(0, this.options.maxRecords)
    const kept: TraceRequestRecord[] = []
    let bytes = 0
    for (const record of newest) {
      const lineBytes = Buffer.byteLength(JSON.stringify(record)) + 1
      if (bytes + lineBytes > this.options.maxStorageBytes) continue
      kept.push(record)
      bytes += lineBytes
    }
    return kept.sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id))
  }

  private async compact(records: readonly TraceRequestRecord[]): Promise<void> {
    const retained = await this.retained(records)
    await mkdir(dirname(this.options.path), { recursive: true, mode: 0o700 })
    const temporary = `${this.options.path}.${process.pid}.${randomUUID()}.tmp`
    const file = await open(temporary, 'w', 0o600)
    const offsets = new Map<string, { offset: number; length: number }>()
    let offset = 0
    const lines = retained.map((record) => {
      const line = `${JSON.stringify(record)}\n`
      const length = Buffer.byteLength(line)
      offsets.set(record.id, { offset, length })
      offset += length
      return line
    })
    try {
      const text = lines.join('')
      await file.writeFile(text, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await rename(temporary, this.options.path)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
    this.recordCount = retained.length
    this.storageBytes = retained.reduce(
      (bytes, record) => bytes + Buffer.byteLength(JSON.stringify(record)) + 1,
      0,
    )
    this.oldestStartedAt = retained[0]?.startedAt
    this.offsets = offsets
    this.summaries = retained
      .map(requestSummary)
      .sort((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id))
  }
}
