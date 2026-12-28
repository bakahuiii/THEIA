function clean(value) {
  return typeof value === 'string' ? value.trim() : value ?? null
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function gradeIdentity(grade) {
  return JSON.stringify([
    clean(grade?.termId),
    firstText(grade?.courseCode, grade?.courseId, grade?.courseName),
    clean(grade?.courseName),
  ])
}

function gradeSignature(grade) {
  return JSON.stringify([
    clean(grade?.courseName),
    clean(grade?.category),
    clean(grade?.nature),
    clean(grade?.assessment),
    clean(grade?.teacher),
    clean(grade?.credits),
    clean(grade?.score),
    clean(grade?.point),
    clean(grade?.status),
    clean(grade?.remark),
    clean(grade?.gpaIncluded),
  ])
}

function examIdentity(exam) {
  return JSON.stringify([
    clean(exam?.termId),
    firstText(exam?.courseCode, exam?.courseId, exam?.courseName),
    clean(exam?.courseName),
    clean(exam?.examType),
  ])
}

function examSignature(exam) {
  return JSON.stringify([
    clean(exam?.examType),
    clean(exam?.examTime),
    clean(exam?.startAt),
    clean(exam?.endAt),
    clean(exam?.location),
    clean(exam?.campus),
    clean(exam?.seat),
    clean(exam?.mode),
    clean(exam?.remark),
  ])
}

function recordIdentity(record, fallbackFields) {
  const id = typeof record?.id === 'string' ? record.id.trim() : ''
  if (id) return id
  return JSON.stringify(fallbackFields.map((field) => clean(record?.[field])))
}

function groupRecords(records, identity, signature) {
  const groups = new Map()
  for (const record of Array.isArray(records) ? records : []) {
    const key = identity(record)
    const group = groups.get(key) || []
    group.push({ record, signature: signature(record) })
    groups.set(key, group)
  }
  return groups
}

function compareRecordGroups(previous, next, identity, signature) {
  const oldGroups = groupRecords(previous, identity, signature)
  const newGroups = groupRecords(next, identity, signature)
  const added = []
  const updated = []

  for (const [key, newGroup] of newGroups) {
    const unmatchedOld = [...(oldGroups.get(key) || [])]
    for (const item of newGroup) {
      const exactIndex = unmatchedOld.findIndex((old) => old.signature === item.signature)
      if (exactIndex >= 0) {
        unmatchedOld.splice(exactIndex, 1)
      } else if (unmatchedOld.length) {
        unmatchedOld.shift()
        updated.push(item.record)
      } else {
        added.push(item.record)
      }
    }
  }
  return { added, updated }
}

function findAddedRecords(previous, next, identity, signature = () => '') {
  const oldGroups = groupRecords(previous, identity, signature)
  const added = []
  for (const [key, records] of groupRecords(next, identity, signature)) {
    const oldCount = oldGroups.get(key)?.length || 0
    if (records.length > oldCount) added.push(...records.slice(oldCount).map((item) => item.record))
  }
  return added
}

function sampleNames(records, limit = 2) {
  const names = [...new Set(records.map((record) => firstText(record?.courseName, record?.title)).filter(Boolean))]
  if (!names.length) return ''
  const shown = names.slice(0, limit).join('、')
  return `：${shown}${names.length > limit ? '等' : ''}`
}

function describeCount(prefix, records) {
  if (!records.length) return null
  return `${prefix} ${records.length} 条${sampleNames(records)}`
}

export function describeCampusDataChanges(previous, next) {
  if (!previous || !next) return null

  const changes = []
  const grades = compareRecordGroups(previous.grades, next.grades, gradeIdentity, gradeSignature)
  const exams = compareRecordGroups(previous.exams, next.exams, examIdentity, examSignature)
  changes.push(describeCount('新成绩', grades.added))
  changes.push(describeCount('成绩有更新', grades.updated))
  changes.push(describeCount('新增考试信息', exams.added))
  changes.push(describeCount('考试安排有更新', exams.updated))

  const notices = findAddedRecords(
    previous.notices,
    next.notices,
    (record) => recordIdentity(record, ['title', 'publishedAt', 'courseId']),
  )
  const assignments = findAddedRecords(
    previous.assignments,
    next.assignments,
    (record) => recordIdentity(record, ['title', 'courseId', 'dueAt', 'kind']),
  )
  changes.push(describeCount('新增通知', notices))
  changes.push(describeCount('新增作业/测试', assignments))

  const summary = changes.filter(Boolean)
  return summary.length ? `校园数据有更新 · ${summary.join('；')}` : null
}

export function mergeCampusDataChangeMessages(previousMessage, nextMessage, maxLength = 480) {
  const prefix = '校园数据有更新 · '
  const previous = String(previousMessage || '')
  const next = String(nextMessage || '')
  if (!next.startsWith(prefix)) return next
  const combined = previous.startsWith(prefix)
    ? `${previous}；${next.slice(prefix.length)}`
    : next
  const characters = Array.from(combined)
  return characters.length > maxLength
    ? `${characters.slice(0, Math.max(0, maxLength - 1)).join('')}…`
    : combined
}

export function createCampusDataChangeTracker() {
  let previousSnapshot = null

  return {
    observe(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return null
      if (previousSnapshot) {
        const previousAt = Date.parse(previousSnapshot.updatedAt || '')
        const incomingAt = Date.parse(snapshot.updatedAt || '')
        if (Number.isFinite(previousAt) && Number.isFinite(incomingAt) && incomingAt < previousAt) return null
      }
      const message = describeCampusDataChanges(previousSnapshot, snapshot)
      previousSnapshot = snapshot
      return message
    },
    reset() {
      previousSnapshot = null
    },
  }
}
