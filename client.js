/**
 * Client half of the GitHub publisher bundle.
 *
 * It contributes three surfaces over one Host command and one credential record:
 * a Workspace ellipsis action, a settings section that stores the account token,
 * and the section's navigation glyph. The token is written through the credentials
 * Remote namespace, so it never enters configuration files or session logs.
 */

window.__ModuleLoader__.load({
  id: '@local/github-publish',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'github-publish'
    /** Credential reference the settings page writes and the Host reads. */
    const CREDENTIAL = 'DSH_GITHUB_TOKEN'
    /** Key of the glyph this plugin registers into `contextMenu.icon`. */
    const ICON_KEY = 'github-publish.repo'
    /** Settings section identity shared by the page and its navigation glyph. */
    const SECTION = 'github'
    /** Host slash command the menu action executes. */
    const COMMAND = '/publish-github'
    /** Host slash command the settings page reads and writes configuration with. */
    const CONFIG_COMMAND = 'github-config'
    /** Longest wait for the credential read before the page reports an unknown state. */
    const READ_TIMEOUT_MS = 8000
    /** Longest wait for a browser-side token verification. */
    const VERIFY_TIMEOUT_MS = 8000

    const dictionaries = {
      zh: {
        'menu.createRepo': '新建 GitHub 仓库',
        'action.openRepo': '打开仓库',
        'notice.started': '正在发布「{name}」，首次推送可能需要几分钟…',
        'notice.busy': '这个工作区正在发布，请等这次完成。',
        'notice.success': '已发布到 GitHub',
        'notice.successIn': '已发布到 GitHub：{repo}',
        'notice.failed': '发布失败',
        'notice.noSession': '这个工作区还没有会话，请先在该工作区新建一个会话，再发布。',
        'notice.unknownCommand': '未找到发布命令，请确认「GitHub 发布」插件已启用。',
        'notice.openFailed': '浏览器拒绝了打开链接',
        'notice.unexpected': '发布操作未完成',
        'settings.title': 'GitHub 账号',
        'settings.hint': '保存一个能创建仓库、写入内容的 GitHub token，工作区菜单里的「新建 GitHub 仓库」就会用这个账号发布项目。',
        'settings.tokenLink': '在 GitHub 创建 token ↗',
        'settings.tokenLabel': '个人访问令牌（token）',
        'settings.tokenPlaceholder': 'ghp_… 或 github_pat_…',
        'settings.save': '验证并保存',
        'settings.saving': '正在保存…',
        'settings.clear': '清除',
        'settings.loading': '正在读取…',
        'settings.statusStored': '已保存 token',
        'settings.statusEnv': 'token 来自环境变量或插件配置',
        'settings.statusNone': '尚未配置 token',
        'settings.statusUnknown': '无法读取凭据状态',
        'settings.readFailed': '读取凭据状态失败：{detail}。仍可在下方保存 token。',
        'settings.noBridge': '此页面无法访问凭据接口（remote.credentials），请确认 DSH 设置服务已加载，或改用 DSH_GITHUB_TOKEN 环境变量。',
        'settings.needToken': '请先粘贴 GitHub token。',
        'settings.invalidToken': 'GitHub 拒绝了这个 token（401），请确认它未过期且包含 repo 权限。',
        'settings.savedConnected': '已保存并验证：@{login}',
        'settings.savedUnverified': '已保存。浏览器未能在线验证，发布时会再次验证。',
        'settings.autoHint': '还没配置也可以：插件在启动和发布时会自动读取本机已登录的 Git 凭据（Git Credential Manager / gh CLI / .git-credentials），校验通过后自动保存到这里。',
        'settings.cleared': '已清除保存的 token。',
        'settings.unavailable': '当前部署没有可用的凭据存储，界面里无法保存 token；可以改用 DSH_GITHUB_TOKEN 环境变量。',
        'settings.footnote': 'token 只保存在本机凭据存储中，不会写入配置文件或会话记录。发布时提交该目录当前全部改动。',
        'settings.referenceLine': '凭据引用 DSH_GITHUB_TOKEN',
        'config.heading': '插件配置',
        'config.proxyLabel': '代理',
        'config.proxyPlaceholder': '自动',
        'config.proxyHint': '留空沿用 git 的 http.proxy 或 HTTPS_PROXY 环境变量；填 direct 表示直连。',
        'config.visibilityLabel': '仓库可见性',
        'config.private': '私有',
        'config.public': '公开',
        'config.ownerLabel': '账号或组织',
        'config.ownerPlaceholder': '留空使用 token 所属账号',
        'config.save': '保存配置',
        'config.saving': '正在保存…',
        'config.refresh': '刷新',
        'config.source': '代理来源：{source}',
        'config.sourceGit': 'git 配置',
        'config.sourceEnvironment': '环境变量',
        'config.sourceConfig': '插件配置',
        'config.sourceNone': '直连',
        'config.noSession': '配置命令需要一个会话承载：先在任意工作区发一条消息，再点刷新。',
        'config.saved': '配置已保存，插件会重载一次。',
        'config.failed': '配置读取失败：{detail}',
        'config.readOnly': '此部署没有配置编辑器，配置只能直接改 profile 的 cordis.patch.yml。',
      },
      en: {
        'menu.createRepo': 'New GitHub repository',
        'action.openRepo': 'Open repository',
        'notice.started': 'Publishing “{name}”; a first push can take minutes…',
        'notice.busy': 'This workspace is already publishing; wait for that run to finish.',
        'notice.success': 'Published to GitHub',
        'notice.successIn': 'Published to GitHub: {repo}',
        'notice.failed': 'Publishing failed',
        'notice.noSession': 'This workspace has no session yet. Create one there before publishing.',
        'notice.unknownCommand': 'Publish command not found. Check that the GitHub publisher plugin is enabled.',
        'notice.openFailed': 'The browser blocked the link',
        'notice.unexpected': 'Publishing did not finish',
        'settings.title': 'GitHub account',
        'settings.hint': 'Save a GitHub token that may create repositories and write their contents; New GitHub repository in a Workspace menu then publishes with that account.',
        'settings.tokenLink': 'Create a token on GitHub ↗',
        'settings.tokenLabel': 'Personal access token',
        'settings.tokenPlaceholder': 'ghp_… or github_pat_…',
        'settings.save': 'Verify and save',
        'settings.saving': 'Saving…',
        'settings.clear': 'Clear',
        'settings.loading': 'Reading…',
        'settings.statusStored': 'Token saved',
        'settings.statusEnv': 'Token comes from the environment or the plugin configuration',
        'settings.statusNone': 'No token yet',
        'settings.statusUnknown': 'Could not read the credential state',
        'settings.readFailed': 'Reading the credential state failed: {detail}. You can still save a token below.',
        'settings.noBridge': 'This page cannot reach the credential API (remote.credentials). Check that the DSH settings service is mounted, or set DSH_GITHUB_TOKEN instead.',
        'settings.needToken': 'Paste a GitHub token first.',
        'settings.invalidToken': 'GitHub rejected this token (401). Check that it is unexpired and may write repositories.',
        'settings.savedConnected': 'Saved and verified: @{login}',
        'settings.savedUnverified': 'Saved. This browser could not verify it online; publishing verifies it again.',
        'settings.autoHint': 'Nothing yet? The plugin adopts a GitHub credential this machine already holds (Git Credential Manager, the gh CLI, or .git-credentials) when it starts and when it publishes, and saves it here once GitHub confirms it.',
        'settings.cleared': 'The saved token was cleared.',
        'settings.unavailable': 'This deployment exposes no credential store, so the token cannot be saved here. Set the DSH_GITHUB_TOKEN environment variable instead.',
        'settings.footnote': 'The token stays in the local credential store and never enters configuration files or session records. Publishing commits every current change in that directory.',
        'settings.referenceLine': 'Credential reference DSH_GITHUB_TOKEN',
        'config.heading': 'Plugin configuration',
        'config.proxyLabel': 'Proxy',
        'config.proxyPlaceholder': 'Automatic',
        'config.proxyHint': 'Empty reuses git http.proxy or the HTTPS_PROXY variable; enter direct to bypass the proxy.',
        'config.visibilityLabel': 'Repository visibility',
        'config.private': 'Private',
        'config.public': 'Public',
        'config.ownerLabel': 'Account or organisation',
        'config.ownerPlaceholder': 'Empty uses the token account',
        'config.save': 'Save configuration',
        'config.saving': 'Saving…',
        'config.refresh': 'Refresh',
        'config.source': 'Proxy from {source}',
        'config.sourceGit': 'git configuration',
        'config.sourceEnvironment': 'the environment',
        'config.sourceConfig': 'the plugin configuration',
        'config.sourceNone': 'direct',
        'config.noSession': 'A configuration command needs a session to run in: send one message in any workspace, then refresh.',
        'config.saved': 'Configuration saved; the plugin reloads once.',
        'config.failed': 'Reading the configuration failed: {detail}',
        'config.readOnly': 'This deployment has no configuration editor, so edit the profile cordis.patch.yml instead.',
      },
    }

    const styles = `
.ghp-page { display: flex; flex-direction: column; gap: 20px; width: 100%; box-sizing: border-box; }
.ghp-head { display: flex; flex-direction: column; gap: 6px; }
.ghp-title { margin: 0; font-size: 14px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-primary); }
.ghp-hint { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.ghp-link { padding: 0; border: 0; background: none; font: inherit; font-size: 12px; font-weight: 400; line-height: 1.5; color: var(--dsw-alias-link); cursor: pointer; }
.ghp-panel { display: flex; flex-direction: column; gap: 16px; padding: 16px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); }
.ghp-status { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.ghp-check { flex: none; display: block; }
.ghp-state { font-weight: 500; }
.ghp-state[data-on='false'] { font-weight: 400; color: var(--dsw-alias-label-tertiary); }
.ghp-masked { font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.ghp-field { display: flex; flex-direction: column; gap: 6px; }
.ghp-label { display: flex; align-items: baseline; gap: 8px; font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.ghp-input { height: 34px; padding: 0 12px; box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); font: inherit; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.ghp-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.ghp-input:disabled { color: var(--dsw-alias-label-tertiary); }
.ghp-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.ghp-btn { height: 36px; min-width: 58px; padding: 0 14px; box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); background: transparent; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); white-space: nowrap; cursor: pointer; }
.ghp-btn:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.ghp-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
@media (hover: hover) { .ghp-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.ghp-quiet { margin-right: auto; }
.ghp-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); font-weight: 500; }
@media (hover: hover) { .ghp-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); } }
.ghp-primary:disabled { background: var(--dsw-alias-button-primary-fill); opacity: 0.5; }
.ghp-message { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.ghp-message[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
.ghp-divider { height: 1px; background: var(--dsw-alias-border-l2); }
.ghp-select { appearance: none; cursor: pointer; }
.ghp-select option { background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); }
`

    /**
     * Publish glyph: an upward arrow leaving a tray, drawn with the menu's own colour.
     * @returns {object} icon element.
     */
    function PublishGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        style: { display: 'block' },
      },
      h('path', { d: 'M8 10.2V2.4' }),
      h('path', { d: 'M5.1 5.1 8 2.2l2.9 2.9' }),
      h('path', { d: 'M2.6 10.4v2.1c0 .6.5 1.1 1.1 1.1h8.6c.6 0 1.1-.5 1.1-1.1v-2.1' }))
    }

    /**
     * Navigation glyph for the settings section.
     * @param {{ size?: number, active?: boolean }} props - supplied by the settings navigation.
     * @returns {object} icon element.
     */
    function SectionGlyph({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        style: { display: 'block' },
      },
      h('circle', { cx: 4.6, cy: 3.6, r: 1.6 }),
      h('circle', { cx: 4.6, cy: 12.4, r: 1.6 }),
      h('circle', { cx: 11.4, cy: 6.4, r: 1.6 }),
      h('path', { d: 'M4.6 5.2v5.6' }),
      h('path', { d: 'M9.8 6.4c-2.2 0-3.6.9-4.6 2.4' }))
    }

    /**
     * Stored/absent marker: a filled check when a token exists, an open ring otherwise.
     * @param {{ on?: boolean }} props - whether a token is configured.
     * @returns {object} icon element.
     */
    function StateMark({ on = false }) {
      return on
        ? h('svg', {
          viewBox: '0 0 16 16', width: 16, height: 16, className: 'ghp-check', 'aria-hidden': true,
        },
        h('circle', { cx: 8, cy: 8, r: 7, fill: 'var(--dsw-alias-state-success-primary, #2ea043)' }),
        h('path', {
          d: 'M4.6 8.2 6.9 10.5 11.4 5.9', fill: 'none',
          stroke: 'var(--dsw-alias-label-primary-foreground, #fff)', strokeWidth: 1.8,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }))
        : h('svg', {
          viewBox: '0 0 16 16', width: 16, height: 16, className: 'ghp-check', 'aria-hidden': true,
        }, h('circle', {
          cx: 8, cy: 8, r: 6.5, fill: 'none',
          stroke: 'var(--dsw-alias-label-tertiary)', strokeWidth: 1.4,
        }))
    }

    /**
     * Compare two directory paths without depending on separator or case.
     * @param {unknown} value - a path from a Host row.
     * @returns {string} comparable form.
     */
    function normalizePath(value) {
      return String(value ?? '')
        .trim()
        .replace(/\\/gu, '/')
        .replace(/\/+$/u, '')
        .toLowerCase()
    }

    /**
     * Find the most recently updated ordinary session started in one workspace.
     *
     * Rows are client `SessionSummary` values, whose identity field is `id`
     * (the Host wire field is `sessionId`); `parentId` marks a derived session.
     * @param {object} ctx - client plugin context.
     * @param {string} workspacePath - the workspace's canonical directory.
     * @returns {string | undefined} the session to run the command against.
     */
    function findSession(ctx, workspacePath) {
      const snapshot = ctx.sessions?.list?.getSnapshot?.() ?? {}
      const entries = snapshot.byId !== null && typeof snapshot.byId === 'object'
        ? Object.entries(snapshot.byId)
        : (Array.isArray(snapshot.items) ? snapshot.items.map((row, index) => [String(index), row]) : [])
      const wanted = normalizePath(workspacePath)
      let best
      for (const [key, row] of entries) {
        if (row === null || typeof row !== 'object') continue
        if (row.origin === 'subagent' || row.parentId !== undefined) continue
        if (normalizePath(row.cwd) !== wanted) continue
        if (best === undefined || (row.updatedAt ?? 0) > (best.updatedAt ?? 0)) best = { row, key }
      }
      const identity = best === undefined ? undefined : (best.row.id ?? best.key)
      return identity === undefined || identity === '' ? undefined : identity
    }

    /**
     * @param {string} value - the command's settled text.
     * @returns {string | undefined} the first link it names.
     */
    function firstLink(value) {
      const match = /https?:\/\/\S+/u.exec(String(value ?? ''))
      return match === null ? undefined : match[0]
    }

    /**
     * Cap a failure message so a long `git` diagnostic stays readable in a notice.
     * @param {string} value - raw failure text.
     * @returns {string} a single-line summary.
     */
    function summarize(value) {
      const collapsed = String(value ?? '').replace(/\s+/gu, ' ').trim()
      return collapsed.length <= 240 ? collapsed : `${collapsed.slice(0, 240)}…`
    }

    /**
     * One publish at a time per workspace; a second click reports the first.
     * @type {Set<string>}
     */
    const publishing = new Set()

    /**
     * Run the Host publish command for one workspace and report its outcome.
     * @param {object} ctx - client plugin context.
     * @param {Function} t - bound translate function.
     * @param {{ workspaceId: string, path: string, displayTitle: string }} target - captured workspace.
     * @returns {Promise<void>} settles after the notice is shown.
     */
    async function publishWorkspace(ctx, t, target) {
      const sessionId = findSession(ctx, target.path)
      if (sessionId === undefined) {
        ctx.contextMenus.notify(t('notice.noSession'), false)
        return
      }
      const guardKey = normalizePath(target.path)
      if (publishing.has(guardKey)) {
        ctx.contextMenus.notify(t('notice.busy'), false)
        return
      }
      publishing.add(guardKey)
      ctx.contextMenus.notify(t('notice.started', { name: target.displayTitle || target.path }), true)
      let result
      try {
        result = await ctx.remote.commands.execute(sessionId, `${COMMAND} ${target.path}`, [])
      } catch (error) {
        ctx.contextMenus.notify(summarize(error?.message ?? error), false)
        return
      } finally {
        publishing.delete(guardKey)
      }
      if (result?.ok !== true) {
        const failure = result?.error
        ctx.contextMenus.notify(`${t('notice.failed')}：${summarize(failure?.message ?? t('notice.unexpected'))}`, false)
        return
      }
      const outcome = result.value?.result ?? result.value
      if (outcome === undefined || outcome === null) {
        ctx.contextMenus.notify(t('notice.unknownCommand'), false)
        return
      }
      if (outcome.kind !== 'success') {
        ctx.contextMenus.notify(`${t('notice.failed')}：${summarize(outcome.text ?? t('notice.unexpected'))}`, false)
        return
      }
      const url = firstLink(outcome.text)
      const repo = /([\w.-]+\/[\w.-]+)/u.exec(String(outcome.text ?? '').split('\n')[1] ?? '')?.[1]
      const summary = repo === undefined ? t('notice.success') : t('notice.successIn', { repo })
      if (url === undefined) {
        ctx.contextMenus.notify(summary, true)
        return
      }
      ctx.contextMenus.notify(summary, true, {
        label: t('action.openRepo'),
        run: () => {
          if (window.open(url, '_blank', 'noopener,noreferrer') === null) throw new Error(t('notice.openFailed'))
        },
        failureLabel: t('notice.openFailed'),
      })
    }

    /**
     * Find the session any settings-page command can run against: the most
     * recently updated ordinary session in the profile.
     * @param {object} ctx - client plugin context.
     * @returns {string | undefined} the session id, when the profile has one.
     */
    function findAnySession(ctx) {
      const snapshot = ctx.sessions?.list?.getSnapshot?.() ?? {}
      const entries = snapshot.byId !== null && typeof snapshot.byId === 'object'
        ? Object.entries(snapshot.byId)
        : []
      let best
      for (const [key, row] of entries) {
        if (row === null || typeof row !== 'object') continue
        if (row.origin === 'subagent' || row.parentId !== undefined) continue
        if (best === undefined || (row.updatedAt ?? 0) > (best.row.updatedAt ?? 0)) best = { row, key }
      }
      const identity = best === undefined ? undefined : (best.row.id ?? best.key)
      return identity === undefined || identity === '' ? undefined : identity
    }

    /**
     * Run the configuration command and parse its JSON answer.
     * @param {object} ctx - client plugin context.
     * @param {string} line - full command line.
     * @returns {Promise<{ ok: true, value: object } | { ok: false, message: string }>} the parsed answer.
     */
    async function runConfigCommand(ctx, line) {
      const sessionId = findAnySession(ctx)
      if (sessionId === undefined) {
        return { ok: false, message: 'no-session' }
      }
      let result
      try {
        result = await ctx.remote.commands.execute(sessionId, line, [])
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
      if (result?.ok !== true) {
        return { ok: false, message: result?.error?.message ?? 'command failed' }
      }
      const outcome = result.value?.result ?? result.value
      if (outcome === undefined || outcome === null || outcome.kind !== 'success') {
        return { ok: false, message: outcome?.text ?? 'command failed' }
      }
      try {
        return { ok: true, value: JSON.parse(outcome.text) }
      } catch {
        return { ok: false, message: outcome.text }
      }
    }

    /**
     * Read the stored token's metadata; the value itself never leaves the Host.
     * @param {object} ctx - client plugin context.
     * @returns {Promise<{ kind: 'ok', info: { configured: boolean, writable: boolean, stored: boolean, masked?: string } }
     *   | { kind: 'unavailable', reason: string }>} the current state.
     */
    async function readCredential(ctx) {
      const credentials = ctx.remote?.credentials
      if (credentials === undefined || typeof credentials.describe !== 'function') {
        return { kind: 'unavailable', reason: 'remote.credentials' }
      }
      try {
        const response = await credentials.describe([CREDENTIAL])
        if (response?.ok !== true) {
          return { kind: 'unavailable', reason: response?.error?.message ?? response?.error?.code ?? 'describe' }
        }
        const view = response.value?.[CREDENTIAL]
        return {
          kind: 'ok',
          info: {
            configured: view?.configured === true,
            writable: view?.writable !== false,
            stored: view?.source === 'file',
            ...(typeof view?.masked === 'string' ? { masked: view.masked } : {}),
          },
        }
      } catch (error) {
        return { kind: 'unavailable', reason: String(error?.message ?? error) }
      }
    }

    /**
     * Read with a deadline, so a stalled Remote call cannot leave the page on its
     * initial state forever.
     * @param {object} ctx - client plugin context.
     * @returns {Promise<Awaited<ReturnType<typeof readCredential>>>} the state or a timeout reason.
     */
    function readWithinDeadline(ctx) {
      return Promise.race([
        readCredential(ctx),
        new Promise((resolve) => {
          globalThis.setTimeout(() => { resolve({ kind: 'unavailable', reason: 'timeout' }) }, READ_TIMEOUT_MS)
        }),
      ])
    }

    /**
     * Store one token in the local credential store.
     * @param {object} ctx - client plugin context.
     * @param {string} value - non-empty token.
     * @returns {Promise<{ kind: 'ok' } | { kind: 'failed', message: string }>} the write outcome.
     */
    async function writeCredential(ctx, value) {
      const credentials = ctx.remote?.credentials
      if (credentials === undefined || typeof credentials.set !== 'function') {
        return { kind: 'failed', message: 'remote.credentials' }
      }
      try {
        const response = await credentials.set(CREDENTIAL, value)
        if (response?.ok !== true) {
          return { kind: 'failed', message: response?.error?.message ?? 'credentials/set' }
        }
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'failed', message: String(error?.message ?? error) }
      }
    }

    /**
     * Remove the stored token.
     * @param {object} ctx - client plugin context.
     * @returns {Promise<{ kind: 'ok' } | { kind: 'failed', message: string }>} the write outcome.
     */
    async function clearCredential(ctx) {
      const credentials = ctx.remote?.credentials
      if (credentials === undefined || typeof credentials.unset !== 'function') {
        return { kind: 'failed', message: 'remote.credentials' }
      }
      try {
        const response = await credentials.unset(CREDENTIAL)
        if (response?.ok !== true) {
          return { kind: 'failed', message: response?.error?.message ?? 'credentials/unset' }
        }
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'failed', message: String(error?.message ?? error) }
      }
    }

    /**
     * Ask GitHub directly whether a token identifies an account.
     *
     * The browser may refuse the cross-origin request; that is reported as
     * `unknown` so the page can still save and let publishing verify later.
     * @param {string} token - candidate token.
     * @returns {Promise<{ kind: 'ok', login: string } | { kind: 'invalid' } | { kind: 'unknown', reason: string }>} the verdict.
     */
    async function verifyToken(token) {
      let response
      try {
        response = await globalThis.fetch('https://api.github.com/user', {
          headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
        })
      } catch (error) {
        return { kind: 'unknown', reason: String(error?.message ?? error) }
      }
      if (response.status === 401) return { kind: 'invalid' }
      if (response.ok !== true) return { kind: 'unknown', reason: `HTTP ${response.status}` }
      try {
        const body = await response.json()
        return { kind: 'ok', login: String(body?.login ?? '') }
      } catch {
        return { kind: 'unknown', reason: 'unreadable response' }
      }
    }

    /**
     * Shared credential snapshot for the settings page.
     *
     * The read starts when the plugin loads, not when the page mounts, so the page
     * paints the real state on its first render and a misbehaving effect cannot
     * leave it on the initial line.
     */
    const credentialStore = {
      snapshot: { phase: 'reading', info: undefined, detail: undefined },
      listeners: new Set(),
    }

    /**
     * Publish one snapshot and wake the mounted page.
     * @param {{ phase: string, info?: object, detail?: string }} next - the new state.
     * @returns {void}
     */
    function publishCredentialState(next) {
      credentialStore.snapshot = next
      for (const listener of [...credentialStore.listeners]) {
        try { listener() } catch { /* a stale listener must not block the rest */ }
      }
    }

    /**
     * Subscribe the page to the shared snapshot.
     * @param {() => void} listener - re-render callback.
     * @returns {() => void} unsubscribe.
     */
    function subscribeCredentialState(listener) {
      credentialStore.listeners.add(listener)
      return () => { credentialStore.listeners.delete(listener) }
    }

    /**
     * Read the credential metadata once and publish the result.
     * @param {object} ctx - client plugin context.
     * @returns {Promise<{ kind: string, info?: object, detail?: string }>} the outcome.
     */
    async function refreshCredentialState(ctx) {
      let outcome
      try {
        outcome = await readWithinDeadline(ctx)
      } catch (error) {
        outcome = { kind: 'unavailable', reason: String(error?.message ?? error) }
      }
      publishCredentialState(outcome.kind === 'ok'
        ? { phase: 'ready', info: outcome.info, detail: undefined }
        : { phase: 'unavailable', info: undefined, detail: outcome.reason })
      return outcome
    }

    return {
      inject: ['contextMenus', 'slots', 'locale', 'remote', 'remote.commands', 'sessions'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'github-publish: dictionaries')
        const t = ctx.locale.bind(NS)

        // Fiber whose remote-credentials service this page may read; replaced when
        // the settings child fiber mounts, and left on the plugin context
        // otherwise so a deployment without the service reports why instead of
        // throwing.
        let credentialScope = ctx

        /**
         * Settings page: store or clear the account token used by publishing.
         *
         * Defined inside `apply` so it closes over the credential scope instead of
         * depending on an injected props face, and so it can reach the services the
         * child fiber declared.
         * @param {{ t?: Function }} props - slot props.
         * @returns {object} the section element tree.
         */
        function GitHubSection(props) {
          const translate = typeof props?.t === 'function' ? props.t : t
          const useStore = typeof React.useSyncExternalStore === 'function' ? React.useSyncExternalStore : undefined
          const state = useStore === undefined
            ? credentialStore.snapshot
            : useStore(subscribeCredentialState, () => credentialStore.snapshot)
          const [token, setToken] = React.useState('')
          const [busy, setBusy] = React.useState(false)
          const [message, setMessage] = React.useState(undefined)
          const [login, setLogin] = React.useState(undefined)
          const alive = React.useRef(true)

          /** Re-read through the shared store; never rejects. */
          const refresh = async () => { await refreshCredentialState(credentialScope) }

          const [config, setConfig] = React.useState({ phase: 'loading' })
          const [proxyDraft, setProxyDraft] = React.useState('')
          const [ownerDraft, setOwnerDraft] = React.useState('')
          const [visibilityDraft, setVisibilityDraft] = React.useState('private')
          const [configBusy, setConfigBusy] = React.useState(false)
          const [configMessage, setConfigMessage] = React.useState(undefined)

          /** Re-read the plugin configuration through the Host command. */
          const loadConfig = async () => {
            const answer = await runConfigCommand(credentialScope, `/${CONFIG_COMMAND} status`)
            if (!alive.current) return
            if (!answer.ok) {
              setConfig({ phase: 'error', detail: answer.message })
              return
            }
            setConfig({ phase: 'ready', status: answer.value })
            setProxyDraft(answer.value.proxyConfigured ?? '')
            setOwnerDraft(answer.value.owner ?? '')
            setVisibilityDraft(answer.value.visibility === 'public' ? 'public' : 'private')
          }

          /** Write every configuration field in one edit. */
          const saveConfig = async () => {
            setConfigBusy(true)
            setConfigMessage(undefined)
            try {
              const updates = [
                `proxy=${proxyDraft.trim()}`,
                `visibility=${visibilityDraft}`,
                `owner=${ownerDraft.trim()}`,
              ]
              const answer = await runConfigCommand(credentialScope, `/${CONFIG_COMMAND} set ${updates.join(' ')}`)
              if (!answer.ok) {
                setConfigMessage({
                  tone: 'error',
                  text: answer.message === 'no-session' ? translate('config.noSession') : answer.message,
                })
                return
              }
              setConfig({ phase: 'ready', status: answer.value })
              setConfigMessage({ tone: 'info', text: translate('config.saved') })
            } finally {
              if (alive.current) setConfigBusy(false)
            }
          }

          const sourceLabel = (source) => {
            if (source === 'git-config') return translate('config.sourceGit')
            if (source === 'environment') return translate('config.sourceEnvironment')
            if (source === 'config') return translate('config.sourceConfig')
            return translate('config.sourceNone')
          }

          React.useEffect(() => {
            alive.current = true
            void refresh()
            void loadConfig()
            return () => { alive.current = false }
          }, [])

          // A write from another surface (or this page) republishes the reference;
          // re-read so a token saved elsewhere shows up without reopening Settings.
          React.useEffect(() => {
            const subscribe = ctx.remote?.$on
            if (typeof subscribe !== 'function') return undefined
            try {
              return subscribe.call(ctx.remote, 'credentials/reference-updated', (ref) => {
                if (String(ref) === CREDENTIAL) void refresh()
              })
            } catch {
              return undefined
            }
          }, [])

          const save = async () => {
            const value = token.trim()
            if (value.length === 0) {
              setMessage({ tone: 'error', text: translate('settings.needToken') })
              return
            }
            setBusy(true)
            setMessage(undefined)
            setLogin(undefined)
            try {
              const checked = await verifyToken(value)
              if (checked.kind === 'invalid') {
                setMessage({ tone: 'error', text: translate('settings.invalidToken') })
                return
              }
              const written = await writeCredential(credentialScope, value)
              if (written.kind === 'failed') {
                setMessage({ tone: 'error', text: translate('settings.noBridge') })
                return
              }
              setToken('')
              if (checked.kind === 'ok') {
                setLogin(checked.login)
                setMessage({ tone: 'info', text: translate('settings.savedConnected', { login: checked.login }) })
              } else {
                setMessage({ tone: 'info', text: translate('settings.savedUnverified') })
              }
              await refresh()
            } finally {
              if (alive.current) setBusy(false)
            }
          }

          const drop = async () => {
            setBusy(true)
            setMessage(undefined)
            setLogin(undefined)
            try {
              const cleared = await clearCredential(credentialScope)
              if (cleared.kind === 'failed') {
                setMessage({ tone: 'error', text: translate('settings.noBridge') })
                return
              }
              setMessage({ tone: 'info', text: translate('settings.cleared') })
              await refresh()
            } finally {
              if (alive.current) setBusy(false)
            }
          }

          const info = state.info
          const configured = info?.configured === true
          const stored = info?.stored === true
          const stateText = state.phase === 'reading'
            ? translate('settings.loading')
            : state.phase === 'unavailable'
              ? translate('settings.statusUnknown')
              : configured
                ? (stored ? translate('settings.statusStored') : translate('settings.statusEnv'))
                : translate('settings.statusNone')

          const children = [
            h('style', { key: 'styles' }, styles),
            h('div', { className: 'ghp-head', key: 'head' },
              h('h2', { className: 'ghp-title' }, translate('settings.title')),
              h('p', { className: 'ghp-hint' }, translate('settings.hint'))),
            h('div', { className: 'ghp-panel', key: 'panel' },
              h('div', { className: 'ghp-status', role: 'status', 'aria-live': 'polite' },
                h(StateMark, { on: configured }),
                h('span', { className: 'ghp-state', 'data-on': configured ? 'true' : 'false' }, stateText),
                configured && typeof info?.masked === 'string'
                  ? h('span', { className: 'ghp-masked' }, info.masked)
                  : null,
                login !== undefined ? h('span', { className: 'ghp-masked' }, `@${login}`) : null),
              h('p', { className: 'ghp-hint' }, translate('settings.referenceLine')),
              h('label', { className: 'ghp-field' },
                h('span', { className: 'ghp-label' },
                  h('span', null, translate('settings.tokenLabel')),
                  h('button', {
                    type: 'button',
                    className: 'ghp-link',
                    onClick: () => { window.open('https://github.com/settings/tokens', '_blank', 'noopener,noreferrer') },
                  }, translate('settings.tokenLink'))),
                h('input', {
                  className: 'ghp-input',
                  type: 'password',
                  value: token,
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: translate('settings.tokenPlaceholder'),
                  disabled: busy,
                  'aria-label': translate('settings.tokenLabel'),
                  onChange: (event) => {
                    setToken(event.target.value)
                    setMessage(undefined)
                  },
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') void save()
                  },
                })),
              h('div', { className: 'ghp-actions' },
                h('button', {
                  type: 'button',
                  className: 'ghp-btn ghp-quiet',
                  title: configured && !stored ? translate('settings.statusEnv') : undefined,
                  disabled: busy || !stored,
                  onClick: () => void drop(),
                }, translate('settings.clear')),
                h('button', {
                  type: 'button',
                  className: 'ghp-btn ghp-primary',
                  disabled: busy,
                  onClick: () => void save(),
                }, busy ? translate('settings.saving') : translate('settings.save'))),
              state.phase === 'unavailable'
                ? h('p', { className: 'ghp-message', 'data-tone': 'error', role: 'status', 'aria-live': 'polite' },
                  state.detail === 'remote.credentials'
                    ? translate('settings.noBridge')
                    : translate('settings.readFailed', { detail: String(state.detail ?? '') }))
                : null,
              state.phase === 'ready' && !configured
                ? h('p', { className: 'ghp-message' }, translate('settings.autoHint'))
                : null,
              message !== undefined
                ? h('p', { className: 'ghp-message', 'data-tone': message.tone, role: 'status', 'aria-live': 'polite' }, message.text)
                : null),
            h('div', { className: 'ghp-divider', key: 'divider' }),
            h('div', { className: 'ghp-head', key: 'configHead' },
              h('h2', { className: 'ghp-title' }, translate('config.heading')),
              config.phase === 'ready'
                ? h('p', { className: 'ghp-hint' }, translate('config.source', { source: sourceLabel(config.status?.proxySource) }))
                : null),
            config.phase === 'error'
              ? h('p', { className: 'ghp-message', 'data-tone': 'error', key: 'configError', role: 'status', 'aria-live': 'polite' },
                config.detail === 'no-session'
                  ? translate('config.noSession')
                  : translate('config.failed', { detail: String(config.detail ?? '') }))
              : h('div', { className: 'ghp-panel', key: 'configPanel' },
                h('label', { className: 'ghp-field' },
                  h('span', { className: 'ghp-label' }, translate('config.proxyLabel')),
                  h('input', {
                    className: 'ghp-input',
                    type: 'text',
                    value: proxyDraft,
                    spellCheck: false,
                    autoComplete: 'off',
                    placeholder: translate('config.proxyPlaceholder'),
                    disabled: configBusy,
                    onChange: (event) => { setProxyDraft(event.target.value) },
                  }),
                  h('span', { className: 'ghp-hint' }, translate('config.proxyHint'))),
                h('label', { className: 'ghp-field' },
                  h('span', { className: 'ghp-label' }, translate('config.visibilityLabel')),
                  h('select', {
                    className: 'ghp-input ghp-select',
                    value: visibilityDraft,
                    disabled: configBusy,
                    onChange: (event) => { setVisibilityDraft(event.target.value) },
                  },
                  h('option', { value: 'private' }, translate('config.private')),
                  h('option', { value: 'public' }, translate('config.public')))),
                h('label', { className: 'ghp-field' },
                  h('span', { className: 'ghp-label' }, translate('config.ownerLabel')),
                  h('input', {
                    className: 'ghp-input',
                    type: 'text',
                    value: ownerDraft,
                    spellCheck: false,
                    autoComplete: 'off',
                    placeholder: translate('config.ownerPlaceholder'),
                    disabled: configBusy,
                    onChange: (event) => { setOwnerDraft(event.target.value) },
                  })),
                h('div', { className: 'ghp-actions' },
                  h('button', {
                    type: 'button',
                    className: 'ghp-btn ghp-quiet',
                    disabled: configBusy,
                    onClick: () => {
                      void refresh()
                      void loadConfig()
                    },
                  }, translate('config.refresh')),
                  h('button', {
                    type: 'button',
                    className: 'ghp-btn ghp-primary',
                    disabled: configBusy,
                    onClick: () => void saveConfig(),
                  }, configBusy ? translate('config.saving') : translate('config.save'))),
                configMessage !== undefined
                  ? h('p', { className: 'ghp-message', 'data-tone': configMessage.tone, role: 'status', 'aria-live': 'polite' }, configMessage.text)
                  : null),
            h('p', { className: 'ghp-hint', key: 'footnote' }, translate('settings.footnote')),
          ]
          return h('div', { className: 'ghp-page' }, ...children)
        }

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: ICON_KEY,
        }, PublishGlyph))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'github-publish.workspace',
          target: 'workspace',
          order: 250,
          resolve: (target) => [{
            id: 'createRepo',
            label: t('menu.createRepo'),
            icon: { key: ICON_KEY },
            failureLabel: t('notice.failed'),
            run: () => publishWorkspace(ctx, t, target),
          }],
        }), 'github-publish: workspace menu')

        // The settings page needs the `remote.credentials` service, which Cordis
        // only exposes to a fiber that declared it. Mounting the page in a child
        // fiber keeps the Workspace menu working in a deployment without one.
        const mountSettings = (injected) => {
          // Cordis passes the child context; fall back to this one if a composition
          // calls the callback without it, so the page still mounts with a report
          // instead of vanishing.
          const scope = injected !== null && typeof injected === 'object' && injected.slots !== undefined
            ? injected
            : ctx
          credentialScope = scope
          void refreshCredentialState(scope)
          // The label is a brand name rather than translated copy: the settings
          // navigation is not locale-driven, and one label reads correctly in
          // every language the application offers.
          scope.slots.inject('settings.section', () => scope.slots.register({
            name: 'settings.section',
            id: SECTION,
            order: 900,
            label: 'GitHub',
            locale: NS,
          }, GitHubSection))
          scope.slots.inject('settings.section.icon', () => scope.slots.register({
            name: 'settings.section.icon', id: SECTION, label: 'GitHub',
          }, SectionGlyph))
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['remote.credentials'], mountSettings)
        } else {
          mountSettings(ctx)
        }
      },
    }
  },
})
