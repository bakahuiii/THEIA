import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import {
  AUTH_PAGE_QUERY_ELEMENTS_SCRIPT,
  queryAuthPageElements,
} from '../electron/auth-credential-fill.mjs'

test('auth form scanning accepts array-like collections and skips unstable iframe documents', () => {
  const inputA = { id: 'username' }
  const inputB = { id: 'password' }
  const arrayLikeInputs = { 0: inputA, 1: inputB, length: 2 }
  const root = {
    querySelectorAll(selector) {
      assert.equal(selector, 'input')
      return arrayLikeInputs
    },
  }
  const unavailableFrameDocument = {}
  const navigatingFrameDocument = {
    querySelectorAll() {
      throw new Error('frame navigated during inspection')
    },
  }
  const injectedQueryElements = runInNewContext(AUTH_PAGE_QUERY_ELEMENTS_SCRIPT)

  for (const queryElements of [queryAuthPageElements, injectedQueryElements]) {
    const elements = queryElements(root, 'input')
    assert.equal(elements.length, 2)
    assert.equal(elements[0], inputA)
    assert.equal(elements[1], inputB)
    assert.equal(queryElements(unavailableFrameDocument, 'input').length, 0)
    assert.equal(queryElements(navigatingFrameDocument, 'input').length, 0)
  }
})

test('auth form scanning treats null and non-function selectors as empty results', () => {
  assert.deepEqual(queryAuthPageElements(null, 'input'), [])
  assert.deepEqual(queryAuthPageElements({ querySelectorAll: true }, 'input'), [])
  assert.deepEqual(queryAuthPageElements({ querySelectorAll: () => null }, 'input'), [])
})
