/**
 * Host half of the GitHub publisher bundle.
 *
 * Registers one human command that publishes a project directory to GitHub, and
 * adopts a GitHub token this machine already holds (git credential helper,
 * `~/.git-credentials`, the `gh` CLI, or `.netrc`) so the operator does not have
 * to paste one. The client's Workspace menu and settings page both reach this
 * half through existing Remote surfaces.
 *
 * @module dsh-github-publish
 */

import { discoverToken, parseProxyUrl, publishProject, PublishError, resolveProxy, resolveSettings, verifyToken } from './publish.js'

/** The command registry is the only required Host service. */
export const inject = ['commands']

/** Slash-command name; the client's menu action reuses it verbatim. */
export const COMMAND_NAME = 'publish-github'

/** Slash-command the settings page uses to read and write the plugin configuration. */
export const CONFIG_COMMAND_NAME = 'github-config'

/** Configuration keys the settings page may write, with their value check. */
const CONFIG_FIELDS = {
  proxy: (value) => value === 'direct' || value === '' || parseProxyUrl(value) !== undefined,
  visibility: (value) => value === 'private' || value === 'public',
  owner: (value) => value === '' || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u.test(value),
  autoDiscover: (value) => value === 'true' || value === 'false',
}

/**
 * Credential reference the settings page writes and publishing reads.
 *
 * The same name is a documented environment fallback, so an operator can supply
 * the token either way and the settings page can report what is stored.
 */
export const CREDENTIAL_REF = 'DSH_GITHUB_TOKEN'

/**
 * Read the token a store already holds.
 * @param {{ resolve: (ref: string) => Promise<{ value?: string } | undefined> }} credentials - Host credential service.
 * @returns {Promise<string | undefined>} the stored token, when present.
 */
async function storedToken(credentials) {
  try {
    const hit = await credentials.resolve(CREDENTIAL_REF)
    const value = typeof hit?.value === 'string' ? hit.value.trim() : ''
    return value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Resolve the token from configuration, then the stored credential, then the
 * environment, then a credential this machine already holds.
 *
 * The stored credential outranks the environment because the settings page is the
 * operator's most recent explicit choice. A discovered token is verified and then
 * persisted, so the decision is made once and later runs read it from the store.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {unknown} config - the plugin row's configuration value.
 * @returns {Promise<string | undefined>} the token, when one is available.
 */
async function resolveToken(ctx, config) {
  const configured = resolveSettings(config, {}).token
  if (configured !== undefined) return configured

  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    const stored = await storedToken(credentials)
    if (stored !== undefined) return stored
  }

  const fromEnvironment = resolveSettings(config).token
  if (fromEnvironment !== undefined) return fromEnvironment

  if (resolveSettings(config).autoDiscover === false) return undefined
  const found = await discoverToken()
  if (found === undefined) return undefined
  try {
    const account = await verifyToken(found.token, config)
    ctx.logger?.info?.(`github-publish: adopted the local ${found.source} token for @${account.login}`)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`github-publish: the local ${found.source} credential did not verify: ${detail}`)
    return found.token
  }
  if (credentials !== undefined) {
    try {
      await credentials.set(CREDENTIAL_REF, found.token)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`github-publish: could not store the discovered token: ${detail}`)
    }
  }
  return found.token
}

/**
 * Adopt a locally held GitHub credential at activation, so the settings page and
 * the Workspace menu work without any manual setup.
 *
 * Runs only when nothing else supplies a token: configuration, the credential
 * store, and the environment keep their precedence. Failures stay silent beyond a
 * log line, and the publish path retries discovery, which covers a machine that
 * signs in to GitHub after Harness starts.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {unknown} config - the plugin row's configuration value.
 * @returns {Promise<void>} settles after the attempt.
 */
async function adoptLocalToken(ctx, config) {
  if (resolveSettings(config).autoDiscover === false) return
  if (resolveSettings(config, {}).token !== undefined) return
  if (resolveSettings(config).token !== undefined) return
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return
  if (await storedToken(credentials) !== undefined) return
  const found = await discoverToken()
  if (found === undefined) return
  const account = await verifyToken(found.token, config)
  await credentials.set(CREDENTIAL_REF, found.token)
  ctx.logger?.info?.(`github-publish: adopted the local ${found.source} token for @${account.login}`)
}

/**
 * Report the configuration the settings page shows, including the proxy that
 * would actually be used right now.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {unknown} config - the plugin row's configuration value.
 * @returns {Promise<Record<string, unknown>>} the status payload.
 */
async function configStatus(ctx, config) {
  const settings = resolveSettings(config)
  const proxy = await resolveProxy(settings)
  return {
    proxy: proxy?.url ?? null,
    proxyConfigured: settings.proxy ?? null,
    proxySource: proxy?.source ?? null,
    visibility: settings.visibility,
    owner: settings.owner ?? null,
    autoDiscover: settings.autoDiscover,
    credential: await credentialStatus(ctx),
    configurable: ctx.get('configEditor') !== undefined,
  }
}

/**
 * Describe the stored token without revealing it.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @returns {Promise<{ configured: boolean, stored: boolean, masked?: string }>} the credential view.
 */
