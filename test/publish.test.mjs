/** End-to-end check of the publish core against a fake GitHub API and a local bare remote. */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { publishProject, PublishError, resolveSettings, discoverToken, parseCredentialStore, parseNetrc, verifyToken, parseProxyUrl, resolveProxy } from '../publish.js'

const run = promisify(execFile)
const root = path.join(os.tmpdir(), `dsh-ghp-${Date.now()}`)
const projectDir = path.join(root, 'demo-project')
const remoteRoot = path.join(root, 'remotes')
const bareDir = path.join(remoteRoot, 'tester', 'demo-project.git')
const requests = []
let failNextCreate
let createMode = 'created'

const started = Date.now()
const report = (label, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''} (+${Date.now() - started}ms)`)

async function git(cwd, args) {
  const { stdout } = await run('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  return stdout.trim()
}

await fs.mkdir(path.join(projectDir, 'src'), { recursive: true })
await fs.mkdir(path.dirname(bareDir), { recursive: true })
await fs.writeFile(path.join(projectDir, 'package.json'), JSON.stringify({
  name: 'demo-project',
  description: '演示项目',
  scripts: { dev: 'vite' },
  devDependencies: { vite: '^5.0.0', react: '^18.0.0' },
}, undefined, 2))
await fs.writeFile(path.join(projectDir, 'src', 'main.js'), 'console.log(1)\n')
await fs.mkdir(path.join(projectDir, 'node_modules', 'junk'), { recursive: true })
await fs.writeFile(path.join(projectDir, 'node_modules', 'junk', 'x.js'), 'x\n')
await run('git', ['init', '--bare', bareDir], { encoding: 'utf8' })

const webBase = pathToFileURL(remoteRoot).href.replace(/\/$/u, '')
const server = http.createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  const route = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
  requests.push({ method: request.method, route, body })
  const send = (status, payload) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(payload))
  }
  if (route === '/user') return send(200, { login: 'tester' })
  if (route === '/user/repos' && request.method === 'POST') {
    if (failNextCreate !== undefined) {
      const status = failNextCreate
      failNextCreate = undefined
      return send(status, { message: 'nope' })
    }
    if (createMode === 'exists') {
      createMode = 'created'
      return send(422, {
        message: 'Repository creation failed.',
        errors: [{ resource: 'Repository', code: 'custom', field: 'name', message: 'name already exists on this account' }],
      })
    }
    return send(201, { html_url: `${webBase}/tester/demo-project` })
  }
  if (route.startsWith('/repos/')) return send(200, { html_url: `${webBase}/tester/demo-project` })
  return send(404, { message: 'Not Found' })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const apiBase = `http://127.0.0.1:${server.address().port}`
const config = { token: 'fake-token', owner: 'tester', apiBase, webBase }

