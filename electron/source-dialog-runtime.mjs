import { htmlLooksLikeRateLimit } from '../core/util.mjs'

export function shouldDismissTheolRateLimitDialog({ source, type, message } = {}) {
  return source === 'theol'
    && type === 'alert'
    && htmlLooksLikeRateLimit(String(message || '').slice(0, 1_000))
}

export function installTheolRateLimitDialogHandler(webContents, {
  sourceFromUrl = () => null,
  diagnosticUrl = (url) => url,
  writeDiagnostic = async () => {},
  diagnosticError = (error) => String(error?.message || error),
} = {}) {
  const debuggerApi = webContents?.debugger
  if (!debuggerApi || debuggerApi.isAttached()) return false

  try {
    debuggerApi.attach('1.3')
  } catch (error) {
    void writeDiagnostic('source.javascript_dialog_handler_unavailable', {
      error: diagnosticError(error),
    })
    return false
  }

  let handlingDialog = false
  debuggerApi.on('message', (_event, method, params = {}) => {
    if (method !== 'Page.javascriptDialogOpening' || handlingDialog) return
    const source = sourceFromUrl(params.url || webContents.getURL())
    if (!shouldDismissTheolRateLimitDialog({ source, type: params.type, message: params.message })) return

    handlingDialog = true
    const message = String(params.message || '').slice(0, 180)
    void writeDiagnostic('theol.rate_limit_dialog_dismissed', {
      url: diagnosticUrl(params.url || webContents.getURL()),
      message,
    })
    void debuggerApi.sendCommand('Page.handleJavaScriptDialog', { accept: false })
      .catch((error) => writeDiagnostic('source.javascript_dialog_dismiss_failed', {
        error: diagnosticError(error),
      }))
      .finally(() => { handlingDialog = false })
  })

  void debuggerApi.sendCommand('Page.enable').catch((error) => {
    void writeDiagnostic('source.javascript_dialog_handler_unavailable', {
      error: diagnosticError(error),
    })
  })
  return true
}