async function credentialStatus(ctx) {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return { configured: false, stored: false }
  try {
    const info = await credentials.describe(CREDENTIAL_REF)
    return {
      configured: info?.configured === true,
      stored: info?.source === 'file',
      ...(typeof info?.masked === 'string' ? { masked: info.masked } : {}),
    }
  } catch {
    return { configured: false, stored: false }
  }
}

/**
 * Persist one settings-page edit into this plugin's profile configuration.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {Record<string, string>} updates - validated key/value pairs.
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>} the write outcome.
 */
async function writeConfig(ctx, updates) {
  const editor = ctx.get('configEditor')
  const entry = ctx.fiber?.entry
  if (editor === undefined || entry === undefined) {
    return { ok: false, message: '此部署没有配置编辑器，无法在界面里保存配置；请直接编辑 profile 的 cordis.patch.yml。' }
  }
  const next = {}
  for (const [key, value] of Object.entries(updates)) {
    const cleared = value === '' || value === 'default'
    next[key] = cleared ? null : key === 'autoDiscover' ? value === 'true' : value
  }
  try {
    await editor.edit(entry, (current) => ({ ...current, ...next }))
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * @param {Record<string, string>} updates - raw key/value pairs.
 * @returns {string} the first rejection reason, or an empty string when valid.
 */
function validateUpdates(updates) {
  const unknown = Object.keys(updates).filter(key => CONFIG_FIELDS[key] === undefined)
  if (unknown.length > 0) return `不支持的配置项：${unknown.join('、')}`
  for (const [key, value] of Object.entries(updates)) {
    if (!CONFIG_FIELDS[key](value)) return `配置项 ${key} 的值不合法：${value}`
  }
  return ''
}

/**
 * Register the publish command and adopt a local credential once.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {unknown} config - the plugin row's configuration value.
 * @returns {void}
 */
export function apply(ctx, config = {}) {
  ctx.effect(() => ctx.commands.register({
    name: CONFIG_COMMAND_NAME,
    description: '读取或写入 GitHub 发布插件的设置（代理、仓库可见性、账号/组织、自动读取凭据）',
    input: { hint: '[status | set <键>=<值> …]' },
    // Values can carry proxy credentials, so the invocation is not logged.
    recordInput: false,
    handler: async (invocation) => {
      const input = (invocation.rawInput ?? '').trim()
      if (input === '' || input === 'status') {
        return { kind: 'success', text: JSON.stringify(await configStatus(ctx, config)) }
      }
      if (!input.startsWith('set ')) {
        return { kind: 'error', text: `用法：/${CONFIG_COMMAND_NAME} [status | set <键>=<值> …]` }
      }
      const updates = {}
      for (const token of input.slice(4).trim().split(/\s+/u).filter(Boolean)) {
        const index = token.indexOf('=')
        if (index <= 0) return { kind: 'error', text: `无法解析：${token}（应为 键=值）` }
        updates[token.slice(0, index)] = token.slice(index + 1)
      }
      const rejection = validateUpdates(updates)
      if (rejection.length > 0) return { kind: 'error', text: rejection }
      const written = await writeConfig(ctx, updates)
      if (!written.ok) return { kind: 'error', text: `保存失败：${written.message}` }
      const status = await configStatus(ctx, { ...(config !== null && typeof config === 'object' ? config : {}), ...updates })
      return { kind: 'success', text: JSON.stringify({ ...status, saved: true }) }
    },
  }), 'github-publish: configuration command')

  ctx.effect(() => ctx.commands.register({
    name: COMMAND_NAME,
    description: '把项目目录发布到 GitHub：新建仓库、整理 README 与 .gitignore、提交并推送',
    input: { hint: '<项目目录>' },
    handler: async (invocation) => {
      const directory = (invocation.rawInput ?? '').trim()
        || invocation.agent?.session?.cwd
        || ''
      if (directory.length === 0) {
        return { kind: 'error', text: `用法：/${COMMAND_NAME} <项目目录>` }
      }
      try {
        const token = await resolveToken(ctx, config)
        const result = await publishProject({ directory, config, token })
        return { kind: 'success', text: result.text }
      } catch (error) {
        if (error instanceof PublishError) return { kind: 'error', text: error.message }
        const detail = error instanceof Error ? error.message : String(error)
        ctx.logger?.warn?.(`github-publish: ${directory} failed: ${detail}`)
        return { kind: 'error', text: `发布失败：${detail}` }
      }
    },
  }), 'github-publish: publish command')

  // Activation-time discovery needs the credential store, which may mount after
  // this plugin; the child fiber waits for it and stays inert without one.
  const adopt = () => {
    let cancelled = false
    void (async () => {
      try {
        if (!cancelled) await adoptLocalToken(ctx, config)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        ctx.logger?.warn?.(`github-publish: local credential discovery failed: ${detail}`)
      }
    })()
    return () => { cancelled = true }
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['credentials'], (scope) => { scope.effect(adopt, 'github-publish: adopt local token') })
  } else {
    ctx.effect(adopt, 'github-publish: adopt local token')
  }
}
