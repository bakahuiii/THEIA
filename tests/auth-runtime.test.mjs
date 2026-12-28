import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { createAuthRuntime } from '../electron/auth-runtime.mjs'

function deferred() {
  let resolve
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function createFinishRuntime({ authActors, authPendingSources, getUnifiedAuthVerification, requestUnifiedAuthVerification }) {
  return createAuthRuntime({
    authActorManager: {
      isCurrent: () => true,
      open: async () => [{ source: 'theol', authenticated: true, lifecycle: Promise.resolve() }],
    },
    authActors,
    authPendingSources,
    authRecovery: {
      jwglxt: { failures: 0, lastAt: 0 },
      theol: { failures: 0, lastAt: 0 },
    },
    authSources: ['jwglxt', 'theol'],
    silentAuthSyncDomains: {},
    credentialAttempts: new Map(),
    pendingSourceOpens: [],
    verifiedSessions: {},
    getAuthEpoch: () => 1,
    getSyncService: () => {},
    getSyncOrchestrator: () => ({
      scheduleAcademicStaticPrefetch: () => {},
      scheduleTheolCourseDetailsPrefetch: () => {},
    }),
    getUnifiedAuthVerification,
    requestUnifiedAuthVerification,
    broadcastAuthStatus: async () => {},
  })
}

function actor(source, authenticated) {
  return {
    source,
    epoch: 1,
    authenticated,
    userInitiated: true,
    invalidated: false,
    skipSync: true,
    credentialTimers: new Set(),
    resolveOpened: () => {},
    resumeAssignments: null,
  }
}

test('failed final campus actor waits for a unified verification started by a prior success', async () => {
  const authActors = new Map()
  const authPendingSources = new Set(['jwglxt', 'theol'])
  const verification = deferred()
  let verificationState = null
  let verificationRequests = 0
  const runtime = createFinishRuntime({
    authActors,
    authPendingSources,
    getUnifiedAuthVerification: () => verificationState,
    requestUnifiedAuthVerification: () => {
      verificationRequests += 1
      verificationState = { epoch: 1, settled: false, promise: verification.promise }
      return verification.promise
    },
  })
  const successfulActor = actor('jwglxt', true)
  const failedActor = actor('theol', false)
  authActors.set(successfulActor.source, successfulActor)
  authActors.set(failedActor.source, failedActor)

  await runtime.finishAuthActor(successfulActor)
  assert.equal(verificationRequests, 1)

  let finished = false
  const failedFinish = runtime.finishAuthActor(failedActor).then(() => { finished = true })
  await Promise.resolve()
  assert.equal(finished, false)

  verification.resolve({})
  await failedFinish
  assert.equal(finished, true)
})

test('a failed campus login does not start unified verification by itself', async () => {
  let verificationRequests = 0
  const runtime = createFinishRuntime({
    authActors: new Map([['jwglxt', actor('jwglxt', false)]]),
    authPendingSources: new Set(['jwglxt']),
    getUnifiedAuthVerification: () => null,
    requestUnifiedAuthVerification: () => {
      verificationRequests += 1
      return Promise.resolve(null)
    },
  })

  await runtime.finishAuthActor(actor('jwglxt', false))
  assert.equal(verificationRequests, 0)
})

test('THEOL read recovery clears a stale verification and waits for the login actor', async () => {
  const verifiedSessions = { theol: { cookieValue: 'stale' } }
  const statuses = [
    { connected: false, authRequired: true, url: 'https://course.buct.edu.cn/meol/personal.do' },
    { connected: true, url: 'https://course.buct.edu.cn/meol/personal.do' },
  ]
  const loginRequests = []
  const remembered = []
  const freshStatusOptions = []
  const invalidatedSources = []
  const openedActor = { source: 'theol', authenticated: true, lifecycle: Promise.resolve() }
  const runtime = createAuthRuntime({
    authActorManager: {
      isCurrent: () => true,
      open: async (options) => {
        loginRequests.push(options)
        return [openedActor]
      },
    },
    authActors: new Map(),
    authPendingSources: new Set(),
    authRecovery: { jwglxt: {}, theol: {} },
    authSources: ['jwglxt', 'theol'],
    silentAuthSyncDomains: {},
    credentialAttempts: new Map(),
    pendingSourceOpens: [],
    verifiedSessions,
    getAuthEpoch: () => 1,
    getSyncService: () => ({}),
    getSyncOrchestrator: () => ({}),
    getCredentialVault: () => ({ status: async () => ({ saved: true }) }),
    getSchoolProxyReady: () => Promise.resolve(),
    freshSourceStatus: async (_source, options) => {
      freshStatusOptions.push(options)
      return statuses.shift()
    },
    invalidateSourceStatus: (source) => { invalidatedSources.push(source) },
    rememberVerifiedSession: async (source, url, epoch) => remembered.push({ source, url, epoch }),
    loginTargetDetails: () => ({ url: 'https://course.buct.edu.cn/meol/homepage/common/sso_login.jsp' }),
    assertAuthEpoch: () => {},
    broadcastAuthStatus: async () => {},
    writeDiagnostic: () => {},
  })

  const result = await runtime.recoverTheolReadSession(1)
  assert.equal(result.connected, true)
  assert.equal(verifiedSessions.theol, null)
  assert.deepEqual(loginRequests, [{
    background: true,
    requestedSources: ['theol'],
    expectedEpoch: 1,
    userInitiated: false,
    requireBrowser: true,
    skipSync: true,
  }])
  assert.deepEqual(remembered, [{
    source: 'theol',
    url: 'https://course.buct.edu.cn/meol/personal.do',
    epoch: 1,
  }])
  assert.deepEqual(freshStatusOptions, [undefined, undefined])
  assert.deepEqual(invalidatedSources, ['theol', 'theol'])
})

test('a THEOL cooldown does not open another authentication window', async () => {
  const current = actor('theol', false)
  let opened = false
  current.resolveOpened = () => { opened = true }
  const events = []
  const runtime = createAuthRuntime({
    authActorManager: { isCurrent: () => true },
    authActors: new Map([['theol', current]]),
    getAuthEpoch: () => 1,
    getSyncService: () => ({
      pauseAssignmentScan: () => () => {},
      waitForAssignmentScan: async () => {},
      runTheolExclusive: (work) => work(),
      theol: { status: async () => ({ connected: false, rateLimited: true, retryAfterMs: 300_000 }) },
    }),
    verifiedStatus: async () => null,
    loginTargetDetails: () => assert.fail('must not open CAS during cooldown'),
    writeDiagnostic: (event) => events.push(event),
  })
  await runtime.runAuthActor(current)
  assert.equal(opened, true)
  assert.equal(current.authenticated, false)
  assert.equal(current.rateLimited, true)
  assert.deepEqual(events, ['auth.source_cooling_down'])
})

test('background authentication becomes visible after its bounded silent attempt', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.visible = false
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.id = 1
      this.webContents.mainFrame = { framesInSubtree: [] }
    }

    isDestroyed() { return this.destroyed }
    show() { this.visible = true }
    focus() {}
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
  }

  for (const background of [false, true]) {
    const authActors = new Map()
    const windows = []
    const diagnostics = []
    const runtime = createAuthRuntime({
      BrowserWindow: class extends FakeWindow {
        constructor(options) {
          super(options)
          windows.push(this)
        }
      },
      authActorManager: {
        isCurrent: (current, window) => authActors.get(current.source) === current
          && (!window || (current.window === window && !window.isDestroyed())),
      },
      authActors,
      authPendingSources: new Set(['jwglxt']),
      authRecovery: { jwglxt: { failures: 0, lastAt: 0 }, theol: { failures: 0, lastAt: 0 } },
      authSources: ['jwglxt', 'theol'],
      silentAuthSyncDomains: {},
      credentialAttempts: new Map(),
      pendingSourceOpens: [],
      verifiedSessions: {},
      getAuthEpoch: () => 1,
      getSyncService: () => ({ jwglxt: { status: async () => ({ connected: false }) } }),
      verifiedStatus: async () => null,
      loginTargetDetails: () => ({ title: '教务系统', url: 'https://jwglxt.buct.edu.cn/jwglxt/xtgl/index_initMenu.html' }),
      sourceWindowOptions: (options) => options,
      guardSourceWindow: () => {},
      loadSourceWindowUrl: async (window) => { queueMicrotask(() => window.emit('ready-to-show')) },
      closeWindowAndWait: async (window) => window.close(),
      diagnosticUrl: (value) => String(value || ''),
      diagnosticError: (error) => String(error?.message || error),
      writeDiagnostic: (event) => diagnostics.push(event),
    })
    let resolveClosed
    const authActor = {
      source: 'jwglxt',
      background,
      epoch: 1,
      invalidated: false,
      credentialTimers: new Set(),
      closed: new Promise((resolve) => { resolveClosed = resolve }),
      resolveOpened: () => {},
      resolveClosed: () => resolveClosed(),
    }
    authActors.set(authActor.source, authActor)

    const running = runtime.runAuthActor(authActor)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(windows.length, 1)
    assert.equal(windows[0].options.show, false)
    assert.equal(windows[0].visible, !background)

    if (background) {
      context.mock.timers.tick(20_000)
      assert.equal(windows[0].visible, true)
      assert.equal(diagnostics.includes('auth.window_background_fallback_shown'), true)
    }

    context.mock.timers.tick(180_000)
    assert.equal(windows[0].destroyed, false)

    windows[0].close()
    await running
    runtime.clearAuthActorTimers(authActor)
  }
})

