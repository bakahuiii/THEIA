import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCampusDataChangeTracker,
  describeCampusDataChanges,
  mergeCampusDataChangeMessages,
} from '../src/hooks/campus-data-changes.mjs'

const snapshot = (overrides = {}) => ({
  updatedAt: '2026-12-28T00:00:00.000Z',
  grades: [],
  exams: [],
  notices: [],
  assignments: [],
  ...overrides,
})

test('initial snapshots are quiet and unchanged snapshots do not repeat notifications', () => {
  const tracker = createCampusDataChangeTracker()
  const initial = snapshot({ grades: [{ id: 'grade-1', courseName: '物理', score: '90' }] })
  assert.equal(tracker.observe(initial), null)
  assert.equal(tracker.observe(snapshot({ grades: initial.grades })), null)
  assert.equal(describeCampusDataChanges(null, initial), null)
})

test('new grades, exams, notices and assignments are summarized in the live update message', () => {
  const message = describeCampusDataChanges(snapshot(), snapshot({
    grades: [{ id: 'grade-1', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', score: '91' }],
    exams: [{ id: 'exam-1', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', examTime: '2027-01-08 09:00' }],
    notices: [{ id: 'notice-1', title: '补考安排' }],
    assignments: [{ id: 'task-1', title: '实验报告' }],
  }))
  assert.equal(message, '校园数据有更新 · 新成绩 1 条：大学物理；新增考试信息 1 条：大学物理；新增通知 1 条：补考安排；新增作业/测试 1 条：实验报告')
})

test('a changed grade score or exam arrangement is reported as an update', () => {
  const previous = snapshot({
    grades: [{ id: 'grade-before', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', score: '89', point: 3.7 }],
    exams: [{ id: 'exam-before', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', examTime: '2027-01-08 09:00', location: '教一-101' }],
  })
  const next = snapshot({
    updatedAt: '2026-12-28T00:01:00.000Z',
    grades: [{ id: 'grade-after', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', score: '91', point: 4 }],
    exams: [{ id: 'exam-after', termId: '2026-3', courseCode: 'PHY1', courseName: '大学物理', examTime: '2027-01-09 09:00', location: '教一-102' }],
  })
  assert.equal(describeCampusDataChanges(previous, next), '校园数据有更新 · 成绩有更新 1 条：大学物理；考试安排有更新 1 条：大学物理')
})

test('the tracker ignores stale snapshots and compares later data with the newest baseline', () => {
  const tracker = createCampusDataChangeTracker()
  const initial = snapshot()
  tracker.observe(initial)
  const newer = snapshot({
    updatedAt: '2026-12-28T00:02:00.000Z',
    exams: [{ id: 'exam-1', courseName: '化学' }],
  })
  assert.equal(tracker.observe(newer), '校园数据有更新 · 新增考试信息 1 条：化学')
  assert.equal(tracker.observe(snapshot({
    updatedAt: '2026-12-28T00:01:00.000Z',
    exams: [{ id: 'old-exam', courseName: '旧考试' }],
  })), null)
  assert.equal(tracker.observe(snapshot({
    updatedAt: '2026-12-28T00:03:00.000Z',
    exams: [{ id: 'exam-1', courseName: '化学' }, { id: 'exam-2', courseName: '英语' }],
  })), '校园数据有更新 · 新增考试信息 1 条：英语')
})

test('nearby snapshot notifications are combined without overwriting the first domain update', () => {
  assert.equal(mergeCampusDataChangeMessages(
    '校园数据有更新 · 新成绩 1 条：大学物理',
    '校园数据有更新 · 新增考试信息 2 条：大学物理、英语',
  ), '校园数据有更新 · 新成绩 1 条：大学物理；新增考试信息 2 条：大学物理、英语')
  assert.equal(mergeCampusDataChangeMessages(null, '其他状态消息'), '其他状态消息')
  assert.equal(Array.from(mergeCampusDataChangeMessages(null, '校园数据有更新 · ' + '成绩；'.repeat(300))).length, 480)
})
