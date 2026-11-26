/**
 * Project publishing core: inspect one project directory, prepare README and
 * .gitignore, create the GitHub repository, commit, and push.
 *
 * The module is a plain Node ESM file with no dependencies so a profile-installed
 * bundle can run it without resolving Harness packages. Every user-facing
 * failure is a {@link PublishError}; its message is shown verbatim.
 *
 * @module dsh-github-publish/publish
 */

import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

const execFileAsync = promisify(execFile)

/** A failure whose message can be shown to the operator unchanged. */
export class PublishError extends Error {
  /**
   * @param {string} message - user-facing explanation.
   * @param {Record<string, unknown>} [details] - optional diagnostic context.
   */
  constructor(message, details = {}) {
    super(message)
    this.name = 'PublishError'
    this.details = details
  }
}

/** Where the GitHub REST API lives unless a GitHub Enterprise host overrides it. */
const DEFAULT_API_BASE = 'https://api.github.com'
/** Where repository pages live unless a GitHub Enterprise host overrides it. */
const DEFAULT_WEB_BASE = 'https://github.com'

/** Directories and files that never belong to a published project. */
const STRUCTURE_SKIP = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.nuxt',
  '.turbo', '.cache', 'coverage', '.idea', '.vscode', '.dsh-plugin', '.probe', 'out', 'bin', 'obj',
])

/**
 * Read a trimmed string from a configuration value.
 * @param {unknown} value - candidate.
 * @returns {string | undefined} the string when non-empty.
 */
function text(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

/**
 * Merge plugin configuration with environment fallbacks.
 * @param {unknown} raw - the plugin row's `config` value.
 * @param {NodeJS.ProcessEnv} [env] - environment to read.
 * @returns {{ token?: string, owner?: string, apiBase: string, webBase: string, visibility: 'private' | 'public',
 *   branch: string, repoName?: string, userName?: string, userEmail?: string, readme: boolean, gitignore: boolean,
 *   allowSensitive: boolean, autoDiscover: boolean, proxy?: string, proxyAuto: boolean,
 *   commitMessage?: string, description?: string }} resolved settings.
 */
export function resolveSettings(raw, env = process.env) {
  const config = raw !== null && typeof raw === 'object' ? raw : {}
  const apiBase = (text(config.apiBase) ?? DEFAULT_API_BASE).replace(/\/+$/u, '')
  const defaultWeb = apiBase === DEFAULT_API_BASE ? DEFAULT_WEB_BASE : apiBase.replace(/\/api\/v3$/u, '')
  return {
    token: text(config.token) ?? text(env.DSH_GITHUB_TOKEN) ?? text(env.GITHUB_TOKEN) ?? text(env.GH_TOKEN),
    owner: text(config.owner),
    apiBase,
    webBase: (text(config.webBase) ?? defaultWeb).replace(/\/+$/u, ''),
    visibility: config.visibility === 'public' ? 'public' : 'private',
    branch: text(config.branch) ?? 'main',
    repoName: text(config.repoName),
    userName: text(config.userName),
    userEmail: text(config.userEmail),
    readme: config.readme !== false,
    gitignore: config.gitignore !== false,
    allowSensitive: config.allowSensitive === true,
    autoDiscover: config.autoDiscover !== false,
    proxy: text(config.proxy),
    proxyAuto: config.proxyAuto !== false,
    topics: normalizeTopics(config.topics),
    commitMessage: text(config.commitMessage),
    description: text(config.description),
  }
}

/**
 * Run one git command in a working directory.
 * @param {string} cwd - repository directory.
 * @param {string[]} args - argv after `git`.
 * @param {Record<string, string>} [extraEnv] - environment additions.
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} the outcome without throwing.
 */
async function git(cwd, args, extraEnv = {}) {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
      encoding: 'utf8',
    })
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' }
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' && error.stderr.trim().length > 0
      ? error.stderr.trim()
      : String(error?.message ?? error)
    return { ok: false, stdout: String(error?.stdout ?? ''), stderr }
  }
}

/**
 * Run a git command and fail the publication when it fails.
 * @param {string} cwd - repository directory.
 * @param {string[]} args - argv after `git`.
 * @param {Record<string, string>} [extraEnv] - environment additions.
 * @returns {Promise<string>} trimmed stdout.
 */
async function mustGit(cwd, args, extraEnv = {}) {
  const result = await git(cwd, args, extraEnv)
  if (!result.ok) {
    throw new PublishError(`git ${args[0]} 失败：${oneLine(result.stderr, 500)}`, { args })
  }
  return result.stdout.trim()
}

/**
 * Collapse whitespace and cap a message length.
 * @param {string} value - raw text.
 * @param {number} limit - maximum characters.
 * @returns {string} the shortened single-line message.
 */
