import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { TraceJsonlStore } from '../src/trace/store.ts'
import { record } from './helpers.ts'

function fixture(now: number, limits: Partial<ConstructorParameters<typeof TraceJsonlStore>[0]> = {}) {
  const directory = join(tmpdir(), `dsh-trace-${randomUUID()}`)
  const path = join(directory, 'requests.jsonl')
  const store = new TraceJsonlStore({
    path,
    retentionMs: 3 * 24 * 60 * 60 * 1000,
    maxRecords: 100,
    maxStorageBytes: 1024 * 1024,
    now: () => now,
    ...limits,
  })
  return { directory, path, store }
}

test('initialization removes expired records and repairs damaged JSONL lines', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { directory, path, store } = fixture(now)
  await mkdir(directory, { recursive: true })
  await writeFile(path, [
    JSON.stringify(record('expired', now - 4 * 24 * 60 * 60 * 1000)),
    '{broken json',
    JSON.stringify(record('kept', now - 60_000)),
    '',
  ].join('\n'))
  await store.initialize()
  assert.deepEqual((await store.list({ limit: 20 })).requests.map(item => item.id), ['kept'])
  const contents = await readFile(path, 'utf8')
  assert.equal(contents.includes('expired'), false)
  assert.equal(contents.includes('broken'), false)
})

test('serializes concurrent writes without dropping or interleaving records', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { path, store } = fixture(now)
  await store.initialize()
  await Promise.all(Array.from({ length: 40 }, (_, index) =>
    store.append(record(`request-${String(index).padStart(2, '0')}`, now + index))))
  const listed = await store.list({ limit: 100 })
  assert.equal(listed.requests.length, 40)
  assert.equal(listed.requests[0]?.id, 'request-39')
  const lines = (await readFile(path, 'utf8')).trim().split('\n')
  assert.equal(lines.length, 40)
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line))
})

test('enforces record and storage limits while retaining the newest records', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { path, store } = fixture(now, { maxRecords: 3, maxStorageBytes: 2_400 })
  await store.initialize()
  for (let index = 0; index < 7; index += 1) {
    await store.append(record(`r-${String(index)}`, now + index, {
      requestBody: { raw: 'x'.repeat(300), format: 'text', bytes: 300, truncated: false },
    }))
  }
  const listed = await store.list({ limit: 20 })
  assert.deepEqual(listed.requests.map(item => item.id), ['r-6', 'r-5', 'r-4'])
  assert.ok(Buffer.byteLength(await readFile(path)) <= 2_400)
})

test('filters list results by session and clears the store', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { store } = fixture(now)
  await store.initialize()
  await store.append(record('a', now, { sessionId: 'session-a' }))
  await store.append(record('b', now + 1, { sessionId: 'session-b' }))
  assert.deepEqual((await store.list({ sessionId: 'session-a', limit: 20 })).requests.map(item => item.id), ['a'])
  await store.clear()
  assert.deepEqual(await store.list({ limit: 20 }), { requests: [], hasMore: false })
})

test('appends below the limits without replacing the JSONL file', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { path, store } = fixture(now)
  await store.initialize()
  const initial = await stat(path)
  await store.append(record('first', now))
  const afterFirst = await stat(path)
  await store.append(record('second', now + 1))
  const afterSecond = await stat(path)

  assert.equal(afterFirst.ino, initial.ino)
  assert.equal(afterSecond.ino, initial.ino)
  assert.equal((await readFile(path, 'utf8')).trim().split('\n').length, 2)
})

test('compacts expired data when the retention clock advances without a new append', async () => {
  let now = Date.UTC(2026, 7, 31, 12)
  const directory = join(tmpdir(), `dsh-trace-${randomUUID()}`)
  const path = join(directory, 'requests.jsonl')
  const store = new TraceJsonlStore({
    path,
    retentionMs: 3 * 24 * 60 * 60 * 1000,
    maxRecords: 100,
    maxStorageBytes: 1024 * 1024,
    now: () => now,
  })
  await store.initialize()
  await store.append(record('old', now))
  now += 4 * 24 * 60 * 60 * 1000

  assert.deepEqual(await store.list({ limit: 20 }), { requests: [], hasMore: false })
  assert.equal(await readFile(path, 'utf8'), '')
})

test('paginates records sharing one timestamp with a stable timestamp-and-id cursor', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { store } = fixture(now)
  await store.initialize()
  await store.append(record('a', now))
  await store.append(record('c', now))
  await store.append(record('b', now))

  const first = await store.list({ limit: 2 })
  assert.deepEqual(first.requests.map(item => item.id), ['c', 'b'])
  assert.equal(first.hasMore, true)
  const second = await store.list({ limit: 2, before: { startedAt: now, id: 'b' } })
  assert.deepEqual(second.requests.map(item => item.id), ['a'])
  assert.equal(second.hasMore, false)
})

test('applies live retention changes and keeps indexed detail reads correct after compaction', async () => {
  const now = Date.UTC(2026, 7, 31, 12)
  const { store } = fixture(now)
  await store.initialize()
  await store.append(record('expired-by-update', now - 2 * 60 * 60 * 1000))
  await store.append(record('kept-by-update', now - 30 * 60 * 1000))

  assert.equal((await store.get('expired-by-update'))?.id, 'expired-by-update')
  await store.setRetentionMs(60 * 60 * 1000)

  assert.equal(await store.get('expired-by-update'), undefined)
  assert.equal((await store.get('kept-by-update'))?.id, 'kept-by-update')
  assert.deepEqual((await store.list({ limit: 20 })).requests.map(item => item.id), ['kept-by-update'])
})

test('rejects invalid live retention values', async () => {
  const { store } = fixture(Date.UTC(2026, 7, 31, 12))
  await store.initialize()
  await assert.rejects(store.setRetentionMs(0), /positive safe integer/)
})
