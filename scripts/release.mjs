import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { packageSource } from './package-source.mjs'

export const PROJECT_ROOT = resolve(import.meta.dirname, '..')
export function releaseOutputDirectory(projectRoot, version) {
  const releaseVersion = String(version || '').trim()
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(releaseVersion)) {
    throw new Error(`Invalid package version: ${releaseVersion}`)
  }
  return resolve(projectRoot, 'release-bin', `v${releaseVersion}`)
}

function npmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

function run(command, args, { cwd = PROJECT_ROOT } = {}) {
  return new Promise((resolvePromise, reject) => {
    const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
    const child = spawn(command, args, { cwd, env: process.env, stdio: 'inherit', shell })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${command} ${args.join(' ')} failed${signal ? ` (${signal})` : ` with exit code ${code}`}`))
    })
  })
}

function capture(command, args, { cwd = PROJECT_ROOT, allowFailure = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { cwd, env: process.env, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        resolvePromise({ code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
        return
      }
      if (allowFailure) {
        resolvePromise({ code: Number(error.code) || 1, stdout: String(stdout || ''), stderr: String(stderr || '') })
        return
      }
      reject(error)
    })
  })
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex').toUpperCase()
}

export async function inspectArtifact(path, description) {
  const info = await stat(path)
  return {
    name: path.split(/[\\/]/).at(-1),
    path,
    description,
    bytes: info.size,
    sha256: await sha256(path),
  }
}

export function renderReleaseDocument(markdown, {
  version,
  artifacts = [],
  sourcePending = false,
  published = false,
  releaseUrl = null,
} = {}) {
  const source = String(markdown || '')
  const markerIndex = ['\n## 发布文件', '\n## 发布状态']
    .map((marker) => source.indexOf(marker))
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0]
  const base = (markerIndex >= 0 ? source.slice(0, markerIndex) : source).trimEnd()
  const lines = ['## 发布文件', '']
  for (const artifact of artifacts) {
    lines.push(`- \`${artifact.name}\` — ${artifact.description}，${artifact.bytes} bytes，SHA-256 \`${artifact.sha256}\``)
  }
  if (sourcePending) lines.push(`- \`THEIA-${version}-source.zip\` — 源码归档将在安装包验证通过后生成。`)
  lines.push('', '## 发布状态', '')
  if (published) {
    lines.push(`- 已完成 \`${version}\` 源码、构建、打包和 packaged smoke 验收。`)
    lines.push(`- GitHub Release：${releaseUrl || `https://github.com/bakahuiii/THEIA/releases/tag/v${version}`}`)
  } else {
    lines.push(`- 已完成 \`${version}\` 源码、构建、打包和 packaged smoke 验收，等待上传 GitHub Release。`)
  }
  lines.push('')
  return `${base}\n\n${lines.join('\n')}`
}

async function packageJson(projectRoot = PROJECT_ROOT) {
  return JSON.parse(await readFile(resolve(projectRoot, 'package.json'), 'utf8'))
}

async function assertCleanWorktree(projectRoot) {
  const result = await capture('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: projectRoot })
  if (result.stdout.trim()) {
    throw new Error('发布前工作树必须干净，请先提交当前代码和版本说明')
  }
}

async function assertGithubAuth(projectRoot) {
  await run('gh', ['auth', 'status', '--hostname', 'github.com'], { cwd: projectRoot })
}

export function githubRemoteUrl(repository) {
  const owner = String(repository?.owner || '').trim()
  const repo = String(repository?.repo || '').trim()
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('GitHub 发布目标无效')
  }
  return `https://github.com/${owner}/${repo}.git`
}

async function updateReleaseDocument({ projectRoot, version, artifacts, sourcePending, published = false, releaseUrl = null }) {
  const path = resolve(projectRoot, 'docs', 'releases', `v${version}.md`)
  const current = await readFile(path, 'utf8')
  const next = renderReleaseDocument(current, { version, artifacts, sourcePending, published, releaseUrl })
  if (next !== current) await writeFile(path, next, 'utf8')
  return path
}

async function commitReleaseDocument(projectRoot, version, documentPath) {
  const status = await capture('git', ['status', '--short', '--untracked-files=all'], { cwd: projectRoot })
  const lines = status.stdout.split(/\r?\n/).filter(Boolean)
  if (!lines.length) return false
  const relativePath = documentPath.slice(projectRoot.length + 1).replaceAll('\\', '/')
  const onlyDocument = lines.every((line) => line.slice(3).replaceAll('\\', '/') === relativePath)
  if (!onlyDocument) throw new Error(`自动发布只允许更新生成的发行说明，发现其它工作树改动：${status.stdout.trim()}`)
  await run('git', ['add', '--', relativePath], { cwd: projectRoot })
  await run('git', ['commit', '-m', `docs: finalize v${version} release notes`], { cwd: projectRoot })
  return true
}

async function pushBranch(projectRoot, remoteUrl) {
  const branch = (await capture('git', ['branch', '--show-current'], { cwd: projectRoot })).stdout.trim()
  if (!branch) throw new Error('不能从 detached HEAD 自动发布')
  await run('git', ['push', remoteUrl, `HEAD:${branch}`], { cwd: projectRoot })
}

async function ensureTag(projectRoot, version, remoteUrl) {
  const tag = `v${version}`
  const head = (await capture('git', ['rev-parse', 'HEAD'], { cwd: projectRoot })).stdout.trim()
  const existing = await capture('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: projectRoot, allowFailure: true })
  if (existing.code === 0 && existing.stdout.trim()) {
    const taggedHead = (await capture('git', ['rev-list', '-n', '1', tag], { cwd: projectRoot })).stdout.trim()
    if (taggedHead !== head) throw new Error(`${tag} 已存在但指向其它提交，停止发布`)
  } else {
    await run('git', ['tag', '-a', tag, '-m', `THEIA ${tag}`], { cwd: projectRoot })
  }
  await run('git', ['push', remoteUrl, `refs/tags/${tag}`], { cwd: projectRoot })
  return tag
}

async function publishGithubRelease({ projectRoot, repository, tag, artifacts, documentPath }) {
  const paths = artifacts.map((artifact) => artifact.path)
  const existing = await capture('gh', ['release', 'view', tag, '--repo', repository, '--json', 'tagName'], { cwd: projectRoot, allowFailure: true })
  if (existing.code === 0) {
    await run('gh', ['release', 'edit', tag, '--repo', repository, '--title', `THEIA ${tag}`, '--notes-file', documentPath], { cwd: projectRoot })
    await run('gh', ['release', 'upload', tag, ...paths, '--repo', repository, '--clobber'], { cwd: projectRoot })
  } else {
    await run('gh', ['release', 'create', tag, ...paths, '--repo', repository, '--title', `THEIA ${tag}`, '--notes-file', documentPath, '--verify-tag'], { cwd: projectRoot })
  }
  return `https://github.com/${repository}/releases/tag/${tag}`
}

export async function release({ projectRoot = PROJECT_ROOT } = {}) {
  const manifest = await packageJson(projectRoot)
  const version = String(manifest.version || '').trim()
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Invalid package version: ${version}`)
  const repository = manifest.build?.publish?.find?.((item) => item.provider === 'github')
  if (!repository?.owner || !repository.repo) throw new Error('package.json 缺少 GitHub publish 配置')
  const remoteUrl = githubRemoteUrl(repository)
  const releaseDirectory = releaseOutputDirectory(projectRoot, version)

  await assertCleanWorktree(projectRoot)
  await assertGithubAuth(projectRoot)
  await run(npmCommand(), ['run', 'build'], { cwd: projectRoot })
  const builder = resolve(projectRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder')
  await run(builder, [
    '--win', 'nsis', '--x64', '--publish', 'never',
    `--config.directories.output=${releaseDirectory}`,
  ], { cwd: projectRoot })

  const installer = await inspectArtifact(resolve(releaseDirectory, `THEIA-${version}-x64-win.exe`), 'Windows x64 NSIS 安装包')
  const blockmap = await inspectArtifact(resolve(releaseDirectory, `THEIA-${version}-x64-win.exe.blockmap`), 'electron-builder 更新块映射')
  const metadata = await inspectArtifact(resolve(releaseDirectory, 'latest.yml'), 'electron-updater 发布元数据')
  const documentPath = await updateReleaseDocument({ projectRoot, version, artifacts: [installer, blockmap, metadata], sourcePending: true })
  await packageSource({ projectRoot, outputDirectory: releaseDirectory })
  await run(process.execPath, [
    resolve(projectRoot, 'scripts', 'smoke-packaged.mjs'),
    resolve(releaseDirectory, 'win-unpacked', 'THEIA.exe'),
  ], { cwd: projectRoot })

  const source = await inspectArtifact(resolve(releaseDirectory, `THEIA-${version}-source.zip`), '带 SOURCE-MANIFEST.json 的源码归档')
  const artifacts = [installer, blockmap, metadata, source]
  const tag = `v${version}`
  const releaseUrl = `https://github.com/${repository.owner}/${repository.repo}/releases/tag/${tag}`
  await updateReleaseDocument({ projectRoot, version, artifacts, published: true, releaseUrl })
  await commitReleaseDocument(projectRoot, version, documentPath)
  await pushBranch(projectRoot, remoteUrl)
  await ensureTag(projectRoot, version, remoteUrl)
  await publishGithubRelease({ projectRoot, repository: `${repository.owner}/${repository.repo}`, tag, artifacts, documentPath })
  return { version, tag, releaseUrl, artifacts }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
if (invokedPath === fileURLToPath(import.meta.url)) {
  release()
    .then((result) => {
      process.stdout.write(`${JSON.stringify({ version: result.version, tag: result.tag, releaseUrl: result.releaseUrl, artifacts: result.artifacts.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })) }, null, 2)}\n`)
    })
    .catch((error) => {
      process.stderr.write(`${error?.stack || error}\n`)
      process.exitCode = 1
    })
}