function oneLine(value, limit) {
  const collapsed = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit)}…`
}

/**
 * @param {string} target - directory being published.
 * @returns {Promise<boolean>} whether it is a directory.
 */
async function isDirectory(target) {
  try {
    const stats = await fs.stat(target)
    return stats.isDirectory()
  } catch {
    return false
  }
}

/**
 * Read one JSON file, ignoring absence and malformed content.
 * @param {string} file - absolute path.
 * @returns {Promise<Record<string, unknown> | undefined>} parsed object when available.
 */
async function readJson(file) {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * @param {string} file - candidate path.
 * @returns {Promise<boolean>} whether any file exists there.
 */
async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

/** Optional directory names whose presence only matters when absent. */
const README_NAMES = ['README.md', 'readme.md', 'README.MD', 'Readme.md', 'README', 'README.rst', 'README.txt', 'README.markdown']

/**
 * Describe the project from its top-level contents and manifest files.
 * @param {string} directory - project root.
 * @returns {Promise<{ names: string[], directories: string[], files: string[], stacks: string[],
 *   dependencies: string[], packageJson?: Record<string, unknown>, hasReadme: boolean,
 *   hasGitignore: boolean, hasGit: boolean, sizeHint: number }>} what the project contains.
 */
async function inspectProject(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const names = entries.map(entry => entry.name).sort((left, right) => left.localeCompare(right))
  const directories = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort()
  const has = (name) => names.some(candidate => candidate.toLowerCase() === name.toLowerCase())

  const packageJson = has('package.json') ? await readJson(path.join(directory, 'package.json')) : undefined
  const dependencies = Object.keys({
    ...(packageJson?.dependencies ?? {}),
    ...(packageJson?.devDependencies ?? {}),
  })

  const stacks = []
  if (packageJson !== undefined || has('pnpm-lock.yaml') || has('yarn.lock') || has('package-lock.json')) stacks.push('Node.js')
  if (has('requirements.txt') || has('pyproject.toml') || has('setup.py') || has('Pipfile')) stacks.push('Python')
  if (has('Cargo.toml')) stacks.push('Rust')
  if (has('go.mod')) stacks.push('Go')
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) stacks.push('Java')
  if (has('pubspec.yaml')) stacks.push('Flutter / Dart')
  if (has('CMakeLists.txt') || has('Makefile')) stacks.push('C / C++')
  if (files.some(name => name.endsWith('.csproj') || name.endsWith('.sln'))) stacks.push('.NET')
  if (files.some(name => name.endsWith('.uproject'))) stacks.push('Unreal Engine')
  if (files.some(name => name.endsWith('.unity'))) stacks.push('Unity')
  if (has('index.html') && stacks.length === 0) stacks.push('静态网页')

  return {
    names,
    directories,
    files,
    stacks,
    dependencies,
    packageJson,
    hasReadme: names.some(name => README_NAMES.includes(name)),
    hasGitignore: has('.gitignore'),
    hasGit: has('.git'),
    sizeHint: names.length,
  }
}

/**
 * Turn a directory name into a valid repository name.
 * @param {string} value - candidate name.
 * @returns {string} a GitHub-acceptable name.
 */
function toRepoName(value) {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/gu, '-')
    .replace(/^[-.]+|[-.]+$/gu, '')
  const truncated = normalized.slice(0, 90)
  if (truncated.length === 0) return 'dsh-project'
  return truncated
}

/**
 * Render a first README from what the inspection found.
 * @param {object} inspection - result of {@link inspectProject}.
 * @param {string} directory - project root.
 * @param {string} repoName - target repository name.
 * @param {string | undefined} configured - description from configuration.
 * @returns {string} markdown content.
 */
function renderReadme(inspection, directory, repoName, configured) {
  const title = typeof inspection.packageJson?.name === 'string' && inspection.packageJson.name.trim().length > 0
    ? inspection.packageJson.name.trim()
    : repoName
  const manifestDescription = typeof inspection.packageJson?.description === 'string'
    ? inspection.packageJson.description.trim()
    : ''
  const summary = configured ?? (manifestDescription.length > 0 ? manifestDescription : `${title} 项目`)
  const stacks = inspection.stacks.length > 0 ? inspection.stacks.join(' · ') : '未识别（通用项目）'
  const lines = []

  lines.push(`# ${title}`, '')
  lines.push(summary, '')
  lines.push('## 技术栈', '', stacks, '')

  if (inspection.dependencies.length > 0) {
    const shown = inspection.dependencies.slice(0, 12)
    lines.push(`主要依赖：${shown.map(name => `\`${name}\``).join('、')}${inspection.dependencies.length > shown.length ? ` 等 ${inspection.dependencies.length} 项` : ''}`, '')
  }

  lines.push('## 目录结构', '', '```text')
  lines.push(`${path.basename(directory)}/`)
  const visible = inspection.names
    .filter(name => !STRUCTURE_SKIP.has(name) && !name.startsWith('.'))
    .slice(0, 24)
  const visibleDirectories = new Set(inspection.directories)
  for (const name of visible) lines.push(`├── ${name}${visibleDirectories.has(name) ? '/' : ''}`)
  const hidden = inspection.names.filter(name => STRUCTURE_SKIP.has(name) || name.startsWith('.')).length
  if (hidden > 0) lines.push(`└── …（另有 ${hidden} 项配置或依赖目录未展开）`)
  else lines.push(`└── …（共 ${inspection.names.length} 项）`)
  lines.push('```', '')

  const scripts = inspection.packageJson?.scripts
  const scriptNames = scripts !== null && typeof scripts === 'object' ? Object.keys(scripts) : []
  lines.push('## 快速开始', '')
  if (inspection.stacks.includes('Node.js')) {
    lines.push('```bash', 'pnpm install   # 或 npm install / yarn', ...(scriptNames.length > 0 ? ['pnpm run ' + scriptNames[0]] : []), '```')
  } else if (inspection.stacks.includes('Python')) {
    lines.push('```bash', 'pip install -r requirements.txt   # 存在 pyproject.toml 时使用 pip install .', '```')
  } else if (inspection.stacks.includes('Rust')) {
    lines.push('```bash', 'cargo run', '```')
  } else if (inspection.stacks.includes('Go')) {
    lines.push('```bash', 'go run ./...', '```')
  } else {
    lines.push('按项目自身的构建说明运行。')
  }
  lines.push('')
  lines.push('---', '', '> 本 README 由 DeepSeek Harness 的 GitHub 发布插件生成初稿，可直接修改。', '')
  return lines.join('\n')
}