test('a failed credential fill releases its in-flight lock so the next page probe can retry', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const authActors = new Map()
  const credentialAttempts = new Map()
  const pageDocument = {
    cookie: '',
    getElementById: () => null,
  }
  const pageWindow = { document: pageDocument }
  pageWindow.parent = new Proxy({}, {
    get() { throw new Error('cross-origin parent access denied') },
  })
  pageDocument.defaultView = {
    HTMLInputElement: class HTMLInputElement {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    Event: class PageEvent {},
  }
  const createInput = (type, name) => ({
    type,
    name,
    id: '',
    autocomplete: '',
    placeholder: '',
    ownerDocument: pageDocument,
    value: '',
    getClientRects: () => [{}],
    dispatchEvent: () => {},
  })
  const usernameInput = createInput('text', 'username')
  const passwordInput = createInput('password', 'password')
  let submitClicks = 0
  const submitButton = {
    ownerDocument: pageDocument,
    getClientRects: () => [{}],
    click: () => { submitClicks += 1 },
  }
  pageDocument.querySelectorAll = (selector) => {
    if (selector === 'button, a, [role="button"], [data-login-type], [title], [aria-label]') return []
    if (selector === 'iframe') return [{ contentDocument: { querySelectorAll: true } }]
    if (selector === 'input:not([type="hidden"])') return { 0: usernameInput, 1: passwordInput, length: 2 }
    if (selector.startsWith('button.btn-submit')) return [submitButton]
    return []
  }
  const authFrame = {
    url: 'https://jwglxt.buct.edu.cn/jwglxt/xtgl/index_initMenu.html',
    fillCalls: 0,
    async executeJavaScript(script) {
      if (String(script).startsWith('(({ username, password }) =>')) {
        this.fillCalls += 1
        if (this.fillCalls === 1) throw new Error('temporary page DOM failure')
        return runInNewContext(script, {
          window: pageWindow,
          document: pageDocument,
          setTimeout: (callback) => callback(),
        })
      }
      return '<div>统一身份认证</div>'
    },
  }
  const windows = []
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.id = 83
      this.webContents.mainFrame = { framesInSubtree: [authFrame] }
      windows.push(this)
    }

    isDestroyed() { return this.destroyed }
    show() {}
    focus() {}
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
  }

  const runtime = createAuthRuntime({
    BrowserWindow: FakeWindow,
    authActorManager: {
      isCurrent: (current, window) => authActors.get(current.source) === current
        && (!window || (current.window === window && !window.isDestroyed())),
    },
    authActors,
    authPendingSources: new Set(['jwglxt']),
    authRecovery: { jwglxt: { failures: 0, lastAt: 0 }, theol: { failures: 0, lastAt: 0 } },
    authSources: ['jwglxt', 'theol'],
    silentAuthSyncDomains: {},
    credentialAttempts,
    pendingSourceOpens: [],
    verifiedSessions: {},
    getAuthEpoch: () => 1,
    getSyncService: () => ({ jwglxt: { status: async () => ({ connected: false }) } }),
    getCredentialVault: () => ({ readCredentials: async () => ({ username: 'sample-user', password: 'sample-pass', updatedAt: 'test' }) }),
    verifiedStatus: async () => null,
    loginTargetDetails: () => ({ title: '教务系统', url: authFrame.url }),
    sourceWindowOptions: (options) => options,
    guardSourceWindow: () => {},
    loadSourceWindowUrl: async () => {},
    diagnosticUrl: (value) => String(value || ''),
    diagnosticError: (error) => String(error?.message || error),
    writeDiagnostic: () => {},
  })
  let resolveClosed
  const authActor = {
    source: 'jwglxt',
    background: false,
    epoch: 1,
    invalidated: false,
    credentialTimers: new Set(),
    closed: new Promise((resolve) => { resolveClosed = resolve }),
    resolveOpened: () => {},
    resolveClosed: () => resolveClosed(),
  }
  authActors.set(authActor.source, authActor)

  const running = runtime.runAuthActor(authActor)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(windows.length, 1)

  context.mock.timers.tick(0)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(authFrame.fillCalls, 1)
  assert.equal(credentialAttempts.has(windows[0].webContents.id), false)

  context.mock.timers.tick(300)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(authFrame.fillCalls, 2)
  assert.equal(submitClicks, 1)
  assert.equal(usernameInput.value, 'sample-user')
  assert.equal(passwordInput.value, 'sample-pass')
  assert.equal(authActor.credentialSubmitCount, 1)
  assert.equal(credentialAttempts.get(windows[0].webContents.id)?.inFlight, false)

  windows[0].close()
  await running
  runtime.clearAuthActorTimers(authActor)
})