try {
  const first = await publishProject({ directory: projectDir, config, env: {} })
  report('first publish returns a link', first.url.endsWith('/tester/demo-project'), first.url)
  report('repository reported as created', first.created === true)
  report('README generated', (await fs.readFile(path.join(projectDir, 'README.md'), 'utf8')).includes('# demo-project'))
  const ignore = await fs.readFile(path.join(projectDir, '.gitignore'), 'utf8')
  report('.gitignore generated with node rules', ignore.includes('node_modules/'))
  report('bare remote received main', (await git(bareDir, ['rev-parse', '--verify', 'refs/heads/main'])).length > 0)
  report('remote tracks committed README', (await git(bareDir, ['show', 'main:README.md'])).includes('# demo-project'))
  report('node_modules not committed', (await git(bareDir, ['ls-tree', '-r', '--name-only', 'main'])).includes('node_modules') === false)
  report('remote origin is the clean URL', (await git(projectDir, ['remote', 'get-url', 'origin'])) === `${webBase}/tester/demo-project.git`)
  report('no token in git config', (await fs.readFile(path.join(projectDir, '.git', 'config'), 'utf8')).includes('fake-token') === false)

  const second = await publishProject({ directory: projectDir, config, env: {} })
  report('second publish reports no new files', second.files === 0, `files=${second.files}`)

  createMode = 'exists'
  const third = await publishProject({ directory: projectDir, config, env: {} })
    report('existing repository is reused', third.created === false)

  // Topics make a public plugin findable; they ride along with creation and are
  // pushed onto an already existing repository.
  const topicDir = path.join(root, 'topic-project')
  await fs.mkdir(topicDir, { recursive: true })
  await fs.mkdir(path.join(remoteRoot, 'tester'), { recursive: true })
  await run('git', ['init', '--bare', path.join(remoteRoot, 'tester', 'topic-project.git')], { encoding: 'utf8' })
  await fs.writeFile(path.join(topicDir, 'index.js'), 'export const topic = 1\n', 'utf8')
  await fs.writeFile(path.join(topicDir, 'package.json'), JSON.stringify({ name: 'topic-project', description: '标签测试' }), 'utf8')
  const withTopics = await publishProject({
    directory: topicDir,
    config: { ...config, repoName: 'topic-project', topics: 'Dsh-Plugin, github' },
    env: {},
  })
  const bodyOf = (entry) => { try { return JSON.parse(entry?.body ?? '') } catch { return undefined } }
  const topicCreation = requests.filter(entry => entry.route === '/user/repos' && bodyOf(entry)?.name === 'topic-project').pop()
  report('topics are normalised and sent with the creation body',
    JSON.stringify(bodyOf(topicCreation)?.topics) === '["dsh-plugin","github"]',
    JSON.stringify(bodyOf(topicCreation)?.topics))
  createMode = 'exists'
  const reusedTopics = await publishProject({
    directory: topicDir,
    config: { ...config, repoName: 'topic-project', topics: 'dsh-plugin,deepseek-harness' },
    env: {},
  })
  const topicUpdate = requests.filter(entry => entry.route === '/repos/tester/topic-project/topics').pop()
  report('an existing repository receives the topic update',
    topicUpdate?.method === 'PUT' && JSON.stringify(bodyOf(topicUpdate)?.names) === '["dsh-plugin","deepseek-harness"]',
    topicUpdate?.method + ' ' + topicUpdate?.route + ' ' + JSON.stringify(bodyOf(topicUpdate)))
  report('the summary mentions the topic update', reusedTopics.text.includes('已设置仓库标签'), reusedTopics.text)

  failNextCreate = 401
  let unauthorized = ''
  try { await publishProject({ directory: projectDir, config, env: {} }) } catch (error) { unauthorized = error.message }
  report('401 produces an actionable message', unauthorized.includes('token'), unauthorized)

  let missing = ''
  try {
    await publishProject({ directory: path.join(root, 'nope'), config, env: {} })
  } catch (error) { missing = error.message }
  report('missing directory is rejected', missing.includes('目录不存在'), missing)

  const noToken = resolveSettings({ owner: 'x' }, {})
  report('missing token resolves to undefined', noToken.token === undefined)
  let tokenError = ''
  try { await publishProject({ directory: projectDir, config: { owner: 'x', apiBase }, env: {} }) } catch (error) { tokenError = error.message }
  report('missing token is reported', tokenError.includes('token'), tokenError)

  const created = requests.filter(entry => entry.route === '/user/repos')
  report('creation sent private by default', created.length > 0 && JSON.parse(created[0].body).private === true, created[0]?.body)
  report('creation body names the project', created.length > 0 && JSON.parse(created[0].body).name === 'demo-project')

  // A directory holding credentials is refused before any repository exists.
  // It ships its own .gitignore that does not cover .env, which is the case the
  // preflight exists for: a generated .gitignore would already exclude it.
  const secretDir = path.join(root, 'secret-project')
  await fs.mkdir(path.join(secretDir, 'src'), { recursive: true })
  await fs.mkdir(path.dirname(path.join(remoteRoot, 'tester', 'secret-project.git')), { recursive: true })
  await run('git', ['init', '--bare', path.join(remoteRoot, 'tester', 'secret-project.git')], { encoding: 'utf8' })
  await fs.writeFile(path.join(secretDir, 'package.json'), JSON.stringify({ name: 'secret-project' }))
  await fs.writeFile(path.join(secretDir, '.gitignore'), 'node_modules/\n')
  await fs.writeFile(path.join(secretDir, '.env'), 'TOKEN=abc\n')
  await fs.writeFile(path.join(secretDir, '.env.example'), 'TOKEN=\n')
  const beforeSecret = requests.filter(entry => entry.route === '/user/repos').length
  let secretError = ''
  try { await publishProject({ directory: secretDir, config, env: {} }) } catch (error) { secretError = error.message }
  report('a tracked .env file is refused', secretError.includes('.env') && secretError.includes('已取消发布'), secretError)
  report('the refusal avoids creating a repository',
    requests.filter(entry => entry.route === '/user/repos').length === beforeSecret)
  report('the refused directory has no commit yet',
    (await run('git', ['rev-parse', '--verify', 'HEAD'], { cwd: secretDir, encoding: 'utf8' }).then(() => true, () => false)) === false)
  const forced = await publishProject({ directory: secretDir, config: { ...config, allowSensitive: true }, env: {} })
  report('allowSensitive publishes anyway', forced.repo === 'tester/secret-project', forced.repo)

  // An origin pointing at another repository stops the publish before side effects.
  const conflictDir = path.join(root, 'conflict-project')
  await fs.mkdir(conflictDir, { recursive: true })
  await fs.writeFile(path.join(conflictDir, 'index.html'), '<html></html>')
  await run('git', ['init', '-b', 'main'], { cwd: conflictDir, encoding: 'utf8' })
  await run('git', ['remote', 'add', 'origin', 'https://github.com/other/repo.git'], { cwd: conflictDir, encoding: 'utf8' })
  const beforeConflict = requests.filter(entry => entry.route === '/user/repos').length
  let conflictError = ''
  try { await publishProject({ directory: conflictDir, config, env: {} }) } catch (error) { conflictError = error.message }
  report('a conflicting origin is refused', conflictError.includes('origin') && conflictError.includes('other/repo'), conflictError)
  report('the conflict creates no repository',
    requests.filter(entry => entry.route === '/user/repos').length === beforeConflict)
  report('the conflict writes no drafts', (await fs.readdir(conflictDir)).includes('README.md') === false)

  const emptyDir = path.join(root, 'empty-project')
  await fs.mkdir(emptyDir, { recursive: true })
  let emptyError = ''
  try { await publishProject({ directory: emptyDir, config, env: {} }) } catch (error) { emptyError = error.message }
  report('an empty directory is refused', emptyError.includes('空的'), emptyError)

  // Credential adoption: the parsing halves are pure and the discovery probe runs
  // against this machine, so its absence is reported as skipped rather than failed.
  const stored = parseCredentialStore([
    'https://someone:ghp_TESTONLY_00000000@gitlab.com',
    'https://octocat:gho_TESTONLY_11111111@github.com',
  ].join('\n'))
  report('a plaintext git-credential entry is parsed', stored?.token.startsWith('gho_') === true && stored.login === 'octocat', JSON.stringify(stored?.login))
  report('non-GitHub hosts are ignored', parseCredentialStore('https://x:ghp_TESTONLY_22222222@example.com') === undefined)
  const netrc = parseNetrc('machine example.com login a password b\nmachine github.com login octocat password ghp_TESTONLY_33333333\n')
  report('a .netrc github entry is parsed', netrc?.token.startsWith('ghp_') === true && netrc.login === 'octocat')
  report('a .netrc without github is ignored', parseNetrc('machine example.com login a password b') === undefined)
  const discovered = await discoverToken({ env: { ...process.env } })
  if (discovered === undefined) {
    console.log('SKIP  this machine holds no discoverable GitHub credential')
  } else {
    report('discovery finds a plausible local credential',
      discovered.token.length >= 20 && !/\s/u.test(discovered.token) && typeof discovered.source === 'string',
      `source=${discovered.source} len=${discovered.token.length}`)
    report('discovery keeps the token out of its other fields',
      !discovered.source.includes(discovered.token)
      && !String(discovered.login ?? '').includes(discovered.token))
    const account = await verifyToken(discovered.token, { apiBase })
    report('the discovered credential verifies through the plugin path', account.login === 'tester', account.login)
  }

  // Proxy support: URL parsing, precedence, and a real proxied publish.
  const parsed = parseProxyUrl('http://127.0.0.1:8080')
  report('a proxy URL is parsed', parsed?.host === '127.0.0.1' && parsed.port === 8080 && parsed.url === 'http://127.0.0.1:8080')
  report('a bare host:port is accepted', parseProxyUrl('127.0.0.1:7890')?.port === 7890)
  report('proxy credentials are carried', parseProxyUrl('http://user:secret@10.0.0.1:8080')?.auth === 'user:secret')
  report('a non-HTTP proxy is rejected', parseProxyUrl('socks5://127.0.0.1:7890') === undefined)
  report('an empty proxy is rejected', parseProxyUrl('') === undefined)
  report('explicit config outranks the environment',
    (await resolveProxy({ proxy: 'http://10.1.1.1:3128', proxyAuto: true }, { HTTPS_PROXY: 'http://10.2.2.2:3128' }))?.source === 'config')
  report('the environment is used when unset',
    (await resolveProxy({ proxyAuto: true }, { HTTPS_PROXY: 'http://10.2.2.2:3128' }))?.source === 'environment')
  report('proxy: "direct" bypasses every source',
    (await resolveProxy({ proxy: 'direct', proxyAuto: true }, { HTTPS_PROXY: 'http://10.2.2.2:3128' })) === undefined)
  const detected = await resolveProxy({ proxyAuto: true }, {})
  if (detected === undefined) console.log('SKIP  git has no http.proxy configured on this machine')
  else report('git\'s own proxy is adopted', detected.source === 'git-config' && detected.port > 0, `${detected.url} (${detected.source})`)

  // A proxied publish must reach the proxy, never the API origin directly.
  const proxied = []
  const proxyServer = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const target = new URL(request.url ?? '/', 'http://127.0.0.1')
    proxied.push({ method: request.method, url: request.url, authorization: request.headers.authorization })
    response.writeHead(target.pathname === '/user' ? 200 : 201, { 'content-type': 'application/json' })
    response.end(JSON.stringify(target.pathname === '/user'
      ? { login: 'tester' }
      : { html_url: `${webBase}/tester/demo-project` }))
  })
  await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve))
  const proxyConfig = { ...config, proxy: `http://127.0.0.1:${proxyServer.address().port}` }
  const directBefore = requests.length
  const viaProxy = await publishProject({ directory: projectDir, config: proxyConfig, env: {} })
  proxyServer.close()
  report('a proxied publish succeeds', viaProxy.repo === 'tester/demo-project')
  report('requests went through the proxy in absolute form',
    proxied.length >= 2 && proxied.every(entry => String(entry.url).startsWith('http://127.0.0.1:')), proxied.map(entry => entry.url).join(' '))
  report('the API origin received nothing directly', requests.length === directBefore)
  report('the proxy saw the bearer token, the origin did not',
    proxied.every(entry => String(entry.authorization ?? '').startsWith('Bearer ')))

  const off = await import('../index.js')
  let offRegistered
  const tunnels = []
  const tunnelProxy = http.createServer((request, response) => {
    response.writeHead(405).end()
  })
  tunnelProxy.on('connect', (request, socket) => {
    tunnels.push(request.url)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  await new Promise(resolve => tunnelProxy.listen(0, '127.0.0.1', resolve))
  let tunnelError = ''
  try {
    await publishProject({
      directory: projectDir,
      config: { ...config, apiBase: 'https://api.github.com', proxy: `http://127.0.0.1:${tunnelProxy.address().port}` },
      env: {},
    })
  } catch (error) { tunnelError = error.message }
  tunnelProxy.close()
  report('an HTTPS target opens a CONNECT tunnel to the API host',
    tunnels.includes('api.github.com:443'), tunnels.join(','))
  report('a broken tunnel is reported with the proxy address',
    tunnelError.includes('api.github.com') && tunnelError.includes('127.0.0.1'), tunnelError)
  const offCtx = {
    effect: (run) => { const dispose = run(); return () => dispose?.() },
    inject: undefined,
    get: () => undefined,
    logger: { warn: () => {}, info: () => {} },
    commands: { register: (definition) => { offRegistered = definition; return () => {} } },
  }
  off.apply(offCtx, { owner: 'tester', apiBase, webBase, autoDiscover: false })
  const noTokenResult = await offRegistered.handler({ rawInput: projectDir, attachments: [], signal: new AbortController().signal })
  report('with autoDiscover off and nothing stored, the command asks for a token',
    noTokenResult.kind === 'error' && noTokenResult.text.includes('设置 → GitHub'), noTokenResult.text)

  // A token supplied outside the config, as the credential record is.
  const viaOption = await publishProject({ directory: projectDir, config: { owner: 'tester', apiBase, webBase }, token: 'fake-token', env: {} })
  report('token can arrive from the credential record', viaOption.repo === 'tester/demo-project')
  const viaEnv = await publishProject({ directory: projectDir, config: { owner: 'tester', apiBase, webBase }, env: { DSH_GITHUB_TOKEN: 'fake-token' } })
  report('token can arrive from the environment', viaEnv.repo === 'tester/demo-project')

  // The Host command handler is the exact path the Workspace menu action uses.
  const { apply, inject, COMMAND_NAME } = await import('../index.js')
  report('host plugin injects only the command registry', JSON.stringify(inject) === '["commands"]', JSON.stringify(inject))
  let registered
  const registrations = {}
  let editedConfig
  const editor = { edit: async (_entry, update) => { editedConfig = update({ owner: 'tester' }); return editedConfig } }
  const hostCtx = {
    effect: (runEffect) => { const dispose = runEffect(); return () => dispose?.() },
    fiber: { entry: { id: 'github-publish' } },
    get: (name) => {
      if (name === 'credentials') return { resolve: async () => ({ value: 'fake-token', source: 'file' }) }
      if (name === 'configEditor') return editor
      return undefined
    },
    logger: { warn: () => {}, info: () => {} },
    commands: {
      register: (definition) => {
        registered = definition
        registrations[definition.name] = definition
        return () => {}
      },
    },
  }
  apply(hostCtx, { owner: 'tester', apiBase, webBase })

  // The settings page reads and writes configuration through this command.
  const configCommand = registrations['github-config']
  report('host registers the configuration command', configCommand !== undefined && configCommand.recordInput === false)
  const statusRun = await configCommand.handler({ rawInput: 'status', attachments: [], signal: new AbortController().signal })
  const statusValue = statusRun.kind === 'success' ? JSON.parse(statusRun.text) : undefined
  report('status reports the effective proxy and visibility',
    (statusValue?.proxySource === 'git-config' || statusValue?.proxy === null)
    && statusValue.visibility === 'private' && statusValue.configurable === true,
    JSON.stringify(statusValue))
  const setRun = await configCommand.handler({ rawInput: 'set proxy=http://127.0.0.1:3128 visibility=public owner=octocat', attachments: [], signal: new AbortController().signal })
  report('a set writes one configuration edit',
    setRun.kind === 'success' && editedConfig?.proxy === 'http://127.0.0.1:3128'
    && editedConfig?.visibility === 'public' && editedConfig?.owner === 'octocat',
    JSON.stringify(editedConfig))
  report('a saved set answers with the new state',
    setRun.kind === 'success' && JSON.parse(setRun.text).saved === true && JSON.parse(setRun.text).visibility === 'public')
  const clearing = await configCommand.handler({ rawInput: 'set proxy= owner=', attachments: [], signal: new AbortController().signal })
  report('an empty value clears a field', clearing.kind === 'success' && editedConfig?.proxy === null && editedConfig?.owner === null, JSON.stringify(editedConfig))
  const badProxy = await configCommand.handler({ rawInput: 'set proxy=socks5://127.0.0.1:1080', attachments: [], signal: new AbortController().signal })
  report('an unsupported proxy is refused', badProxy.kind === 'error' && badProxy.text.includes('proxy'), badProxy.text)
  const badKey = await configCommand.handler({ rawInput: 'set nope=1', attachments: [], signal: new AbortController().signal })
  report('an unknown field is refused', badKey.kind === 'error' && badKey.text.includes('nope'), badKey.text)
  const noEditorCtx = { ...hostCtx, get: (name) => (name === 'credentials' ? hostCtx.get(name) : undefined) }
  const withoutEditor = await (() => {
    let definitions
    const scoped = { ...noEditorCtx, commands: { register: (definition) => { definitions = definitions ?? {}; definitions[definition.name] = definition; return () => {} } } }
    apply(scoped, { owner: 'tester', apiBase, webBase })
    return definitions['github-config'].handler({ rawInput: 'set visibility=public', attachments: [], signal: new AbortController().signal })
  })()
  report('a deployment without a config editor explains itself',
    withoutEditor.kind === 'error' && withoutEditor.text.includes('cordis.patch.yml'), withoutEditor.text)
  report('host registers the publish command', registered?.name === COMMAND_NAME && typeof registered.handler === 'function')
  const outcome = await registered.handler({ rawInput: ` ${projectDir} `, attachments: [], signal: new AbortController().signal })
  report('command succeeds through the stored credential',
    outcome.kind === 'success' && outcome.text.includes('/tester/demo-project'), outcome.text)
  const usage = await registered.handler({ rawInput: '', attachments: [], signal: new AbortController().signal })
  report('command without a path explains its usage', usage.kind === 'error' && usage.text.includes('用法'), usage.text)
  const missingDir = await registered.handler({ rawInput: path.join(root, 'absent'), attachments: [], signal: new AbortController().signal })
  report('command reports a missing directory as an error result', missingDir.kind === 'error' && missingDir.text.includes('目录不存在'), missingDir.text)
} catch (error) {
  console.log('FAIL unexpected', error instanceof PublishError ? `PublishError: ${error.message}` : error)
} finally {
  server.close()
  await fs.rm(root, { recursive: true, force: true }).catch(() => {})
  console.log('temp removed', root)
  process.exit(0)
}