/**
 * Render the ignore rules for the detected stacks.
 * @param {object} inspection - result of {@link inspectProject}.
 * @returns {string} .gitignore content.
 */
function renderGitignore(inspection) {
  const lines = ['# 依赖与构建产物']
  if (inspection.stacks.includes('Node.js')) {
    lines.push('node_modules/', 'dist/', 'build/', '.next/', '.nuxt/', '.turbo/', 'coverage/', '*.tsbuildinfo')
  }
  if (inspection.stacks.includes('Python')) {
    lines.push('__pycache__/', '*.py[cod]', '.venv/', 'venv/', '.pytest_cache/', '.mypy_cache/', '.ruff_cache/', '*.egg-info/')
  }
  if (inspection.stacks.includes('Rust')) lines.push('target/')
  if (inspection.stacks.includes('Go')) lines.push('bin/', '*.exe')
  if (inspection.stacks.includes('.NET')) lines.push('bin/', 'obj/', '*.user')
  if (inspection.stacks.includes('Flutter / Dart')) lines.push('.dart_tool/', 'build/', '.flutter-plugins*')
  lines.push('', '# 本地配置与密钥', '.env', '.env.*', '!.env.example', '*.local', '*.pem', '*.key', '')
  lines.push('# 编辑器与系统', '.DS_Store', 'Thumbs.db', 'desktop.ini', '.idea/', '*.swp', '*.log', '')
  lines.push('# DeepSeek Harness 本地目录', '.dsh-plugin/', '')
  return lines.join('\n')
}

/**
 * Ask the GitHub REST API for one route.
 * @param {object} settings - resolved settings.
 * @param {string} token - access token.
 * @param {string} route - path beginning with a slash.
 * @param {{ method?: string, body?: unknown }} [init] - request options.
 * @returns {Promise<{ status: number, payload: any }>} parsed response.
 */
