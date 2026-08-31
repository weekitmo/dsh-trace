import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { handleTraceRpc } from '../src/trace/rpc.ts'
import { TraceJsonlStore } from '../src/trace/store.ts'
import { record } from './helpers.ts'

async function fixture() {
  const now = Date.UTC(2026, 7, 31, 12)
  const store = new TraceJsonlStore({
    path: join(tmpdir(), `dsh-trace-${randomUUID()}`, 'requests.jsonl'),
    retentionMs: 3 * 24 * 60 * 60 * 1000,
    maxRecords: 100,
    maxStorageBytes: 1024 * 1024,
    now: () => now,
  })
  await store.initialize()
  await store.append(record('request-a', now))
  return store
}

test('validates list payloads and returns summaries rather than full bodies', async () => {
  const store = await fixture()
  assert.equal((await handleTraceRpc(store, 'requests.list', { limit: 0 })).ok, false)
  assert.equal((await handleTraceRpc(store, 'requests.list', { before: 123, limit: 20 })).ok, false)
  const answer = await handleTraceRpc(store, 'requests.list', { sessionId: 'session-a', limit: 20 })
  assert.equal(answer.ok, true)
  if (!answer.ok) return
  const value = answer.value as { requests: Array<Record<string, unknown>> }
  assert.equal(value.requests.length, 1)
  assert.equal('requestBody' in (value.requests[0] ?? {}), false)
})

test('gets details, reports missing records, and requires clear confirmation', async () => {
  const store = await fixture()
  assert.equal((await handleTraceRpc(store, 'requests.get', { id: 'request-a' })).ok, true)
  assert.equal((await handleTraceRpc(store, 'requests.get', { id: 'missing' })).ok, false)
  assert.equal((await handleTraceRpc(store, 'requests.clear', {})).ok, false)
  assert.deepEqual(await handleTraceRpc(store, 'requests.clear', { confirm: true }), {
    ok: true,
    value: { cleared: true },
  })
})
