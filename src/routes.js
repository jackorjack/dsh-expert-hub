/**
 * HTTP surface of dsh-expert-hub.
 *
 * Mounted as one prefix route (`/expert-hub`) on the shared webserver. The
 * handlers stay thin: scan/install/compose logic lives in the store, the
 * importers and the switcher; this module owns transport, caching, revision
 * accounting and the SSE change feed.
 *
 * Contract: docs/CONTRACT.md §7.
 *
 * @module dsh-expert-hub/routes
 */

import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { excerptOf, ID_RE } from './format.js'
import {
  HttpError,
  assertLoopback,
  assertMutation,
  openSse,
  queryOf,
  readJsonBody,
  sendError,
  sendJson,
} from './http.js'
import { displayPath } from './paths.js'
import { buildExpertPack, MAX_PACK_UPLOAD_BYTES } from './pack.js'
import { discoverSkills } from './skill-sources.js'
import {
  avatarFileOf,
  cardFromDraft,
  installDraft,
  installedState,
  readAvailableDraft,
  readInstalledDetail,
  scanAvailable,
} from './store.js'

const PREFIX = '/expert-hub'
const CACHE_MS = 2000
const BODY_CAP = 1024 * 1024
const BODY_CAP_LARGE = 8 * 1024 * 1024
// An expert pack (zip) travels as base64 inside the JSON body, so allow for
// the 4/3 inflation of a sizeable archive.
const BODY_CAP_PACK = 4 * Math.ceil(MAX_PACK_UPLOAD_BYTES / 3) + BODY_CAP
const MAX_IMPORT_IDS = 100
const MAX_EXPORT_IDS = 200
const MAX_SKILL_PATHS = 50
const CONTENT_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

/** Error text never leaks a stack trace to the browser. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Convert any thrown value into the wire failure envelope. */
function fail(res, error) {
  if (error instanceof HttpError) {
    sendError(res, error.status, error.code, error.message)
    return
  }
  const message = messageOf(error)
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'EXPERT_HUB_FAILED'
  sendError(res, 400, code, message)
}

/**
 * Create the route set.
 *
 * @param {object} options
 * @param {object} options.paths
 * @param {object} options.switcher
 * @param {object} options.selections
 * @param {{warn?: (message: string) => void}} [options.logger]
 */