async function github(settings, token, route, init = {}) {
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'dsh-github-publish',
  }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  let response
  try {
    response = await requestJson(`${settings.apiBase}${route}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      proxy: settings.proxy,
      timeoutMs: 30_000,
    })
  } catch (error) {
    throw new PublishError(`无法连接 GitHub API（${settings.apiBase}）${settings.proxy === undefined ? '' : `（代理 ${settings.proxy.url}）`}：${oneLine(error?.message ?? error, 200)}`)
  }
  const raw = response.text
  let payload
  try {
    payload = raw.length === 0 ? undefined : JSON.parse(raw)
  } catch {
    payload = undefined
  }
  return { status: response.status, payload }
}

/**
 * Parse one proxy URL into the fields a tunnel needs.
 * @param {unknown} value - `http://host:port`, `host:port`, or empty.
 * @returns {{ url: string, host: string, port: number, auth?: string } | undefined} the parsed proxy.
 */
export function parseProxyUrl(value) {
  const raw = text(typeof value === 'string' ? value : undefined)
  if (raw === undefined) return undefined
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `http://${raw}`
  let url
  try {
    url = new URL(withScheme)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined
  if (url.hostname.length === 0) return undefined
  const auth = url.username.length === 0
    ? undefined
    : `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
  return {
    url: `${url.protocol}//${url.host}`,
    host: url.hostname,
    port,
    ...(auth === undefined ? {} : { auth }),
  }
}

/**
 * Read the proxy git itself is configured to use.
 * @param {NodeJS.ProcessEnv} env - environment for the child process.
 * @returns {Promise<{ url: string, host: string, port: number, source: string, auth?: string } | undefined>} the proxy.
 */
async function gitConfiguredProxy(env) {
  const result = await execFileAsync('git', ['config', '--get', 'http.proxy'], {
    env: { ...process.env, ...env },
    windowsHide: true,
    timeout: 5000,
    encoding: 'utf8',
  }).catch(() => undefined)
  const configured = parseProxyUrl(result?.stdout)
  return configured === undefined ? undefined : { ...configured, source: 'git-config' }
}

/**
 * Decide which proxy GitHub traffic should use.
 *
 * An explicit plugin `proxy` wins; otherwise the usual environment variables, then
 * whatever git itself was configured with, which is what this machine already uses
 * for `git push`. An empty `proxy: "direct"` forces a direct connection.
 * @param {ReturnType<typeof resolveSettings>} settings - resolved settings.
 * @param {NodeJS.ProcessEnv} [env] - environment to read.
 * @returns {Promise<{ url: string, host: string, port: number, source: string, auth?: string } | undefined>} the proxy, if any.
 */
export async function resolveProxy(settings, env = process.env) {
  if (settings.proxy === 'direct') return undefined
  const explicit = parseProxyUrl(settings.proxy)
  if (explicit !== undefined) return { ...explicit, source: 'config' }
  if (settings.proxyAuto === false) return undefined
  for (const candidate of [env.HTTPS_PROXY, env.https_proxy, env.ALL_PROXY, env.all_proxy, env.HTTP_PROXY, env.http_proxy]) {
    const parsed = parseProxyUrl(candidate)
    if (parsed !== undefined) return { ...parsed, source: 'environment' }
  }
  return gitConfiguredProxy(env)
}

/**
 * Open a CONNECT tunnel through an HTTP proxy.
 * @param {{ host: string, port: number, auth?: string }} proxy - parsed proxy.
 * @param {{ host: string, port: number }} target - host the tunnel must reach.
 * @param {number} timeoutMs - deadline for the handshake.
 * @returns {Promise<import('node:net').Socket>} the tunnelled socket.
 */
function openTunnel(proxy, target, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port })
    const fail = (error) => { clearTimeout(timer); socket.destroy(); reject(error) }
    const timer = setTimeout(() => { fail(new Error('proxy handshake timeout')) }, timeoutMs)
    socket.once('error', fail)
    socket.once('connect', () => {
      const authorization = proxy.auth === undefined ? '' : `Proxy-Authorization: Basic ${Buffer.from(proxy.auth, 'utf8').toString('base64')}\r\n`
      socket.write(`CONNECT ${target.host}:${target.port} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n${authorization}\r\n`)
      let buffered = Buffer.alloc(0)
      const onData = (chunk) => {
        buffered = Buffer.concat([buffered, chunk])
        const end = buffered.indexOf('\r\n\r\n')
        if (end < 0) return
        socket.removeListener('data', onData)
        const head = buffered.subarray(0, end).toString('latin1')
        if (!/^HTTP\/1\.[01] 2\d\d/u.test(head)) { fail(new Error(`proxy refused CONNECT: ${head.split('\r\n')[0]}`)); return }
        clearTimeout(timer)
        socket.removeListener('error', fail)
        const rest = buffered.subarray(end + 4)
        if (rest.length > 0) socket.unshift(rest)
        resolve(socket)
      }
      socket.on('data', onData)
    })
  })
}

/**
 * Perform one JSON HTTP request, optionally through a proxy.
 *
 * `https` targets tunnel through CONNECT; plain `http` targets use the proxy's
 * absolute-form request. Used instead of `fetch`, which offers no proxy control.
 * @param {string} target - absolute URL.
 * @param {{ method?: string, headers?: Record<string, string>, body?: unknown,
 *   proxy?: { host: string, port: number, auth?: string }, timeoutMs?: number }} options - request options.
 * @returns {Promise<{ status: number, text: string }>} the response.
 */
