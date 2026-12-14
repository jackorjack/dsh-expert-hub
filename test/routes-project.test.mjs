/**
 * 路由层项目/全局 scope 集成测试（无 DSH，只测 HTTP surface）。
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createExpert } from '../src/author.js'
import { createPaths, projectPaths } from '../src/paths.js'
import { createRoutes } from '../src/routes.js'

const home = await mkdtemp(join(tmpdir(), 'expert-hub-routes-home-'))
const project = await mkdtemp(join(tmpdir(), 'expert-hub-routes-project-'))
let server
try {
  await mkdir(join(project, '.git'), { recursive: true })
  await mkdir(join(home, 'skills', 'alpha'), { recursive: true })
  await writeFile(join(home, 'skills', 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: Global alpha\n---\n', 'utf8')
  await mkdir(join(project, '.dsh', 'skills', 'beta'), { recursive: true })
  await writeFile(join(project, '.dsh', 'skills', 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: Project beta\n---\n', 'utf8')
  const paths = createPaths({ dshHome: home, userHome: home })
  const scoped = projectPaths(paths, project)
  const projectExpert = await createExpert({ displayName: '路由项目专家', roleText: '# 项目\n\n路由测试。' }, scoped)

  let switched = null
  const switcher = {
    current: () => ({ sessionId: 's1', expertId: projectExpert.id, library: 'project', workspace: project, applied: true }),
    switchTo: async (sessionId, expertId, library, workspace) => {
      switched = { sessionId, expertId, library, workspace }
      return { sessionId, expertId, library, workspace, applied: true }
    },
    forget: () => {},
    ensureApplied: async () => {},
  }
  const routes = createRoutes({
    paths,
    switcher,
    selections: { get: () => undefined, set: () => {}, remove: () => {} },
    resolveProjectPaths: async (_sessionId, workspace) => (workspace === '' || workspace === project ? scoped : undefined),
    listWorkspaces: async () => [
      { id: 'ws1', title: '测试项目', path: project, available: true, projectRoot: project },
      { id: 'ws2', title: '失效项目', path: join(project, 'missing'), available: false, projectRoot: join(project, 'missing') },
    ],
    ensureApplied: async () => {},
    logger: { warn: () => {} },
  })
  let handler
  routes.mount({
    register: ({ handler: h, auth }) => {
      assert.equal(auth, 'required')
      handler = h
      return () => {}
    },
  })
  server = http.createServer((req, res) => {
    try {
      handler(req, res, req.headers['x-test-guest'] ? { principal: { kind: 'guest' } } : { principal: { kind: 'owner' } })
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { message: String(error) } }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/expert-hub`
  assert.equal((await fetch(`${base}/export`, { headers: { 'x-test-guest': '1' } })).status, 403)

  const workspaces = await (await fetch(`${base}/workspaces?sessionId=s1`)).json()
  assert.equal(workspaces.ok, true)
  assert.equal(workspaces.items.length, 2)
  assert.equal(workspaces.items[0].path, project)
  assert.equal(workspaces.items[1].available, false)

  const stateByWorkspace = await (await fetch(`${base}/state?sessionId=s1&workspace=${encodeURIComponent(project)}`)).json()
  assert.equal(stateByWorkspace.ok, true)
  assert.equal(stateByWorkspace.project.length, 1)

  const state = await (await fetch(`${base}/state?sessionId=s1`)).json()
  assert.equal(state.ok, true)
  assert.equal(state.installed.length, 0)
  assert.equal(state.project.length, 1)
  assert.equal(state.counts.project, 1)
  assert.equal(state.project[0].library, 'project')

  const detail = await (await fetch(`${base}/detail?id=${projectExpert.id}&scope=installed&library=project&sessionId=s1&workspace=${encodeURIComponent(project)}`)).json()
  assert.equal(detail.ok, true)
  assert.match(detail.roleText, /路由测试/)
  assert.equal(detail.card.library, 'project')

  const sources = await (await fetch(`${base}/skill-sources?library=project&sessionId=s1&workspace=${encodeURIComponent(project)}&id=${projectExpert.id}`)).json()
  assert.equal(sources.ok, true)
  assert.ok(sources.items.some((item) => item.name === 'alpha' && item.scope === 'global'))
  assert.ok(sources.items.some((item) => item.name === 'beta' && item.scope === 'project'))

  const skillImport = await (await fetch(`${base}/skill-import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: projectExpert.id,
      paths: [join(project, '.dsh', 'skills', 'beta')],
      library: 'project',
      sessionId: 's1',
    }),
  })).json()
  assert.equal(skillImport.ok, true)
  assert.equal(skillImport.imported.length, 1)
  const detailAfterSkill = await (await fetch(`${base}/detail?id=${projectExpert.id}&scope=installed&library=project&sessionId=s1&workspace=${encodeURIComponent(project)}`)).json()
  assert.ok(detailAfterSkill.skills.some((skill) => skill.name === 'beta'))

  const expertDir = join(scoped.expertsRoot, projectExpert.id)
  const avatar = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
  await writeFile(join(expertDir, 'avatar.webp'), avatar)
  await writeFile(join(expertDir, 'skills', 'beta', '参考.md'), '项目技能资料')
  const archive = await fetch(`${base}/export?library=project&workspace=${encodeURIComponent(project)}&ids=${projectExpert.id},${projectExpert.id}`)
  assert.equal(archive.status, 200)
  assert.equal(archive.headers.get('content-type'), 'application/zip')
  assert.equal(archive.headers.get('x-expert-hub-experts'), '1')
  const upload = Buffer.from(await archive.arrayBuffer()).toString('base64')
  async function importPack(data, filename) {
    const response = await fetch(`${base}/import-pack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data, filename }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const imported = await importPack(upload, 'backup.zip')
  assert.deepEqual(imported.imported.map((item) => item.id), [projectExpert.id])
  assert.deepEqual(imported.failed, [])
  const globalDir = join(paths.expertsRoot, projectExpert.id)
  assert.deepEqual(await readFile(join(globalDir, 'avatar.webp')), avatar)
  assert.equal(await readFile(join(globalDir, 'skills', 'beta', '参考.md'), 'utf8'), '项目技能资料')
  assert.match(await readFile(join(globalDir, 'role.md'), 'utf8'), /路由测试/)
  await writeFile(join(globalDir, 'role.md'), '本地修改')
  const repeated = await importPack(upload, 'backup.zip')
  assert.deepEqual(repeated.skipped, [projectExpert.id])
  assert.deepEqual(repeated.imported, [])
  assert.equal(await readFile(join(globalDir, 'role.md'), 'utf8'), '本地修改')
  const markdown = await importPack(Buffer.from('# 审稿助手\n\n整理审稿意见。').toString('base64'), 'editor.md')
  assert.equal(markdown.imported.length, 1)

  const switchedResponse = await (await fetch(`${base}/switch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's1', expertId: projectExpert.id, library: 'project', workspace: project }),
  })).json()
  assert.equal(switchedResponse.ok, true)
  assert.deepEqual(switched, { sessionId: 's1', expertId: projectExpert.id, library: 'project', workspace: project })

  const trash = await (await fetch(`${base}/trash?library=project&sessionId=s1`)).json()
  assert.equal(trash.ok, true)
  assert.equal(trash.library, 'project')

  const updated = await (await fetch(`${base}/update`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: projectExpert.id,
      library: 'project',
      sessionId: 's1',
      patch: { displayName: '改名项目专家' },
    }),
  })).json()
  assert.equal(updated.ok, true)
  assert.equal(updated.expert.displayName, '改名项目专家')
  assert.equal(updated.expert.library, 'project')

  const removed = await (await fetch(`${base}/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: projectExpert.id, library: 'project', sessionId: 's1' }),
  })).json()
  assert.equal(removed.ok, true)
  const trashAfter = await (await fetch(`${base}/trash?library=project&sessionId=s1`)).json()
  assert.equal(trashAfter.items.length, 1)
  assert.equal(trashAfter.items[0].displayName, '改名项目专家')

  const purged = await (await fetch(`${base}/purge-trash`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: trashAfter.items[0].name, library: 'project', sessionId: 's1' }),
  })).json()
  assert.equal(purged.ok, true)
  const trashFinal = await (await fetch(`${base}/trash?library=project&sessionId=s1`)).json()
  assert.equal(trashFinal.items.length, 0)

  console.log('routes-project.test.mjs: ok')
} finally {
  if (server !== undefined) await new Promise((resolve) => server.close(resolve))
  await rm(home, { recursive: true, force: true })
  await rm(project, { recursive: true, force: true })
}
