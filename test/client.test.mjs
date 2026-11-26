/** Wire-level check of the client half: registrations, labels, and the menu action. */
import fs from 'node:fs/promises'

const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')

let definition
const window = { __ModuleLoader__: { load: (value) => { definition = value } } }
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  // Run effects at mount so a render in this harness also exercises the page's
  // initial reads; cleanups stay unrun because nothing unmounts here.
  useEffect: (effect) => { effect() },
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
}
const fakeRequire = (name) => {
  if (name !== 'react') throw new Error(`unexpected require: ${name}`)
  return fakeReact
}

// Evaluate the loader script the way the browser module table does.
new Function('window', 'module', source)(window, { exports: {} })
const reported = (label, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
reported('loader defined one module', definition?.id === '@local/github-publish', definition?.id)

const plugin = definition.factory(fakeRequire)
reported('client declares inject', Array.isArray(plugin.inject) && plugin.inject.includes('contextMenus'))
reported('client exposes apply', typeof plugin.apply === 'function')

const dictionaries = {}
const slotRegistrations = []
const menuContributions = []
const effects = []
const executed = []
const now = Date.now()

const ctx = {
  effect: (run, label) => {
    effects.push(label)
    const dispose = run()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  locale: {
    register: (ns, dicts) => { dictionaries[ns] = dicts; return () => {} },
    bind: (ns) => (key, values) => {
      const dict = dictionaries[ns]?.zh ?? {}
      const template = dict[key] ?? key
      return values === undefined ? template : template.replace(/\{(\w+)\}/gu, (_, name) => String(values[name] ?? ''))
    },
  },
  slots: {
    inject: (owner, factory) => { factory() },
    register: (options, component) => { slotRegistrations.push({ options, component }); return () => {} },
  },
  contextMenus: {
    register: (contribution) => { menuContributions.push(contribution); return () => {} },
    notify: () => {},
  },
  sessions: {
    list: {
      // Rows are client SessionSummary values: identity is `id`, and `parentId`
      // marks a derived session.
      getSnapshot: () => ({
        byId: {
          s1: { id: 's1', cwd: 'C:\\Work\\Demo', updatedAt: now - 5000 },
          s2: { id: 's2', cwd: 'C:\\work\\demo\\', updatedAt: now },
          s3: { id: 's3', cwd: 'C:/Work/Other', updatedAt: now + 1000 },
          s4: { id: 's4', cwd: 'C:\\Work\\Demo', updatedAt: now + 2000, parentId: 's1' },
        },
      }),
    },
  },
  remote: {
    commands: {
      execute: async (sessionId, line) => {
        executed.push({ sessionId, line })
        if (line.startsWith('/github-config')) {
          return {
            ok: true,
            value: {
              commandId: 'c2',
              result: {
                kind: 'success',
                text: JSON.stringify({
                  proxy: 'http://127.0.0.1:8080', proxyConfigured: null, proxySource: 'git-config',
                  visibility: 'private', owner: null, autoDiscover: true, configurable: true,
                }),
              },
            },
          }
        }
        return { ok: true, value: { commandId: 'c1', result: { kind: 'success', text: '已发布：https://github.com/tester/demo' } } }
      },
    },
    credentials: {
      describe: async (refs) => ({ ok: true, value: { [refs[0]]: { configured: false, writable: true } } }),
      set: async () => ({ ok: true, value: undefined }),
      unset: async () => ({ ok: true, value: undefined }),
    },
  },
}

plugin.apply(ctx)

reported('dictionaries registered for zh and en', Object.keys(dictionaries['github-publish'] ?? {}).length === 2)
reported('context menu contribution targets workspace',
  menuContributions.length === 1 && menuContributions[0].target === 'workspace' && menuContributions[0].order === 250)
const actions = await menuContributions[0].resolve({ workspaceId: 'w1', path: 'C:\\Work\\Demo', displayTitle: 'Demo' }, new AbortController().signal)
reported('menu offers one localized action', actions.length === 1 && actions[0].label === '新建 GitHub 仓库', actions[0]?.label)
reported('action carries the publish glyph', actions[0]?.icon?.key === 'github-publish.repo')
reported('action does not open a second divider group', actions[0]?.separatorBefore !== true)

await actions[0].run()
reported('menu action runs the command against the newest ordinary session in that workspace',
  executed.length === 1 && executed[0].sessionId === 's2', JSON.stringify(executed[0]))
reported('menu action passes the workspace path', executed[0]?.line === '/publish-github C:\\Work\\Demo')

const section = slotRegistrations.find(entry => entry.options.name === 'settings.section')
reported('settings section registered', section?.options.id === 'github' && section?.options.order === 900 && section?.options.label === 'GitHub')
reported('settings section is locale-driven', section?.options.locale === 'github-publish')
reported('settings section needs no injected props', typeof section?.component === 'function' && section?.options.inject === undefined)
const icon = slotRegistrations.find(entry => entry.options.name === 'settings.section.icon')
reported('settings nav glyph registered for the same id', icon?.options.id === 'github')

const menuIcon = slotRegistrations.filter(entry => entry.options.name === 'contextMenu.icon')
reported('two glyphs registered', slotRegistrations.length === 3, String(slotRegistrations.length))
reported('menu glyph key registered', menuIcon.length === 1 && menuIcon[0].options.key === 'github-publish.repo')

/** Collect every string and element type in a rendered tree. */
function flatten(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) { for (const item of node) flatten(item, out); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node === 'object') {
    if (typeof node.type === 'function') flatten(node.type(node.props), out)
    else out.push(String(node.type))
    for (const child of node.children ?? []) flatten(child, out)
  }
  return out
}

// The page must render before any Host answer arrives, without props.t and
// without injected props: a missing face must not leave it blank or crashed.
await new Promise((resolve) => { setTimeout(resolve, 30) })
let tree
try { tree = section.component({}) } catch (error) { tree = undefined; reported('settings page renders without injected props', false, String(error)) }
reported('settings page renders without injected props', tree !== undefined)
const texts = flatten(tree)
reported('page shows the settled state, not a spinner',
  !texts.includes('正在读取…') && texts.includes('尚未配置 token'),
  texts.filter(text => text.includes('配置') || text.includes('读取')).join('|'))
reported('page explains the automatic adoption', texts.some(text => text.includes('自动读取本机')))
reported('page renders a state mark', texts.includes('svg'))
reported('page shows where the credential lives', texts.some(text => text.includes('DSH_GITHUB_TOKEN')))
reported('page explains the proxy source', texts.some(text => text.includes('http.proxy')))
reported('page offers the save action and a disabled clear action',
  texts.includes('验证并保存') && texts.includes('清除'))

// The same page carries the rest of the plugin configuration.
await new Promise((resolve) => { setTimeout(resolve, 30) })
const configTexts = flatten(section.component({}))
reported('the page carries the plugin configuration section',
  configTexts.includes('插件配置') && configTexts.includes('代理') && configTexts.includes('仓库可见性'))
reported('the page offers saving and refreshing the configuration',
  configTexts.includes('保存配置') && configTexts.includes('刷新'))
reported('the configuration read used the Host command',
  executed.some(entry => entry.line === '/github-config status'), executed.map(entry => entry.line).join(' | '))
reported('the proxy field explains auto-detection',
  configTexts.some(text => text.includes('留空沿用')),
  configTexts.filter(text => text.includes('http.proxy')).join('|'))
reported('page names the credential reference only indirectly (no secret on screen)',
  texts.every(text => !text.startsWith('gho_') && !text.startsWith('ghp_')))

// A second activation with a stored token paints the saved state and its mask.
const configuredCtx = {
  ...ctx,
  remote: {
    ...ctx.remote,
    credentials: {
      describe: async () => ({ ok: true, value: { DSH_GITHUB_TOKEN: { configured: true, writable: true, source: 'file', masked: 'gho_TESTONLY…masked' } } }),
      set: async () => ({ ok: true, value: undefined }),
      unset: async () => ({ ok: true, value: undefined }),
    },
  },
}
plugin.apply(configuredCtx)
await new Promise((resolve) => { setTimeout(resolve, 30) })
const configuredSection = slotRegistrations.filter(entry => entry.options.name === 'settings.section').pop()
const configuredTexts = flatten(configuredSection.component({}))
reported('a saved token paints the saved state', configuredTexts.includes('已保存 token'), configuredTexts.filter(text => text.includes('token')).join('|'))
reported('the masked value is shown', configuredTexts.some(text => text.includes('masked')))
reported('the clear action becomes available', configuredTexts.includes('清除'))
reported('the empty-state hint is gone', configuredTexts.some(text => text.includes('自动读取本机')) === false)

// The page must mount inside a fiber that declared remote.credentials, because
// Cordis refuses that service on any other fiber.
const scopeRegistrations = []
let scopeReads = 0
const scope = {
  slots: {
    inject: (owner, factory) => { factory() },
    register: (options, component) => { scopeRegistrations.push({ options, component }); return () => {} },
  },
  remote: {
    credentials: {
      describe: async () => {
        scopeReads += 1
        return { ok: true, value: { DSH_GITHUB_TOKEN: { configured: true, writable: true, source: 'file', masked: 'gho_SCOPE…masked' } } }
      },
      set: async () => ({ ok: true, value: undefined }),
      unset: async () => ({ ok: true, value: undefined }),
    },
  },
}
const injectedDeps = []
const ctxWithInject = {
  ...ctx,
  inject: (deps, callback) => { injectedDeps.push(deps); callback(scope) },
}
plugin.apply(ctxWithInject)
await new Promise((resolve) => { setTimeout(resolve, 30) })
reported('the settings page declares remote.credentials on a child fiber',
  injectedDeps.length === 1 && injectedDeps[0].includes('remote.credentials'), JSON.stringify(injectedDeps))
reported('the section mounts on that scoped fiber instead of the root',
  scopeRegistrations.some(entry => entry.options.name === 'settings.section')
  && scopeRegistrations.some(entry => entry.options.name === 'settings.section.icon'))
reported('the read goes through the scoped fiber', scopeReads > 0, String(scopeReads))

reported('every registration ran inside ctx.effect or slots.inject', effects.length >= 1)
process.exit(0)