function requestJson(target, options) {
  const url = new URL(target)
  const secure = url.protocol === 'https:'
  const transport = secure ? https : http
  const timeoutMs = options.timeoutMs ?? 30_000
  const headers = { ...options.headers }
  const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8')
  if (body !== undefined) headers['content-length'] = String(body.length)
  const proxy = options.proxy
  let connectHost = url.hostname
  let connectPort = Number(url.port || (secure ? 443 : 80))
  let requestPath = `${url.pathname}${url.search}`
  if (proxy !== undefined && !secure) {
    connectHost = proxy.host
    connectPort = proxy.port
    requestPath = url.href
    headers.host = url.host
    if (proxy.auth !== undefined) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(proxy.auth, 'utf8').toString('base64')}`
    }
  }
  return new Promise((resolve, reject) => {
    let done = false
    let request
    // A proxy that accepts CONNECT and then drops the socket makes `tls.connect`
    // wait forever, so the whole request carries its own deadline.
    const guard = setTimeout(() => {
      if (done) return
      done = true
      try { request?.destroy() } catch { /* already gone */ }
      reject(new Error('request timeout'))
    }, timeoutMs + 2000)
    const settle = (fail, value) => {
      if (done) return
      done = true
      clearTimeout(guard)
      if (fail) reject(value)
      else resolve(value)
    }
    const send = (socket) => {
      if (socket !== undefined) {
        socket.once('error', (error) => { settle(true, error) })
        socket.once('close', () => { settle(true, new Error('proxy closed the tunnel')) })
      }
      request = transport.request({
        host: connectHost,
        port: connectPort,
        path: requestPath,
        method: options.method ?? 'GET',
        headers,
        timeout: timeoutMs,
        ...(socket === undefined ? {} : { createConnection: () => tls.connect({ socket, servername: url.hostname }) }),
      }, (response) => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { text += chunk })
        response.on('end', () => { settle(false, { status: response.statusCode ?? 0, text }) })
      })
      request.on('timeout', () => { request.destroy(new Error('request timeout')) })
      request.on('error', (error) => { settle(true, error) })
      if (body !== undefined) request.write(body)
      request.end()
    }
    if (proxy !== undefined && secure) {
      openTunnel(proxy, { host: url.hostname, port: connectPort }, timeoutMs).then(send, (error) => { settle(true, error) })
      return
    }
    send(undefined)
  })
}


/**
 * Resolve the account a token belongs to.
 * @param {object} settings - resolved settings.
 * @param {string} token - access token.
 * @returns {Promise<{ login: string }>} the authenticated account.
 */
async function whoAmI(settings, token) {
  const response = await github(settings, token, '/user')
  if (response.status === 401) throw new PublishError('GitHub token 无效或已过期：请重新生成并写入插件配置的 token 字段。')
  if (response.status !== 200) {
    throw new PublishError(`读取 GitHub 账号失败（HTTP ${response.status}）：${apiMessage(response.payload)}`)
  }
  const login = typeof response.payload?.login === 'string' ? response.payload.login : ''
  if (login.length === 0) throw new PublishError('GitHub 返回的账号信息缺少 login。')
  return { login }
}

/**
 * @param {unknown} payload - an API error body.
 * @returns {string} the best available explanation.
 */
function apiMessage(payload) {
  const message = typeof payload?.message === 'string' ? payload.message : ''
  const errors = Array.isArray(payload?.errors) ? payload.errors : []
  const detail = errors
    .map(error => (typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''))
    .filter(Boolean)
    .join('；')
  if (message.length === 0 && detail.length === 0) return '未提供原因'
  return detail.length === 0 ? message : `${message}（${detail}）`
}

/**
 * Normalise repository topics into the shape GitHub accepts.
 * @param {unknown} value - array of strings, or one comma-separated string.
 * @returns {string[]} lowercase topics, at most 20 of at most 50 characters.
 */
export function normalizeTopics(value) {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const topics = []
  for (const entry of raw) {
    const topic = String(entry ?? '').trim().toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '')
    if (topic.length === 0 || topic.length > 50) continue
    if (!topics.includes(topic)) topics.push(topic)
    if (topics.length === 20) break
  }
  return topics
}

/**
 * Create the repository, or accept an existing empty one under the same owner.
 * @param {object} settings - resolved settings.
 * @param {string} token - access token.
 * @param {string} login - authenticated account.
 * @param {string} owner - target owner.
 * @param {string} repoName - repository name.
 * @param {string} description - repository description.
 * @returns {Promise<{ created: boolean, htmlUrl: string, fullName: string, topicsApplied: boolean }>} the repository facts.
 */
async function ensureRepository(settings, token, login, owner, repoName, description) {
  const organisation = owner.toLowerCase() !== login.toLowerCase()
  const topics = normalizeTopics(settings.topics)
  const body = {
    name: repoName,
    description,
    private: settings.visibility === 'private',
    auto_init: false,
    has_issues: true,
    has_projects: false,
    has_wiki: false,
    ...(topics.length === 0 ? {} : { topics }),
  }
  const response = await github(settings, token, organisation
    ? `/orgs/${encodeURIComponent(owner)}/repos`
    : '/user/repos', { method: 'POST', body })

  const fullName = `${owner}/${repoName}`
  if (response.status === 201) {
    return {
      created: true,
      fullName,
      htmlUrl: typeof response.payload?.html_url === 'string'
        ? response.payload.html_url
        : `${settings.webBase}/${fullName}`,
      topicsApplied: topics.length > 0,
    }
  }

  const message = apiMessage(response.payload)
  if (response.status === 401) {
    throw new PublishError('GitHub token 无效或已过期：请检查插件配置的 token。')
  }
  if (response.status === 403) {
    throw new PublishError(`GitHub 拒绝了创建请求（HTTP 403）：${message}。token 需要 repo（或对该组织的 repo 创建）权限。`)
  }
  if (response.status === 404 && organisation) {
    throw new PublishError(`组织 ${owner} 不存在，或该 token 无权在组织中创建仓库（HTTP 404）：${message}`)
  }
  const alreadyExists = response.status === 422 && /already exists/iu.test(message)
  if (!alreadyExists) {
    throw new PublishError(`创建仓库 ${fullName} 失败（HTTP ${response.status}）：${message}`)
  }

  const existing = await github(settings, token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`)
  if (existing.status !== 200) {
    throw new PublishError(`仓库 ${fullName} 已存在，但无法读取其信息（HTTP ${existing.status}）：${apiMessage(existing.payload)}`)
  }
  // An existing repository keeps its own topics unless this run names some.
  let topicsApplied = false
  if (topics.length > 0) {
    const applied = await github(settings, token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/topics`, {
      method: 'PUT',
      body: { names: topics },
    })
    topicsApplied = applied.status === 200
  }
  return {
    created: false,
    fullName,
    htmlUrl: typeof existing.payload?.html_url === 'string'
      ? existing.payload.html_url
      : `${settings.webBase}/${fullName}`,
    topicsApplied,
  }
}

/**
 * Build the HTTP credential header git uses for one push.
 * @param {object} settings - resolved settings.
 * @param {string} token - access token.
 * @returns {Record<string, string>} environment additions; the token never reaches argv or disk.
 */
function pushEnvironment(settings, token) {
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${settings.webBase}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  }
}

/**
 * Run one command that reads its input from stdin, with a hard deadline.
 *
 * `git credential fill` and `gh auth token` both read stdin, which `execFile`
 * cannot supply, and both may try to reach the network; the deadline keeps a
 * stalled helper from delaying plugin activation.
 * @param {string} file - executable name or path.
 * @param {string[]} args - arguments.
 * @param {string} input - text written to stdin before it closes.
 * @param {{ env?: Record<string, string | undefined>, timeoutMs?: number }} [options] - environment additions and deadline.
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string, reason?: string }>} the outcome without throwing.
 */
function runWithInput(file, args, input, options = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.kill() } catch { /* already exited */ }
      resolve(result)
    }
    let child
    try {
      child = spawn(file, args, {
        env: { ...process.env, ...options.env },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: '', reason: String(error?.code ?? error) })
      return
    }
    const timer = setTimeout(() => { finish({ ok: false, stdout, stderr, reason: 'timeout' }) }, options.timeoutMs ?? 8000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => { finish({ ok: false, stdout, stderr, reason: String(error?.code ?? error) }) })
    child.on('close', (code) => { finish({ ok: code === 0, stdout, stderr }) })
    child.stdin.on('error', () => { /* the helper exited before reading */ })
    child.stdin.end(input)
  })
}

/**
 * Read a text file, treating every failure as absence.
 * @param {string} file - absolute path.
 * @returns {Promise<string | undefined>} the content when readable.
 */
async function readTextIfPresent(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Pick a plausible GitHub token out of a helper's answer.
 *
 * The shape check only rejects obviously wrong values: GitHub-hosted and
 * enterprise tokens differ, so no prefix is required.
 * @param {unknown} value - candidate.
 * @returns {string | undefined} the token when it looks usable.
 */
function plausibleToken(value) {
  const token = typeof value === 'string' ? value.trim() : ''
  if (token.length < 20 || token.length > 255) return undefined
  if (/[\s"'`]/u.test(token)) return undefined
  return token
}

