# GitHub publisher

Publishes one workspace to a GitHub repository in a single step: it creates the
repository on the configured account, writes a starter `README.md` and
`.gitignore` when the project has none, commits everything, and pushes. The
account token is stored on a Settings page of its own.

## 中文简介

在 DeepSeek Harness 的工作区行「⋯」菜单里点 **新建 GitHub 仓库**，就会在工作区所用账号下建仓、给缺说明的项目补 `README.md` 与 `.gitignore`、提交全部改动并推送。

- **账号**：`设置 → GitHub` 页保存 token（只存本机凭据库）；没有配置时插件会自动读取本机已登录的 Git 凭据（Git Credential Manager / `gh` / `~/.git-credentials`）。
- **代理**：默认沿用 `git config http.proxy` 或 `HTTPS_PROXY`，也可在同一页填写；成功摘要与报错都会写明实际使用的代理。
- **安全**：`.env`、`*.pem`、`id_rsa`、`.npmrc` 这类文件默认拒绝提交；已有 `origin` 指向别的仓库时直接报错，不改写。
- **安装**：把本目录作为本地 bundle 安装到 DSH profile（见下方 Development）。

## Use it

Open the Workspace row's `…` menu in the sidebar and choose **New GitHub
repository**. Then:

- It fills the repository name from `package.json` `name`, else the folder name.
- It creates the repository as **private** unless the configuration says
  `public`; an existing repository with the same name is reused, and an
  existing `origin` that points somewhere else stops the publish with its URL
  instead of being rewritten.
- A missing `README.md` gets a first draft (summary, stack, structure, quick
  start); a missing `.gitignore` gets rules for the detected stack. Existing
  files are never overwritten.
- Publishing commits every current change. A `.env`, `*.pem`, `*.key`, `id_rsa`,
  `.npmrc` or similar file that would be committed stops the publish and names
  the files, as does a `node_modules` directory that is not ignored; set
  `allowSensitive: true` to publish anyway.
- Validation runs before side effects: a refusing publish creates no repository
  and leaves an existing repository's `origin` untouched.
- The command `/publish-github <project directory>` performs the same operation
  and is visible in the slash-command list.

## Signing in

Open **Settings** and choose **GitHub** in the navigation column. If the machine
already holds a GitHub credential, the page simply reports it as saved with a
green check: the plugin adopts that credential by itself.

**Automatic adoption.** When no token is configured, the plugin looks for one the
machine already holds, in this order: the configured git credential helper
(Git Credential Manager, `store`, …), a plaintext `~/.git-credentials`, the `gh`
CLI, then `.netrc`. Every helper runs non-interactively with a deadline, so a
missing or expired credential fails quietly instead of prompting. A discovered
token is verified against GitHub and then written to the credential store, which
makes the settings page show it and the Workspace menu publish with it. Adoption
runs once when the plugin starts and again if a publish still lacks a token; set
`autoDiscover: false` to turn it off.

To use a different account, paste a token on the page instead: press **Verify and
save**, which asks GitHub for the account name and reports it on success.
**Clear** removes the saved token and is available only while the token came from
this page.

The token is written to the local credential store under `DSH_GITHUB_TOKEN`.
It is never written into configuration files or session records, and no read
path returns it: the settings page and the publish command only ever see
whether it is configured.

Token precedence:

1. `token` in the plugin configuration (highest precedence).
2. The token saved on the settings page or adopted from the machine
   (reference `DSH_GITHUB_TOKEN`).
3. The `DSH_GITHUB_TOKEN`, `GITHUB_TOKEN`, or `GH_TOKEN` environment variable.
4. A credential discovered from the git credential helper, `gh`, or `.netrc`.

When a token comes from the environment or the configuration, the status row
says so and **Clear** stays disabled, because it can only remove a stored token.

`owner` selects the account or organisation receiving the repository and
defaults to the token's own login; `visibility: public` makes repositories
public. Both live in the plugin configuration, not on the settings page.

## Networks behind a proxy

A GitHub connection from mainland China usually needs a local proxy. The plugin
finds one without configuration, in this order:

1. `proxy` in the plugin configuration, for example `http://127.0.0.1:8080`.
2. `HTTPS_PROXY`, `ALL_PROXY`, or `HTTP_PROXY` in the environment.
3. Whatever `git config http.proxy` already holds — the same proxy your own
   `git push` uses, which is usually the one that works.

`topics` (a comma-separated string or an array) labels the repository — sent with
creation and pushed as a `PUT /repos/{owner}/{repo}/topics` when the repository
already exists.

`proxy: "direct"` forces a direct connection, and `proxyAuto: false` stops the
last two steps. Both the REST calls (repository creation, account lookup) and the
`git push` use the resolved proxy, and the success summary and every network
error name it, so a slow or refused link is easy to recognize. Only HTTP/HTTPS
proxies are supported; a `socks5://` URL is ignored rather than silently
half-applied.

## The settings page

**Settings → GitHub** is the plugin's only configuration page. It holds:

- the account token (status, save, clear), as described above;
- **Proxy** — empty means auto-detect, `direct` bypasses the proxy; saving it
  writes the plugin configuration;
- **Repository visibility** — private or public;
- **Account or organisation** — empty uses the token's own login;
- **Refresh**, which re-reads both the credential state and the configuration.

The page writes configuration through the `/github-config` command, which the
Host applies to this plugin's profile entry; saving restarts the plugin once, so
the Workspace menu may re-register within a second. Writes need one existing
session to carry the command, and a deployment without a configuration editor
reports that editing `cordis.patch.yml` is the only way.

## Limitations

- The menu action runs the command against the workspace's most recently
  updated session, so that session's log records the published command; a
  workspace without any session needs one created first.
- The notice shown at the start disappears after a few seconds and cannot be
  held open, so a long first push reports its outcome only when it finishes; a
  second click on the same workspace is refused while one publish runs.
- Repository size limits, Git LFS, and private submodule credentials are not
  handled: files that GitHub rejects fail the whole push with its message.
- Only the default `origin` remote is managed.
- Generated `README.md`, `.gitignore`, commit subjects, and publish messages are
  Chinese; the settings page and menu are bilingual.
- The settings page verifies the token with a browser request to
  `api.github.com`. A deployment that blocks that request still saves the token
  and reports that verification is deferred to the next publish. A saved token
  cannot be verified again later, because its value never leaves the Host, so
  the account name appears right after saving and not on later visits.

## Development

`test/publish.test.mjs` runs the whole publishing core against a fake GitHub API
and local bare repositories, then drives the registered Host command; it needs
`git` on `PATH` and writes only to a temporary directory it creates and removes.
`test/client.test.mjs` evaluates the browser module against a simulated slot
runtime and asserts the menu action, settings registration, and inject face.

```bash
node test/publish.test.mjs
node test/client.test.mjs
```
