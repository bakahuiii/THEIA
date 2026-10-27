import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  installTheolRateLimitDialogHandler,
  shouldDismissTheolRateLimitDialog,
} from '../electron/source-dialog-runtime.mjs'

test('THEOL rate-limit javascript alerts are recognized without consuming other dialogs', () => {
  assert.equal(shouldDismissTheolRateLimitDialog({
    source: 'theol', type: 'alert', message: '你的访问过于频繁,请稍后再试!',
  }), true)
  assert.equal(shouldDismissTheolRateLimitDialog({
    source: 'theol', type: 'confirm', message: '你的访问过于频繁,请稍后再试!',
  }), false)
  assert.equal(shouldDismissTheolRateLimitDialog({
    source: 'jwglxt', type: 'alert', message: '你的访问过于频繁,请稍后再试!',
  }), false)
  assert.equal(shouldDismissTheolRateLimitDialog({
    source: 'theol', type: 'alert', message: '请确认离开当前页面',
  }), false)
})

test('THEOL rate-limit alert is dismissed and safely diagnosed', async () => {
  const debuggerApi = new EventEmitter()
  debuggerApi.attached = false
  debuggerApi.commands = []
  debuggerApi.attach = () => { debuggerApi.attached = true }
  debuggerApi.isAttached = () => debuggerApi.attached
  debuggerApi.sendCommand = async (method, params) => {
    debuggerApi.commands.push({ method, params })
  }
  const diagnostics = []
  const webContents = { debugger: debuggerApi, getURL: () => 'https://course.buct.edu.cn/meol/personal.do' }

  assert.equal(installTheolRateLimitDialogHandler(webContents, {
    sourceFromUrl: (url) => new URL(url).hostname === 'course.buct.edu.cn' ? 'theol' : null,
    diagnosticUrl: (url) => new URL(url).origin,
    writeDiagnostic: async (event, fields) => diagnostics.push({ event, fields }),
  }), true)
  debuggerApi.emit('message', {}, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: '你的访问过于频繁,请稍后再试!',
    url: webContents.getURL(),
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(debuggerApi.commands, [
    { method: 'Page.enable', params: undefined },
    { method: 'Page.handleJavaScriptDialog', params: { accept: false } },
  ])
  assert.ok(diagnostics.some(({ event }) => event === 'theol.rate_limit_dialog_dismissed'))
  assert.ok(diagnostics.every(({ fields }) => !JSON.stringify(fields).includes('cookie')))
})

test('THEOL dialog handler does not take over a debugger already used by DevTools', () => {
  let attached = false
  const debuggerApi = {
    attach() { attached = true },
    isAttached: () => true,
    on() {},
    sendCommand: async () => {},
  }
  assert.equal(installTheolRateLimitDialogHandler({ debugger: debuggerApi }), false)
  assert.equal(attached, false)
})