/**
 * Parse a `~/.git-credentials` document for a github.com entry.
 *
 * `git credential fill` already consults configured helpers; this covers a
 * plaintext store written with an explicit `--file` that no helper reads.
 * @param {string} document - file content.
 * @returns {{ token: string, login?: string } | undefined} the first usable credential.
 */
export function parseCredentialStore(document) {
  for (const line of String(document ?? '').split(/\r?\n/u)) {
    const match = /^\s*https?:\/\/(?:([^:@/\s]+)(?::([^@/\s]+))?@)?github\.com\/?\s*$/u.exec(line)
    if (match === null) continue
    const token = plausibleToken(match[2] === undefined ? undefined : decodeURIComponent(match[2]))
    if (token !== undefined) return { token, ...(match[1] === undefined ? {} : { login: decodeURIComponent(match[1]) }) }
  }
  return undefined
}

/**
 * Parse a `.netrc` document for a github.com machine entry.
 * @param {string} document - file content.
 * @returns {{ token: string, login?: string } | undefined} the first usable credential.
 */
export function parseNetrc(document) {
  const tokens = String(document ?? '').split(/\s+/u).filter(Boolean)
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] !== 'machine' || tokens[index + 1] !== 'github.com') continue
    let login
    let password
    for (let cursor = index + 2; cursor < tokens.length && tokens[cursor] !== 'machine'; cursor += 1) {
      if (tokens[cursor] === 'login') login = tokens[cursor + 1]
      if (tokens[cursor] === 'password') password = tokens[cursor + 1]
    }
    const token = plausibleToken(password)
    if (token !== undefined) return { token, ...(login === undefined ? {} : { login }) }
  }
  return undefined
}

/**
 * Find a GitHub token this machine already holds.
 *
 * Sources, in order: the configured git credential helper (Git Credential
 * Manager, `store`, …), a plaintext `~/.git-credentials`, the `gh` CLI, and
 * `.netrc`. Every helper runs non-interactively with a deadline, so a missing or
 * expired credential fails here instead of prompting or hanging.
 * @param {{ env?: NodeJS.ProcessEnv }} [options] - environment overrides.
 * @returns {Promise<{ token: string, source: string, login?: string } | undefined>} the first usable credential.
 */
export async function discoverToken(options = {}) {
  const env = options.env ?? process.env
  const home = text(env.USERPROFILE) ?? text(env.HOME) ?? os.homedir()

  const filled = await runWithInput('git', ['credential', 'fill'], 'protocol=https\nhost=github.com\n\n', {
    env: {
      GCM_INTERACTIVE: 'never',
      GCM_GUI_PROMPT: 'false',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
    },
    timeoutMs: 8000,
  })
  if (filled.ok) {
    const token = plausibleToken(/^password=(.+)$/mu.exec(filled.stdout)?.[1])
    if (token !== undefined) {
      const login = /^username=(.+)$/mu.exec(filled.stdout)?.[1]?.trim()
      return { token, source: 'git-credential', ...(login === undefined ? {} : { login }) }
    }
  }

  const stored = parseCredentialStore(await readTextIfPresent(path.join(home, '.git-credentials')))
  if (stored !== undefined) return { ...stored, source: 'git-credentials-file' }

  const gh = await runWithInput('gh', ['auth', 'token'], '', { timeoutMs: 6000 })
  const ghToken = gh.ok ? plausibleToken(gh.stdout) : undefined
  if (ghToken !== undefined) return { token: ghToken, source: 'gh-cli' }

  for (const name of ['.netrc', '_netrc']) {
    const netrc = parseNetrc(await readTextIfPresent(path.join(home, name)))
    if (netrc !== undefined) return { ...netrc, source: 'netrc' }
  }

  return undefined
}