export function createRoutes({ paths, switcher, selections, resolveProjectPaths, listWorkspaces, ensureApplied, diagnostics, logger = {} }) {
  const warn = logger.warn ?? (() => {})
  const clients = new Set()
  const runtime = { revision: 1, cache: undefined, cacheAt: 0 }

  /** Normalize a client-provided library name. */
  function libraryOf(value) {
    return value === 'project' ? 'project' : 'global'
  }

  /** Storage paths for one request's library, resolving the session project. */
  async function scopedPathsFor(library, sessionId, workspace = '') {
    if (library !== 'project') return paths
    if (typeof resolveProjectPaths !== 'function') throw new HttpError(400, 'NO_PROJECT_SUPPORT', '当前环境不支持项目级专家')
    const scoped = await resolveProjectPaths(sessionId, typeof workspace === 'string' ? workspace : '')
    if (scoped === undefined || scoped === null) {
      throw new HttpError(400, 'NO_PROJECT', '当前会话没有项目目录，无法使用项目级专家')
    }
    return scoped
  }

  /** Add library/session info to cards so avatar requests can resolve the right root. */
  function decorateCards(cards, library, sessionId, workspace = '') {
    if (library !== 'project') return cards
    return cards.map((card) => ({
      ...card,
      library,
      avatarUrl: card.avatarUrl === ''
        ? ''
        : `${card.avatarUrl}${card.avatarUrl.includes('?') ? '&' : '?'}sessionId=${encodeURIComponent(sessionId)}${workspace !== '' ? `&workspace=${encodeURIComponent(workspace)}` : ''}`,
    }))
  }

  /** Snapshot of one session/workspace's project library. */
  async function projectSnapshot(sessionId, workspace = '') {
    const scoped = await scopedPathsFor('project', sessionId, workspace).catch(() => undefined)
    if (scoped === undefined) return { cards: [], warnings: [], projectRoot: '', projectName: '' }
    const state = await installedState(scoped)
    return {
      cards: decorateCards(state.cards, 'project', sessionId, workspace),
      warnings: state.warnings,
      projectRoot: scoped.projectRoot,
      projectName: scoped.projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? '',
    }
  }

  /** Notify every SSE client and invalidate the snapshot cache. */
  function bump() {
    runtime.revision += 1
    runtime.cache = undefined
    for (const client of [...clients]) {
      try {
        client.frame('state', { revision: runtime.revision })
      } catch {
        clients.delete(client)
      }
    }
  }

  /** Build (or reuse) the library snapshot used by `/state`. */
  async function snapshot() {
    const now = Date.now()
    if (runtime.cache !== undefined && now - runtime.cacheAt < CACHE_MS) return runtime.cache
    const installed = await installedState(paths)
    const available = await scanAvailable(paths, { installed })
    const counts = {
      installed: installed.cards.filter((card) => card.broken === undefined).length,
      available: available.cards.filter((card) => card.broken === undefined).length,
      updatable: available.cards.filter((card) => card.updatable === true).length,
    }
    const warnings = [...installed.warnings, ...available.warnings]
    const cache = {
      config: {
        sourcePath: displayPath(paths.sourcePath ?? ''),
        sourceExists: available.sourceExists === true,
        expertsRoot: displayPath(paths.expertsRoot),
      },
      counts,
      installed: installed.cards,
      available: available.cards,
      warnings,
    }
    runtime.cache = cache
    runtime.cacheAt = now
    return cache
  }

  /** Serialize one expert detail payload for the client. */
  async function detailOf(id, scope, library = 'global', sessionId = '', workspace = '') {
    if (!ID_RE.test(String(id ?? ''))) throw new HttpError(400, 'INVALID_ID', '专家 id 不合法')
    const kind = libraryOf(library)
    if (scope === 'workbuddy') {
      const draft = await readAvailableDraft(paths, id)
      const installed = await installedState(paths)
      return {
        ok: true,
        card: cardFromDraft(draft, {
          installed: installed.ids.has(id),
          installedFingerprint: installed.fingerprints[id],
        }),
        roleText: draft.roleText ?? '',
        skills: (draft.skills ?? [])
          .filter((skill) => skill.hasSkillMd)
          .map((skill) => ({ name: skill.name, description: skill.description, content: skill.content })),
        meta: { sourcePath: '', agentFile: draft.origin?.agentFile ?? '' },
      }
    }
    const scoped = await scopedPathsFor(kind, sessionId, workspace)
    const detail = await readInstalledDetail(scoped, id)
    const [card] = decorateCards([detail.card], kind, sessionId, workspace)
    return { ok: true, ...detail, card, library: kind }
  }

  /** Stream one avatar image, 404 for anything unresolvable. */
  async function avatarOf(req, res) {
    const query = queryOf(req)
    const id = query.get('id') ?? ''
    const scope = query.get('scope') ?? 'installed'
    const library = libraryOf(query.get('library') ?? 'global')
    const sessionId = query.get('sessionId') ?? ''
    const workspace = query.get('workspace') ?? ''
    const storePaths = await scopedPathsFor(library, sessionId, workspace).catch(() => undefined)
    const file = scope === 'workbuddy'
      ? (await readAvailableDraft(paths, id).catch(() => undefined))?.avatar ?? null
      : storePaths === undefined ? null : await avatarFileOf(storePaths, id).catch(() => null)
    if (file === null || file === undefined) {
      sendError(res, 404, 'NOT_FOUND', '没有头像')
      return
    }
    const ext = file.ext ?? extname(file.path)
    const contentType = CONTENT_TYPES[ext.toLowerCase()] ?? 'application/octet-stream'
    try {
      const data = await readFile(file.path)
      res.writeHead(200, {
        'content-type': contentType,
        'cache-control': 'private, max-age=60',
        'content-length': data.length,
      })
      res.end(data)
    } catch {
      sendError(res, 404, 'NOT_FOUND', '没有头像')
    }
  }

  /** POST /import — copy WorkBuddy experts into the library. */
  async function handleImport(req, res) {
    const body = await readJsonBody(req, BODY_CAP)
    const library = libraryOf(body.library ?? 'global')
    const scoped = await scopedPathsFor(library, body.sessionId ?? '', body.workspace ?? '')
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => ID_RE.test(String(id))).slice(0, MAX_IMPORT_IDS) : []
    if (ids.length === 0) throw new HttpError(400, 'NO_IDS', '没有要导入的专家')
    const imported = []
    const failed = []
    const installedNow = await installedState(scoped)
    for (const id of ids) {
      try {
        const draft = await readAvailableDraft(paths, id)
        imported.push(await installDraft(draft, scoped, { update: installedNow.ids.has(id) }))
      } catch (error) {
        failed.push({ id, error: messageOf(error) })
      }
    }
    if (imported.length > 0) bump()
    sendJson(res, 200, { ok: true, imported, failed })
  }

  /** POST /import-web | /import-path — install experts from a URL or folder. */
  async function handleSourceImport(req, res, kind) {
    const body = await readJsonBody(req, BODY_CAP_LARGE)
    const library = libraryOf(body.library ?? 'global')
    const scoped = await scopedPathsFor(library, body.sessionId ?? '', body.workspace ?? '')
    const source = kind === 'web' ? body.url : body.path
    if (typeof source !== 'string' || source.trim() === '') {
      throw new HttpError(400, 'NO_SOURCE', kind === 'web' ? '请填写专家包网址' : '请填写本机目录或 .md 文件路径')
    }
    let importers
    try {
      importers = await import('./importers.js')
    } catch (error) {
      throw new HttpError(501, 'IMPORT_UNAVAILABLE', `导入模块不可用：${messageOf(error)}`)
    }
    let result
    try {
      result = kind === 'web'
        ? await importers.importFromUrl(source, { tmpRoot: join(paths.stateDir, 'tmp') })
        : await importers.importFromPath(source, { tmpRoot: join(paths.stateDir, 'tmp') })
    } catch (error) {
      throw new HttpError(400, 'IMPORT_FAILED', messageOf(error))
    }
    const drafts = Array.isArray(result?.drafts) ? result.drafts : []
    const imported = []
    const failed = []
    const experts = []
    try {
      for (const draft of drafts) {
        try {
          const installed = await installDraft(draft, scoped)
          imported.push(installed)
          experts.push((await readInstalledDetail(scoped, installed.id)).card)
        } catch (error) {
          failed.push({ id: draft.id, error: messageOf(error) })
        }
      }
    } finally {
      if (typeof result?.cleanup === 'function') await result.cleanup().catch(() => {})
    }
    if (imported.length > 0) bump()
    sendJson(res, 200, {
      ok: true,
      experts,
      imported,
      failed,
      warnings: Array.isArray(result?.warnings) ? result.warnings : [],
    })
  }

  /**
   * GET /export — pack installed experts into one `.zip` and stream it.
   *
   * Query: `ids` (comma separated, optional → every expert), `library`,
   * `sessionId`, `workspace`, `name` (archive file name).
   *
   * A GET keeps the browser download path trivial (same-origin, no headers to
   * set), and the response carries the expert/skip counts as headers so the
   * client can report a precise result.
   */
  async function handleExport(req, res, url) {
    const library = libraryOf(url.searchParams.get('library') ?? 'global')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const workspace = url.searchParams.get('workspace') ?? ''
    const scoped = await scopedPathsFor(library, sessionId, workspace)
    const raw = String(url.searchParams.get('ids') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== '')
    const ids = raw.filter((id) => ID_RE.test(id)).slice(0, MAX_EXPORT_IDS)
    if (raw.length > 0 && ids.length !== raw.length) {
      throw new HttpError(400, 'INVALID_ID', '要导出的专家 id 不合法')
    }
    let pack
    try {
      pack = await buildExpertPack(scoped, ids, { name: url.searchParams.get('name') ?? '' })
    } catch (error) {
      throw new HttpError(400, 'EXPORT_FAILED', `导出失败：${messageOf(error)}`)
    }
    if (pack.experts.length === 0) {
      throw new HttpError(404, 'NO_EXPERTS', pack.warnings[0] ?? '没有可导出的专家')
    }
    const ascii = pack.filename.replace(/[^a-zA-Z0-9_.-]/g, '_')
    const encodedName = encodeURIComponent(pack.filename).replace(/[!'()*]/g, (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-length': pack.buffer.length,
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodedName}`,
      'cache-control': 'no-store',
      'x-expert-hub-experts': String(pack.experts.length),
      'x-expert-hub-skipped': String(pack.warnings.length),
    })
    res.end(pack.buffer)
    for (const warning of pack.warnings) warn(`导出专家包：${warning}`)
  }

  /**
   * POST /import-pack — install experts from an uploaded pack.
   *
   * The archive arrives base64-encoded in the JSON body (the transport has no
   * multipart support). Reading goes through the same importer the folder /
   * URL paths use, so a pack exported by `/export` is recognised as-is.
   *
   * Keep existing experts when a pack contains the same id.
   */
  async function handlePackImport(req, res) {
    const body = await readJsonBody(req, BODY_CAP_PACK)
    const library = libraryOf(body.library ?? 'global')
    const scoped = await scopedPathsFor(library, body.sessionId ?? '', body.workspace ?? '')
    const filename = typeof body.filename === 'string' && body.filename.trim() !== ''
      ? body.filename.trim()
      : 'experts.zip'
    const encoded = typeof body.data === 'string' ? body.data.replace(/^data:[^,]*,/, '') : ''
    if (encoded === '') throw new HttpError(400, 'NO_PACK', '没有收到专家包内容')
    const buffer = Buffer.from(encoded, 'base64')
    if (buffer.length === 0) throw new HttpError(400, 'EMPTY_PACK', '专家包是空的')
    if (buffer.length > MAX_PACK_UPLOAD_BYTES) throw new HttpError(413, 'BODY_TOO_LARGE', '专家包不能超过 48 MiB')
    let importers
    try {
      importers = await import('./importers.js')
    } catch (error) {
      throw new HttpError(501, 'IMPORT_UNAVAILABLE', `导入模块不可用：${messageOf(error)}`)
    }
    let result
    try {
      result = await importers.importFromBuffer(buffer, {
        filename,
        tmpRoot: join(paths.stateDir, 'tmp'),
      })
    } catch (error) {
      throw new HttpError(400, 'IMPORT_FAILED', messageOf(error))
    }
    const drafts = Array.isArray(result?.drafts) ? result.drafts : []
    const warnings = Array.isArray(result?.warnings) ? result.warnings : []
    const imported = []
    const skipped = []
    const failed = []
    const experts = []
    try {
      if (drafts.length === 0) {
        throw new HttpError(400, 'NO_EXPERTS', warnings[0] ?? '专家包里没有可导入的专家')
      }
      for (const draft of drafts) {
        // Label the origin so a pack-imported expert stays recognisable.
        draft.sourceKind = 'pack'
        draft.sourceLabel = '专家包导入'
        draft.origin = { ...(draft.origin ?? {}), kind: 'pack', origin: filename }
        try {
          const installed = await installDraft(draft, scoped)
          imported.push(installed)
          experts.push((await readInstalledDetail(scoped, installed.id)).card)
        } catch (error) {
          if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') skipped.push(draft.id)
          else failed.push({ id: draft.id, error: messageOf(error) })
        }
      }
    } finally {
      if (typeof result?.cleanup === 'function') await result.cleanup().catch(() => {})
    }
    if (imported.length > 0) bump()
    sendJson(res, 200, {
      ok: true,
      experts,
      imported,
      skipped,
      failed,
      warnings,
    })
  }

  /** POST /create | /update | /delete — the authoring surface. */
  async function handleAuthor(req, res, action) {
    let author
    try {
      author = await import('./author.js')
    } catch (error) {
      throw new HttpError(501, 'AUTHOR_UNAVAILABLE', `创建/编辑模块不可用：${messageOf(error)}`)
    }
    const body = await readJsonBody(req, BODY_CAP_LARGE)
    const library = libraryOf(body.library ?? body.scope ?? 'global')
    const scoped = await scopedPathsFor(library, body.sessionId ?? '', body.workspace ?? '')
    if (action === 'create') {
      const input = { ...(body.expert ?? {}), avatarDataUrl: body.avatarDataUrl }
      const expert = await author.createExpert(input, scoped)
      bump()
      sendJson(res, 200, { ok: true, expert: { ...expert, library } })
      return
    }
    if (action === 'update') {
      const patch = { ...(body.patch ?? {}), roleText: body.roleText, avatarDataUrl: body.avatarDataUrl }
      const expert = await author.updateExpert(body.id, patch, scoped)
      bump()
      sendJson(res, 200, { ok: true, expert: { ...expert, library } })
      return
    }
    await author.deleteExpertCard(body.id, scoped)
    switcher.forget(String(body.id ?? ''))
    bump()
    sendJson(res, 200, { ok: true })
  }

  /** One request dispatch. */
  async function handle(req, res) {
    assertLoopback(req)
    let url
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      throw new HttpError(400, 'BAD_URL', '请求地址不合法')
    }
    const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || '/' : url.pathname
    const method = req.method ?? 'GET'

    if (method === 'GET' && path === '/workspaces') {
      const items = typeof listWorkspaces === 'function' ? await listWorkspaces() : []
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const currentRoot = typeof resolveProjectPaths === 'function' && sessionId !== ''
        ? await resolveProjectPaths(sessionId).then((scoped) => scoped?.projectRoot ?? '').catch(() => '')
        : ''
      sendJson(res, 200, { ok: true, currentRoot, items })
      return
    }
    if (method === 'GET' && path === '/state') {
      const sessionId = url.searchParams.get('sessionId') ?? undefined
      const workspace = url.searchParams.get('workspace') ?? ''
      if (typeof sessionId === 'string' && sessionId !== '' && typeof ensureApplied === 'function') {
        // Land a cold-session selection once the agent exists; never blocks
        // the snapshot response (the SSE `state` frame refreshes the client).
        void Promise.resolve(ensureApplied(sessionId)).catch(() => {})
      }
      const core = await snapshot()
      const project = (typeof sessionId === 'string' && sessionId !== '') || workspace !== ''
        ? await projectSnapshot(sessionId ?? '', workspace)
        : { cards: [], warnings: [], projectRoot: '', projectName: '' }
      sendJson(res, 200, {
        ok: true,
        revision: runtime.revision,
        ...core,
        installed: decorateCards(core.installed, 'global', ''),
        project: project.cards,
        projectRoot: project.projectRoot,
        projectName: project.projectName,
        workspace,
        warnings: [...(core.warnings ?? []), ...(project.warnings ?? [])],
        counts: {
          ...core.counts,
          project: project.cards.filter((card) => card.broken === undefined).length,
        },
        session: typeof sessionId === 'string' && sessionId !== '' ? switcher.current(sessionId) : undefined,
      })
      return
    }
    if (method === 'GET' && path === '/detail') {
      sendJson(res, 200, await detailOf(
        url.searchParams.get('id') ?? '',
        url.searchParams.get('scope') ?? 'installed',
        url.searchParams.get('library') ?? 'global',
        url.searchParams.get('sessionId') ?? '',
        url.searchParams.get('workspace') ?? '',
      ))
      return
    }
    if (method === 'GET' && path === '/skill-sources') {
      const library = libraryOf(url.searchParams.get('library') ?? 'global')
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const workspace = url.searchParams.get('workspace') ?? ''
      const expertId = url.searchParams.get('id') ?? ''
      let projectRoot = ''
      if (typeof resolveProjectPaths === 'function' && (sessionId !== '' || workspace !== '')) {
        const scoped = await resolveProjectPaths(sessionId, workspace).catch(() => undefined)
        projectRoot = scoped?.projectRoot ?? ''
      }
      const found = await discoverSkills({ dshHome: paths.dshHome, home: paths.userHome, projectRoot })
      let importedNames = []
      if (expertId !== '') {
        const scoped = await scopedPathsFor(library, sessionId, workspace).catch(() => undefined)
        if (scoped !== undefined) {
          const detail = await readInstalledDetail(scoped, expertId).catch(() => undefined)
          if (detail !== undefined) {
            importedNames = detail.skills
              .map((skill) => String(skill.name ?? '').toLowerCase())
              .filter((name) => name !== '')
          }
        }
      }
      const items = found.items.map((item) => ({
        ...item,
        imported: importedNames.includes(String(item.importName ?? item.name).toLowerCase())
          || importedNames.includes(String(item.name).toLowerCase())
          || importedNames.includes(basename(item.path).toLowerCase()),
      }))
      sendJson(res, 200, {
        ok: true,
        library,
        projectRoot: displayPath(projectRoot),
        items,
        warnings: found.warnings,
        truncated: found.truncated,
        roots: found.roots,
      })
      return
    }
    if (method === 'GET' && path === '/avatar') {
      await avatarOf(req, res)
      return
    }
    if (method === 'GET' && path === '/trash') {
      const author = await import('./author.js')
      const library = libraryOf(url.searchParams.get('library') ?? 'global')
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const workspace = url.searchParams.get('workspace') ?? ''
      const scoped = await scopedPathsFor(library, sessionId, workspace)
      sendJson(res, 200, { ok: true, library, items: await author.listTrash(scoped) })
      return
    }
    if (method === 'GET' && path === '/events') {
      const client = openSse(res)
      clients.add(client)
      client.frame('state', { revision: runtime.revision })
      req.on('close', () => clients.delete(client))
      res.on('close', () => clients.delete(client))
      return
    }
    if (method === 'GET' && path === '/diagnostics') {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const inspected = typeof diagnostics === 'function' ? await diagnostics(sessionId) : {}
      sendJson(res, 200, {
        ok: true,
        sessionId,
        expert: typeof sessionId === 'string' && sessionId !== '' ? switcher.current(sessionId) : undefined,
        ...inspected,
      })
      return
    }

    if (method === 'GET' && path === '/export') {
      await handleExport(req, res, url)
      return
    }

    assertMutation(req)
    if (path === '/switch') {
      const body = await readJsonBody(req, BODY_CAP)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (sessionId === '') throw new HttpError(400, 'NO_SESSION', '缺少会话 id')
      const expertId = body.expertId === null || body.expertId === undefined ? null : String(body.expertId)
      const library = libraryOf(body.library ?? body.scope ?? 'global')
      const session = await switcher.switchTo(sessionId, expertId, library, body.workspace ?? '')
      bump()
      sendJson(res, 200, { ok: true, session })
      return
    }
    if (path === '/refresh') {
      runtime.cache = undefined
      runtime.cacheAt = 0
      const core = await snapshot()
      bump()
      sendJson(res, 200, { ok: true, revision: runtime.revision, counts: core.counts })
      return
    }
    if (path === '/restore-trash') {
      const author = await import('./author.js')
      const body = await readJsonBody(req, BODY_CAP)
      const scoped = await scopedPathsFor(libraryOf(body.library ?? 'global'), body.sessionId ?? '', body.workspace ?? '')
      const expert = await author.restoreTrash(scoped, body.name)
      bump()
      sendJson(res, 200, { ok: true, expert })
      return
    }
    if (path === '/purge-trash') {
      const author = await import('./author.js')
      const body = await readJsonBody(req, BODY_CAP)
      const scoped = await scopedPathsFor(libraryOf(body.library ?? 'global'), body.sessionId ?? '', body.workspace ?? '')
      const purged = await author.purgeTrash(scoped, body.name)
      bump()
      sendJson(res, 200, { ok: true, ...purged })
      return
    }
    if (path === '/skill-import') {
      const author = await import('./author.js')
      const body = await readJsonBody(req, BODY_CAP_LARGE)
      const scoped = await scopedPathsFor(libraryOf(body.library ?? 'global'), body.sessionId ?? '', body.workspace ?? '')
      const raw = Array.isArray(body.paths) ? body.paths : [body.path]
      const requested = raw
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .filter((value) => value !== '')
        .slice(0, MAX_SKILL_PATHS)
      const sources = [...new Set(requested)]
      if (sources.length === 0) throw new HttpError(400, 'NO_PATH', '请选择要导入的技能')
      const imported = []
      const failed = []
      let expert
      for (const source of sources) {
        try {
          expert = await author.importSkillFromPath(body.id, source, scoped)
          imported.push(source)
        } catch (error) {
          failed.push({ path: source, error: messageOf(error) })
        }
      }
      if (imported.length === 0) {
        throw new HttpError(400, 'IMPORT_FAILED', failed[0]?.error ?? '导入技能失败')
      }
      bump()
      sendJson(res, 200, { ok: true, expert, imported, failed })
      return
    }
    if (path === '/import') {
      await handleImport(req, res)
      return
    }
    if (path === '/import-path') {
      await handleSourceImport(req, res, 'path')
      return
    }
    if (path === '/import-pack') {
      await handlePackImport(req, res)
      return
    }
    if (path === '/migrate') {
      const author = await import('./author.js')
      const body = await readJsonBody(req, BODY_CAP)
      const id = String(body.id ?? '')
      const fromLibrary = libraryOf(body.library ?? 'global')
      const toLibrary = libraryOf(body.targetLibrary ?? (fromLibrary === 'global' ? 'project' : 'global'))
      const fromWorkspace = typeof body.workspace === 'string' ? body.workspace : ''
      const toWorkspace = typeof body.targetWorkspace === 'string' ? body.targetWorkspace : ''
      if (fromLibrary === toLibrary && fromWorkspace === toWorkspace) {
        throw new HttpError(400, 'SAME_LIBRARY', '源和目标位置相同')
      }
      if (toLibrary === 'project' && toWorkspace === '') {
        throw new HttpError(400, 'NO_TARGET_WORKSPACE', '迁移到项目时必须选择工作区')
      }
      const fromPaths = await scopedPathsFor(fromLibrary, body.sessionId ?? '', fromWorkspace)
      const toPaths = await scopedPathsFor(toLibrary, body.sessionId ?? '', toWorkspace)
      const expert = await author.moveExpert(id, fromPaths, toPaths)
      // Drop a stale session selection that still points at the old location.
      try {
        const snapshot = selections.snapshot()
        for (const [sessionId, entry] of Object.entries(snapshot.selections ?? {})) {
          if (entry?.expertId !== id) continue
          if (entry.library !== fromLibrary) continue
          if (fromLibrary === 'project' && entry.workspace !== fromWorkspace) continue
          try { switcher.release(sessionId) } catch { /* best effort */ }
          selections.set(sessionId, null)
        }
      } catch { /* selection cleanup must not fail the move */ }
      bump()
      sendJson(res, 200, { ok: true, expert, fromLibrary, toLibrary, fromWorkspace, toWorkspace })
      return
    }
    if (path === '/create' || path === '/update' || path === '/delete') {
      await handleAuthor(req, res, path.slice(1))
      return
    }
    throw new HttpError(404, 'NOT_FOUND', '未知的接口')
  }

  /**
   * Register the prefix route.
   * @param {{register: Function}} webServer
   * @returns {() => void} disposer
   */
  function mount(webServer) {
    const off = webServer.register({
      kind: 'prefix',
      path: PREFIX,
      auth: 'required',
      handler: (req, res, peer) => {
        if (peer?.principal?.kind !== 'owner') {
          sendError(res, 403, 'OWNER_REQUIRED', '仅允许本机所有者访问专家库')
          return
        }
        void handle(req, res).catch((error) => {
          if (!res.writableEnded) fail(res, error)
        })
      },
    })
    return () => {
      off?.()
      for (const client of [...clients]) client.end()
      clients.clear()
    }
  }

  return { mount, bump, snapshot, sessions: selections }
}
