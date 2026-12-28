import test from 'node:test'
import assert from 'node:assert/strict'
import { TheolAdapter } from '../core/adapters/theol.mjs'
import { normalizeState } from '../core/schema.mjs'
import { SourceRequestError } from '../core/source-client.mjs'
import { SyncService } from '../core/sync-service.mjs'
import { createAuthStatusRuntime } from '../electron/auth-status-runtime.mjs'
import { createSyncOrchestrator } from '../electron/sync-orchestrator.mjs'

const home = '<a href="/meol/homepage/course/course_index.jsp?courseId=101">Sample course</a><a href="/meol/notice/view.jsp?id=1">通知内容</a>'

function authHarness({ failFirstAcademic = false, rateLimited = false } = {}) {
  let snapshot = normalizeState({})
  const store = {
    snapshot: () => snapshot,
    async update(update) {
      snapshot = update(snapshot)
      return snapshot
    },
  }
  const calls = { academic: 0, theol: 0 }
  const jwglxt = {
    async status() {
      calls.academic += 1
      return { connected: !failFirstAcademic || calls.academic > 1 }
    },
    async sync() {
      return {
        profile: { name: 'Student' }, terms: [], courses: [], schedule: [], grades: [], exams: [],
        selectedCourses: [], academicProgress: { categories: [] }, notices: [], source: { connected: true },
      }
    },
  }
  const theol = new TheolAdapter({
    async page(url) {
      calls.theol += 1
      if (rateLimited) throw new SourceRequestError('slow down', { status: 429, retryAfterMs: 300_000 })
      return { url, text: home }
    },
  })
  const service = new SyncService({ store, jwglxt, theol })
  service.disableAssignmentScan()
  const verifiedSessions = {}
  const orchestrator = createSyncOrchestrator({ store, syncService: service, verifiedSessions })
  let verification = null
  const runtime = createAuthStatusRuntime({
    verifiedSessions, statusChecks: {}, forceSourceStatusChecks: new Set(), authPendingSources: new Set(),
    getStore: () => store, getSyncService: () => service, getSyncOrchestrator: () => orchestrator,
    getSchoolSession: () => ({ cookies: { get: async () => [] } }),
    getSchoolProxyReady: async () => {}, getAuthEpoch: () => 1, isExplicitlyLoggedOut: () => false,
    getMainWindow: () => null, getSourceSessionUrl: () => '', assertAuthEpoch: () => {},
    getUnifiedAuthVerification: () => verification, setUnifiedAuthVerification: (value) => { verification = value },
    diagnosticError: (error) => error.message, writeDiagnostic: () => {},
  })
  return { calls, runtime, store, orchestrator, service }
}

test('manual CAS verification and the first foreground sync share a single THEOL home read', async () => {
  const { calls, runtime, store, orchestrator, service } = authHarness({ failFirstAcademic: true })
  const status = await runtime.requestUnifiedAuthVerification({ sync: true })
  assert.equal(status.jwglxt.connected, true)
  assert.equal(status.theol.connected, true)
  assert.deepEqual(calls, { academic: 2, theol: 1 })
  assert.deepEqual(Object.keys(status.theol).sort(), ['authPending', 'checkedAt', 'connected', 'url'])
  assert.ok(store.snapshot().courses.some((course) => course.title === 'Sample course'))
  assert.ok(store.snapshot().notices.some((notice) => notice.title === '通知内容'))
  await orchestrator.syncForegroundCampusData()
  assert.equal(calls.theol, 2)
  service.stop()
  orchestrator.shutdown()
})

test('a rate-limited THEOL check is not retried or reported as expired authentication', async () => {
  const { calls, runtime, orchestrator, service } = authHarness({ rateLimited: true })
  const status = await runtime.requestUnifiedAuthVerification()
  assert.equal(status.jwglxt.connected, true)
  assert.equal(status.theol.connected, false)
  assert.equal(status.theol.authRequired, false)
  assert.equal(status.theol.rateLimited, true)
  assert.equal(status.theol.retryAfterMs, 300_000)
  assert.deepEqual(calls, { academic: 1, theol: 1 })
  service.stop()
  orchestrator.shutdown()
})

test('post-auth sync skips THEOL when its status probe already returned a cooldown', async () => {
  const { calls, runtime, orchestrator, service } = authHarness({ rateLimited: true })
  const status = await runtime.requestUnifiedAuthVerification({ sync: true })
  assert.equal(status.jwglxt.connected, true)
  assert.equal(status.theol.rateLimited, true)
  assert.deepEqual(calls, { academic: 1, theol: 1 })
  service.stop()
  orchestrator.shutdown()
})

test('THEOL only reuses an original, recent verification once and respects a new cooldown', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-28T00:00:00Z') })
  let reads = 0
  let blocked = false
  const adapter = new TheolAdapter({
    async page(url) { reads += 1; return { url, text: home } },
    assertRateLimitClear() {
      if (blocked) throw new SourceRequestError('paused', { code: 'ERATELIMIT' })
    },
  })
  const first = await adapter.status()
  await adapter.sync({ verifiedTheolStatus: first })
  assert.equal(reads, 1)
  await adapter.sync({ verifiedTheolStatus: first })
  assert.equal(reads, 2)
  const second = await adapter.status()
  await adapter.sync({ verifiedTheolStatus: { ...second } })
  assert.equal(reads, 4)
  const stale = await adapter.status()
  context.mock.timers.tick(10_001)
  await adapter.sync({ verifiedTheolStatus: stale })
  assert.equal(reads, 6)
  const recent = await adapter.status()
  blocked = true
  await assert.rejects(adapter.sync({ verifiedTheolStatus: recent }), { code: 'ERATELIMIT' })
  assert.equal(reads, 7)
})

test('sync service keeps verified THEOL status alongside current-term course-scope options', async () => {
  let snapshot = normalizeState({
    schedule: [{ id: 'meeting-1', termId: '2026-3', courseName: 'Sample course' }],
  })
  const store = {
    snapshot: () => snapshot,
    async update(update) {
      snapshot = update(snapshot)
      return snapshot
    },
  }
  let receivedOptions
  const service = new SyncService({
    store,
    jwglxt: {},
    theol: {
      async sync(options) {
        receivedOptions = options
        return { courses: [], notices: [], source: { connected: true } }
      },
    },
  })
  service.disableAssignmentScan()
  const verifiedTheolStatus = { connected: true, checkedAt: new Date().toISOString(), url: 'https://course.buct.edu.cn/meol/personal.do' }

  await service.syncNow({
    sources: ['theol'], domains: ['courses', 'notices'], foreground: true, verifiedTheolStatus,
  })

  assert.strictEqual(receivedOptions.verifiedTheolStatus, verifiedTheolStatus)
  assert.deepEqual(receivedOptions.currentTermCourseTitles, ['Sample course'])
  service.stop()
})
