import test from 'node:test'
import assert from 'node:assert/strict'
import { JwglxtAdapter } from '../core/adapters/jwglxt.mjs'
import { AcademicApiClient, AcademicApiError } from '../core/academic-api-client.mjs'
import { AuthRequiredError, SourceRequestError } from '../core/source-client.mjs'
import { mergeTermCollection } from '../core/sync-merge.mjs'

const home = '<input id="xh" value="2026TEST"><input id="xnm" value="2026"><input id="xqm" value="3">'
const index = '<form id="ajaxForm"><input name="xnm" value="2026"><input name="xqm" value="3"></form>'
const missing = new SourceRequestError('removed endpoint', { status: 404 })
const previous = [{ id: 'old', title: 'Previous term', termId: '2026-12' }]

async function readSelectedCourses({ legacy = missing, chosen } = {}) {
  const calls = []
  const diagnostics = []
  const adapter = new JwglxtAdapter({
    async page(url) { return { url, text: url.includes('/xtgl/') ? home : index } },
    async form(url, values, { referer }) {
      calls.push({ url, values, referer })
      if (url.includes('xsxxwh_cxXsxkxx')) throw legacy
      return chosen(values)
    },
  }, { onDiagnostic: (event, fields) => diagnostics.push({ event, fields }) })
  let published
  adapter.onDomainResult = async ({ outcome }) => { published = outcome }
  const result = await adapter.sync({ domains: ['selected-courses'] })
  const outcome = result.domainOutcomes['selected-courses']
  assert.deepEqual(published, outcome)
  return { result, calls, diagnostics, outcome, merged: mergeTermCollection(previous, result.selectedCourses, outcome) }
}

test('selected courses switch once on 404 and query each term through the read-only list', async () => {
  const { result, calls, diagnostics, outcome } = await readSelectedCourses({
    chosen: ({ xkxnm, xkxqm }) => xkxqm === '16' ? '[]' : JSON.stringify([
      { xkxnm, xkxqm, kcmc: 'Physics', kch: 'PHY14000G', jxb_id: 'group-' + xkxqm },
    ]),
  })
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.slice(1).map(({ values }) => values), ['3', '12', '16'].map((xkxqm) => ({ xkxnm: '2026', xkxqm })))
  assert.ok(calls.slice(1).every(({ url, referer }) => url.includes('cxZzxkYzbChoosedDisplay') && referer.includes('cxZzxkYzbIndex')))
  assert.deepEqual(diagnostics, [{ event: 'jwglxt.selected_courses_fallback', fields: { status: 404 } }])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.selectedCourses.map((row) => row.termId), ['2026-3', '2026-12'])
  assert.ok(result.selectedCourses.every((row) => row.sourceUrl === calls[1].url))
  assert.equal(outcome.completeness, 'complete')
  assert.deepEqual(new Set(outcome.successfulTermIds), new Set(['2026-3', '2026-12', '2026-16']))
})

test('an empty, malformed or mismatched alternate list cannot clear the previous selection', async () => {
  for (const response of [
    '[]', '{"items":[]}', 'not a list', '[{"kch":"PHY14000G"}]',
    '[{"kcmc":"Physics","xnm":"2025","xqm":"3"}]',
    '[{"kcmc":"Physics","xkxnm":"2026","xkxqm":"12"}]',
    '[{"kcmc":"Physics"},{}]',
  ]) {
    const { result, outcome, merged } = await readSelectedCourses({ chosen: () => response })
    assert.equal(outcome.succeeded, false, response)
    assert.equal(result.selectedCourses, undefined)
    assert.equal(result.errors.length, 1)
    assert.equal(merged, previous)
    assert.deepEqual(new Set(outcome.failedTermIds), new Set(['2026-3', '2026-12', '2026-16']))
  }
})

test('chosen-list rows may label the matching term with the standard course-term fields', async () => {
  const { result, outcome } = await readSelectedCourses({
    chosen: () => '[{"xnm":"2026","xqm":"3","kcmc":"Physics","kch":"PHY14000G"}]',
  })
  assert.equal(result.selectedCourses[0].termId, '2026-3')
  assert.equal(result.selectedCourses[0].title, 'Physics')
  assert.equal(outcome.succeeded, true)
})

test('a failure during fallback stops the scan and retains uncovered semesters', async () => {
  const { result, calls, outcome, merged } = await readSelectedCourses({
    chosen: ({ xkxqm }) => {
      if (xkxqm === '3') return '[{"xkxnm":"2026","xkxqm":"3","kcmc":"Physics"}]'
      throw new SourceRequestError('slow down', { status: 429 })
    },
  })
  assert.equal(calls.length, 3)
  assert.deepEqual(result.errors, ['slow down'])
  assert.equal(outcome.completeness, 'partial')
  assert.deepEqual(outcome.successfulTermIds, ['2026-3'])
  assert.deepEqual(outcome.failedTermIds, ['2026-12', '2026-16'])
  assert.deepEqual(merged.map((row) => row.title), ['Previous term', 'Physics'])
})

test('authentication, permission and cooldown failures do not switch selection endpoints', async () => {
  for (const legacy of [
    new AuthRequiredError('selected courses'), new AcademicApiError(1006, 'expired'),
    ...[401, 403, 429, 503].map((status) => new SourceRequestError('unavailable', { status })),
  ]) {
    const { calls, diagnostics, outcome, merged } = await readSelectedCourses({ legacy })
    assert.equal(calls.length, 1)
    assert.deepEqual(diagnostics, [])
    assert.equal(outcome.succeeded, false)
    assert.equal(merged, previous)
  }
})

test('direct academic API preserves HTTP status for the same read-only fallback', async () => {
  const client = new AcademicApiClient({ fetchImpl: async () => new Response('', { status: 404 }) })
  await assert.rejects(client.form('https://jwglxt.buct.edu.cn/jwglxt/xsxxxggl/xsxxwh_cxXsxkxx.html', {}), {
    name: 'AcademicApiError', code: 999, status: 404,
  })
})
