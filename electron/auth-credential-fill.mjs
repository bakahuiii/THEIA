/**
 * Collects a selector's results from a browser page without allowing a frame
 * that is navigating or exposing a non-standard collection to abort the scan.
 */
export function queryAuthPageElements(root, selector) {
  try {
    const querySelectorAll = root?.querySelectorAll
    if (typeof querySelectorAll !== 'function') return []
    const result = querySelectorAll.call(root, selector)
    return result == null ? [] : Array.from(result)
  } catch {
    return []
  }
}

export const AUTH_PAGE_QUERY_ELEMENTS_SCRIPT = '(' + queryAuthPageElements.toString() + ')'