/**
 * Ask GitHub which account a token belongs to.
 * @param {string} token - access token.
 * @param {unknown} rawConfig - the plugin row's configuration value.
 * @returns {Promise<{ login: string }>} the authenticated account.
 */
export async function verifyToken(token, rawConfig) {
  const settings = resolveSettings(rawConfig)
  return whoAmI({ ...settings, proxy: await resolveProxy(settings) }, token)
}

/**
 * Normalise a repository URL for comparison.
 * @param {string} value - remote URL.
 * @returns {string} a comparable form.
 */
function normalizeRemote(value) {
  return String(value ?? '')
    .trim()
    .replace(/^git@([^:]+):/u, 'https://$1/')
    .replace(/\.git$/u, '')
    .replace(/\/+$/u, '')
    .toLowerCase()
}

/** File names whose contents usually carry credentials. */
const SENSITIVE_BASENAMES = new Set(['.env', '.npmrc', '.netrc', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'secrets.json'])

/** Extensions whose contents usually carry credentials. */
const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks']

/** `.env` variants that intentionally hold no secret. */
const SAFE_ENV_SUFFIXES = ['.example', '.sample', '.template', '.dist']

/**
 * Whether a repository-relative path looks like it carries a secret.
 * @param {string} value - path from `git status`.
 * @returns {boolean} true when publishing it should be refused by default.
 */
function isSensitivePath(value) {
  const name = String(value).replace(/\\/gu, '/').split('/').pop() ?? ''
  const lower = name.toLowerCase()
  if (lower.startsWith('.env')) return !SAFE_ENV_SUFFIXES.some(suffix => lower.endsWith(suffix))
  if (SENSITIVE_BASENAMES.has(lower)) return true
  return SENSITIVE_EXTENSIONS.some(extension => lower.endsWith(extension))
}

/**
 * List the paths a publish would commit, before staging anything.
 *
 * `git status` already applies the ignore rules, so this is exactly the set
 * `git add -A` would pick up.
 * @param {string} directory - repository directory.
 * @returns {Promise<string[]>} repository-relative paths.
 */
async function pendingChanges(directory) {
  const result = await git(directory, ['-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=all'])
  if (!result.ok) return []
  return result.stdout.split('\n')
    .map(line => line.slice(3).trim())
    .filter(line => line.length > 0)
    .map(line => (line.includes(' -> ') ? line.split(' -> ').pop() ?? line : line))
    .map(line => line.replace(/^"(.*)"$/u, '$1'))
}

/**
 * Create the repository for one project directory and push every tracked file.
 * @param {{ directory: string, config?: unknown, token?: string, env?: NodeJS.ProcessEnv }} options - the request.
 * @returns {Promise<{ text: string, url: string, repo: string, branch: string, created: boolean, files: number }>} summary.
 */
export async function publishProject(options) {
  const settings = resolveSettings(options.config, options.env ?? process.env)
  const directory = path.resolve(String(options.directory ?? ''))
  if (!(await isDirectory(directory))) {
    throw new PublishError(`目录不存在：${directory}`)
  }
  const token = options.token ?? settings.token
  if (token === undefined) {
    throw new PublishError('未配置 GitHub token。请到「设置 → GitHub」保存 token，或在插件配置 / 环境变量 DSH_GITHUB_TOKEN 中提供。')
  }

  // One proxy decision serves the API calls and the push, so a slow link is
  // explained by the same URL in every error message.
  const proxy = await resolveProxy(settings, options.env ?? process.env)
  const network = { ...settings, proxy }
  const account = await whoAmI(network, token)
  const owner = settings.owner ?? account.login
  const inspection = await inspectProject(directory)
  const repoName = toRepoName(settings.repoName ?? inspection.packageJson?.name ?? path.basename(directory))
  const description = settings.description
    ?? (typeof inspection.packageJson?.description === 'string' && inspection.packageJson.description.trim().length > 0
      ? inspection.packageJson.description.trim()
      : `${repoName} 项目`)
  const notes = []

  // Validation runs before anything is written, committed, or created on GitHub:
  // a refused publish must not leave a stray repository or new files behind.
  const originUrl = `${settings.webBase}/${owner}/${repoName}.git`
  if (inspection.hasGit) {
    const existing = await git(directory, ['remote', 'get-url', 'origin'])
    const configured = existing.ok ? existing.stdout.trim() : ''
    if (configured.length > 0 && normalizeRemote(configured) !== normalizeRemote(originUrl)) {
      throw new PublishError(`该目录的 origin 已指向 ${normalizeRemote(configured)}，与目标仓库 ${originUrl} 不一致。请先移除 origin 或改用其他目录。`)
    }
  }
  if (inspection.names.length === 0) {
    throw new PublishError('该目录是空的，没有可发布的文件。')
  }

  if (settings.readme && !inspection.hasReadme) {
    await fs.writeFile(path.join(directory, 'README.md'), renderReadme(inspection, directory, repoName, settings.description), 'utf8')
    notes.push('已生成 README.md')
  }
  if (settings.gitignore && !inspection.hasGitignore) {
    await fs.writeFile(path.join(directory, '.gitignore'), renderGitignore(inspection), 'utf8')
    notes.push('已生成 .gitignore')
  }

  const hadRepository = inspection.hasGit
  if (!hadRepository) {
    const init = await git(directory, ['init', '-b', settings.branch])
    if (!init.ok) await mustGit(directory, ['init'])
  }
  // `symbolic-ref` resolves the branch of a repository that has no commit yet,
  // where `rev-parse --abbrev-ref HEAD` fails on the unborn branch.
  const currentBranch = hadRepository
    ? ((await git(directory, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim()
      || (await git(directory, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
      || settings.branch)
    : settings.branch

  // Files that would be committed, read before staging so a refusal changes
  // nothing: ignored content is already absent from this list.
  const changes = await pendingChanges(directory)
  if (!settings.allowSensitive) {
    const sensitive = changes.filter(isSensitivePath)
    if (sensitive.length > 0) {
      throw new PublishError(`检测到可能含密钥的文件，已取消发布：${sensitive.slice(0, 8).join('、')}`
        + `${sensitive.length > 8 ? ` 等 ${sensitive.length} 个` : ''}。请把它们写入 .gitignore 后重试，或在插件配置里设置 allowSensitive: true 强制发布。`)
    }
    const dependencies = changes.filter(name => /(^|\/)node_modules\//u.test(name))
    if (dependencies.length > 0) {
      throw new PublishError(`目录里的 node_modules 会被一起提交（${changes.length} 个文件），已取消发布。请把它加入 .gitignore 后重试。`)
    }
  }

  await mustGit(directory, ['add', '-A'])
  const staged = await mustGit(directory, ['diff', '--cached', '--name-only'])
  const stagedCount = staged.length === 0 ? 0 : staged.split('\n').filter(line => line.trim().length > 0).length
  const hasCommits = (await git(directory, ['rev-parse', '--verify', 'HEAD'])).ok
  if (stagedCount > 0) {
    const identity = {
      GIT_AUTHOR_NAME: settings.userName ?? 'DSH GitHub Publisher',
      GIT_AUTHOR_EMAIL: settings.userEmail ?? `${account.login}@users.noreply.github.com`,
      GIT_COMMITTER_NAME: settings.userName ?? 'DSH GitHub Publisher',
      GIT_COMMITTER_EMAIL: settings.userEmail ?? `${account.login}@users.noreply.github.com`,
    }
    const message = settings.commitMessage ?? (hasCommits ? 'chore: 更新项目文件（DSH 自动发布）' : 'chore: 初始化仓库（DSH 自动发布）')
    await mustGit(directory, ['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', message], identity)
  } else if (!hasCommits) {
    throw new PublishError('该目录没有可提交的文件（只有被忽略的内容），已取消发布。')
  }

  // The remote repository is created only once there is a commit to push.
  const repository = await ensureRepository(network, token, account.login, owner, repoName, description)
  const remoteUrl = await git(directory, ['remote', 'get-url', 'origin'])
  if (!(remoteUrl.ok && remoteUrl.stdout.trim().length > 0)) {
    await mustGit(directory, ['remote', 'add', 'origin', originUrl])
  }

  const pushArgs = proxy === undefined
    ? ['-c', 'credential.helper=', 'push', '--set-upstream', 'origin', `HEAD:refs/heads/${currentBranch}`]
    : ['-c', `http.proxy=${proxy.url}`, '-c', `https.proxy=${proxy.url}`, '-c', 'credential.helper=', 'push', '--set-upstream', 'origin', `HEAD:refs/heads/${currentBranch}`]
  const push = await git(directory, pushArgs, pushEnvironment(settings, token))
  if (!push.ok) {
    const reason = oneLine(push.stderr, 600)
    throw new PublishError(`推送失败${proxy === undefined ? '' : `（代理 ${proxy.url}）`}：${reason}${/repository not found|403|denied/iu.test(reason) ? '（token 需要 repo 写权限，且不能是只读的 fine-grained token）' : ''}`)
  }

  const facts = [
    `${repository.created ? '已新建' : '已存在'}仓库 ${repository.fullName}`,
    `分支 ${currentBranch}`,
    stagedCount > 0 ? `提交 ${stagedCount} 个文件` : '无新变更',
    ...notes,
    ...(repository.topicsApplied ? ['已设置仓库标签'] : []),
    ...(proxy === undefined ? [] : [`代理 ${proxy.url}`]),
  ]
  const text = [`已发布：${repository.htmlUrl}`, facts.join(' · ')].join('\n')
  return { text, url: repository.htmlUrl, repo: repository.fullName, branch: currentBranch, created: repository.created, files: stagedCount }
}
