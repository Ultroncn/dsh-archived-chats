import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { apply as applyPlugin } from '../lib/index.js';
const apply = applyPlugin;
import { createExportZip, planExport } from '../lib/export.js';
import { createDeletionTaskStore } from '../lib/deletion-tasks.js';
import { nativeSessionFactory } from './native-session.mjs';

// Opt in to the installed official backend without depending on a user's store.
// DSH_NATIVE_MODULE_ROOT points at the Host's node_modules directory.
const nativeRoot = process.env.DSH_NATIVE_MODULE_ROOT;
if (process.env.DSH_REQUIRE_NATIVE === '1' && !nativeRoot) {
  throw new Error('DSH_NATIVE_MODULE_ROOT is required for native release validation');
}
const native = async name => import(pathToFileURL(join(nativeRoot, '@deepseek-ai', name, 'lib/index.js')));

// The pinned Host decides which session format is current; every header this
// file fabricates has to carry that version or the Host rejects it outright.
// 3 is the floor for the oldest Host this fixture supports.
const sessionApi = nativeRoot ? await native('dsh-session') : undefined;
const sessionFormatVersion = sessionApi?.SESSION_FORMAT_VERSION ?? 3;
const usesSessionData = sessionApi !== undefined && !sessionApi.Session?.create;

async function locateSessionArtifact(persistence, header) {
  if (typeof persistence.locate === 'function') return persistence.locate(header);
  const snapshot = await persistence.stat(header.id);
  return snapshot?.location;
}

async function smallBackup(id, root) {
  const meta = { version: sessionFormatVersion, id, createdAt: 42, cwd: root, isSeeded: false };
  const events = [{ seq: 0, time: 42, type: 'session/title', data: { title: 'Backup title', messageSeqs: [], source: { kind: 'user' } } }];
  const zip = await createExportZip({ plan: planExport([{ id, title: 'Backup title', workspaceId: 'ws-backup', workspaceTitle: 'Backup workspace' }]),
    inspect: async () => ({ meta, events, inheritedEventCount: 0 }), generatorVersion: 'test' });
  const [bytes] = await Promise.all([buffer(zip.stream), zip.completion]);
  return { bytes, meta, events };
}

// A v1 archive for an ordinary session did not store the inherited cut.
function asV1Backup(bytes) {
  const files = unzipSync(bytes);
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  manifest.version = 1;
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  const recordName = manifest.sessions[0].files.json;
  const record = JSON.parse(new TextDecoder().decode(files[recordName]));
  record.version = 1;
  delete record.source.inheritedEventCount;
  files[recordName] = strToU8(JSON.stringify(record));
  return Buffer.from(zipSync(files));
}

async function confirmedDelete(f, path, sessionIds) {
  const source = 'archive';
  const rows = (await f.call('/state')).json().sessions;
  const preview = await f.call('/deletion/preview', { source,
    sessions: sessionIds.map(sessionId => ({ sessionId, createdAt: rows.find(row => row.id === sessionId)?.createdAt })) });
  assert.equal(preview.status, 200, preview.bytes.toString());
  return f.call(path, { sessionIds, permanent: true, fingerprint: preview.json().plan.fingerprint });
}

async function fixture(t, { projections = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dac-backup-native-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  const { Context } = await native('cordis');
  const persistencePlugin = await native('dsh-session-persistence-jsonl');
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(root, { recursive: true, force: true });
  });
  // 0.2.1 mounts persistence through apply() so the Host owns handle cleanup.
  // Older Hosts export the service constructor directly.
  await ctx.plugin(persistencePlugin.default ?? persistencePlugin, { root: join(root, 'sessions') }).await();
  const raw = ctx.get('sessionPersistence');
  assert.ok(raw, 'official persistence plugin must provide its service');
  const Session = await nativeSessionFactory(ctx, native);
  let cache;
  if (projections) {
    const { Service } = await native('cordis');
    const { default: Storage } = await native('dsh-storage');
    const { JsonStorageBackend } = await native('dsh-storage-json');
    const { DomainFacility } = await native('dsh-storage-domain');
    const { default: Projections } = await native('dsh-session-projection');
    const { titleProjectionDefinition } = await native('dsh-session-title');
    const { default: Cache } = await native('dsh-session-projection-cache');
    const storage = new Storage(ctx);
    const backend = new JsonStorageBackend(join(root, 'storage'));
    storage.backend.register('json', backend);
    const domain = new DomainFacility(ctx, { backend: 'json' });
    ctx.provide('storageDomain', domain);
    // 0.3's cache checks whether the checkpoint belongs to a live Session.
    // No Session is attached or activated in this fixture.
    ctx.provide('sessions', { get() {
      if (!usesSessionData) throw new Error('cold restore must not activate sessions');
      return undefined;
    } });
    const registry = new Projections(ctx);
    await registry.register(titleProjectionDefinition);
    if (usesSessionData) {
      const { SessionQueryEngine } = await native('dsh-session-query');
      await new SessionQueryEngine(ctx)[Service.init]();
    }
    cache = new Cache(ctx, { writeEveryEvents: 10, writeIntervalMs: 1000 });
    await cache[Service.init]();
    t.after(async () => { await domain.closeAll(); await backend.close(); });
  }
  const workspace = { id: 'ws-backup', title: 'Backup workspace', sessionIds: [],
    async attachSession(id) { this.sessionIds.push(id); },
    async detachSession(id) { this.sessionIds = this.sessionIds.filter(value => value !== id); } };
  const registry = { state: { archivedSessionIds: [], workspaceIds: [workspace.id] },
    get archivedSessionIds() { return this.state.archivedSessionIds; },
    list: () => [workspace], get: id => id === workspace.id ? workspace : undefined,
    async archiveSession(id) { if (!this.state.archivedSessionIds.includes(id)) this.state.archivedSessionIds.push(id); },
    async unarchiveSession(id) { await this.setState({ ...this.state, archivedSessionIds: this.state.archivedSessionIds.filter(value => value !== id) }); },
    async setState(state) { this.state = state; } };
  const routes = new Map();
  const services = { workspaceRegistry: registry, sessionPersistence: raw, sessionProjectionCache: cache,
    sessionData: ctx.get('sessionData'), sessionProjections: ctx.get('sessionProjections'),
    sessions: { get: () => undefined },
    webServer: { register({ path, handler }) { routes.set(path, handler); } } };
  apply({ get: key => services[key], on() {}, logger: { warn() {} },
    effect(fn, label) { if (label !== 'archived-chats: automatic recycle cleanup') fn(); } });
  async function call(path, body, headers = {}) {
    const req = new EventEmitter();
    req.method = body === undefined ? 'GET' : 'POST';
    req.headers = { 'x-dsh-archived-chats': '1', ...headers };
    const res = new PassThrough();
    let status;
    res.writeHead = code => { status = code; return res; };
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    const ended = once(res, 'end');
    queueMicrotask(() => {
      if (body !== undefined) req.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
      req.emit('end');
    });
    await routes.get('/plugins/dsh-archived-chats' + path)(req, res);
    await ended;
    const bytes = Buffer.concat(chunks);
    return { status, bytes, json: () => JSON.parse(bytes) };
  }
  async function inspect(bytes) {
    const boundary = 'dac-native-backup';
    const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="backup.zip"\r\nContent-Type: application/zip\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const response = await call('/import/inspect', body, { 'content-type': `multipart/form-data; boundary=${boundary}` });
    assert.equal(response.status, 200, response.bytes.toString());
    return response.json();
  }
  return { root, raw, registry, workspace, call, inspect, cache, Session, projections: services.sessionProjections };
}

test('official modern backend: export, permanent delete, import, preview, unarchive, and reopen', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const id = 'session-native-backup';
  const header = { version: sessionFormatVersion, id, createdAt: 42, cwd: f.root, isSeeded: false };
  const events = [
    { seq: 0, time: 42, type: 'session/title', data: { title: 'Greeting to coding assistant', messageSeqs: [], source: { kind: 'user' } } },
    { seq: 1, time: 43, type: 'user/message', surfaceOp: 'append', data: { id: 'message-greeting', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Backed up greeting' }] } },
  ];
  const handle = await f.raw.create(header);
  await handle.append(events); await handle.flush(); await handle.close();
  const before = await f.raw.open(id, 'read');
  assert.deepEqual((await before.read()).events, events);
  await before.close();
  await f.workspace.attachSession(id);
  f.registry.state.archivedSessionIds = [id];
  assert.equal((await f.call('/metadata', { sessionId: id, tags: ['keep'], note: 'Backup note' })).status, 200);
  const exported = await f.call('/export', Buffer.from(new URLSearchParams({ sessionIds: JSON.stringify([id]) }).toString()), { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(exported.status, 200, exported.bytes.toString());
  const conflict = await f.inspect(exported.bytes);
  assert.equal(conflict.sessions[0].conflict, true);
  assert.deepEqual((await confirmedDelete(f, '/delete-all', [id])).json().deleted, [id]);
  assert.equal(await f.raw.stat(id), undefined);

  // The user's existing v1 ZIP remains restorable after the upgrade.
  const preview = await f.inspect(asV1Backup(exported.bytes));
  assert.equal(preview.sessions[0].conflict, false);
  const restored = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [id] });
  assert.equal(restored.status, 200, restored.bytes.toString());
  assert.deepEqual(restored.json().restored, [id]);
  // This native fixture intentionally mounts persistence without the optional
  // public projection cache. Restore remains durable and reports the exact
  // title-publication limitation instead of claiming the cold row is synced.
  assert.deepEqual(restored.json().warnings, [{
    id,
    reason: 'title-publication-degraded',
    detail: 'cache-unavailable',
  }]);
  assert.deepEqual(f.registry.archivedSessionIds, [id]);
  assert.deepEqual(f.workspace.sessionIds, [id]);
  const rows = (await f.call('/state')).json().sessions;
  assert.equal(rows[0].title, null, 'cold list does not open a log to recover a missing projection');
  assert.deepEqual(rows[0].tags, ['keep']);
  assert.equal(rows[0].note, 'Backup note');
  const content = await f.call('/preview', { sessionId: id });
  assert.equal(content.status, 200, content.bytes.toString());
  assert.equal(content.json().session.title, 'Greeting to coding assistant');
  assert.equal(content.json().messages[0].segments[0].text, 'Backed up greeting');
  const byTitle = await f.call('/search', { query: 'G', sessionIds: [id], includeTitles: true });
  assert.equal(byTitle.status, 200, byTitle.bytes.toString());
  assert.deepEqual(byTitle.json().titles, [{ sessionId: id, title: 'Greeting to coding assistant' }]);
  assert.deepEqual(byTitle.json().hits, [], 'one character does not search conversation text');
  assert.equal((await f.call('/unarchive', { sessionId: id })).status, 200);
  assert.deepEqual(f.registry.archivedSessionIds, []);
  const reopened = await f.raw.open(id, 'write');
  assert.deepEqual((await reopened.read()).events, events);
  assert.equal(reopened.inheritedEventCount, 0);
  await reopened.close();
});

test('official modern backend: a fork backup restores its inherited cut without its parent', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const { Session } = f;
  const id = 'session-fork-backup';
  const header = { version: sessionFormatVersion, id, createdAt: 42, cwd: f.root, isSeeded: true, parentSession: 'missing-parent' };
  const seed = [{ seq: 0, time: 42, type: 'session/title', data: { title: 'Parent title', messageSeqs: [], source: { kind: 'user' } } }];
  const session = Session.create(id, seed, header, 1);
  session.append('session/title', { title: 'Fork title', messageSeqs: [], source: { kind: 'user' } });
  session.append('turn/start', { turn: 1 });
  const events = session.snapshotEvents();
  const handle = await f.raw.create(header, { inheritedEventCount: 1 });
  await handle.append(events); await handle.flush(); await handle.close();
  await f.workspace.attachSession(id);
  const unarchived = await f.call('/unarchived');
  assert.equal(unarchived.status, 200, unarchived.bytes.toString());
  assert.ok(unarchived.json().sessions.some(row => row.id === id), 'a cold fork with inherited events stays visible in Unarchived');
  assert.equal((await f.call('/preview', { sessionId: id, scope: 'unarchived' })).status, 200);
  const forkExport = await f.call('/unarchived/export', Buffer.from(new URLSearchParams({ sessionIds: JSON.stringify([id]) }).toString()), { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(forkExport.status, 200, forkExport.bytes.toString());
  f.registry.state.archivedSessionIds = [id];
  const exported = await f.call('/export', Buffer.from(new URLSearchParams({ sessionIds: JSON.stringify([id]) }).toString()), { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(exported.status, 200, exported.bytes.toString());
  const files = unzipSync(exported.bytes);
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  assert.equal(manifest.version, 2);
  const record = JSON.parse(new TextDecoder().decode(files[manifest.sessions[0].files.json]));
  assert.equal(record.source.inheritedEventCount, 1);
  assert.deepEqual(record.source.events, events);
  assert.deepEqual((await confirmedDelete(f, '/delete-all', [id])).json().deleted, [id]);
  const preview = await f.inspect(exported.bytes);
  const restored = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [id] });
  assert.equal(restored.status, 200, restored.bytes.toString());
  assert.equal((await f.call('/state')).json().sessions[0].title, null);
  assert.equal((await f.call('/preview', { sessionId: id })).json().session.title, 'Fork title');
  const reopened = await f.raw.open(id, 'read');
  assert.equal(reopened.inheritedEventCount, 1);
  assert.equal(reopened.header.parentSession, 'missing-parent');
  const read = await reopened.read();
  const resumed = Session.fromRestore(id, read.events, reopened.header, reopened.inheritedEventCount, read.eventState);
  assert.deepEqual(read.events, events);
  assert.deepEqual(resumed.ownEvents().slice(0, events.length - 1), events.slice(1));
  await reopened.close();
});

test('official backend publication durability failure preserves uncertain artifacts', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const backup = await smallBackup('session-fsync-failure', f.root);
  let failed = false;
  if (process.platform === 'win32') {
    // Windows publishes through materializeWin32/MoveFileExW rather than a
    // POSIX directory fsync. Fail immediately after that real publication so
    // rollback must preserve the now-uncertain artifact.
    const materialize = f.raw.materializeWin32.bind(f.raw);
    f.raw.materializeWin32 = async (...args) => {
      await materialize(...args);
      if (!failed) { failed = true; throw new Error('injected post-MoveFileExW failure'); }
    };
  } else {
    const sync = f.raw.syncDirPosix.bind(f.raw);
    f.raw.syncDirPosix = async directory => {
      if (!failed && directory.endsWith('session-fsync-failure')) { failed = true; throw new Error('injected directory fsync failure'); }
      return sync(directory);
    };
  }
  const preview = await f.inspect(backup.bytes);
  const result = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [backup.meta.id] });
  assert.equal(result.json().error, 'restore-rollback-failed');
  assert.deepEqual(f.registry.archivedSessionIds, []);
  assert.ok(await f.raw.stat(backup.meta.id), 'uncertain artifact must not be silently deleted');
  const handle = await f.raw.open(backup.meta.id, 'write');
  await handle.close(); // The failed importer released its ownership.
});

test('a foreign first-materialization conflict never deletes the foreign log', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const backup = await smallBackup('session-racing-create', f.root);
  const { Context } = await native('cordis');
  const persistencePlugin = await native('dsh-session-persistence-jsonl');
  const peerContext = new Context();
  t.after(() => peerContext.fiber.dispose());
  await peerContext.plugin(persistencePlugin.default ?? persistencePlugin, { root: join(f.root, 'sessions') }).await();
  const peer = peerContext.get('sessionPersistence');
  assert.ok(peer, 'official persistence plugin must provide its service');
  const create = f.raw.create.bind(f.raw);
  f.raw.create = async (...args) => {
    const handle = await create(...args);
    const append = handle.append.bind(handle);
    handle.append = async events => {
      const foreign = await peer.create(backup.meta);
      await foreign.append([{ ...backup.events[0], data: { ...backup.events[0].data, title: 'Foreign conversation' } }]);
      await foreign.flush(); await foreign.close();
      return append(events);
    };
    return handle;
  };
  const preview = await f.inspect(backup.bytes);
  const result = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [backup.meta.id] });
  assert.equal(result.json().error, 'restore-rollback-failed');
  const handle = await peer.open(backup.meta.id, 'read');
  assert.equal((await handle.read()).events[0].data.title, 'Foreign conversation');
  await handle.close();
  assert.deepEqual(f.registry.archivedSessionIds, []);
});

test('ZIP restore cannot resurrect an ID still reserved by a pending deletion', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const backup = await smallBackup('session-pending-delete', f.root);
  const preview = await f.inspect(backup.bytes);
  const trash = createDeletionTaskStore({ path: join(f.root, 'plugin-data', 'archived-chats', 'deletion-tasks.json') });
  await trash.put({ sessionId: backup.meta.id, taskId: 'import-reservation', state: 'purge-pending', purgeRequestedAt: '2026-09-20T00:00:00.000Z',
    title: 'Pending deletion', createdAt: 42, origin: null, workspace: null });
  const result = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [backup.meta.id] });
  assert.equal(result.status, 409, result.bytes.toString());
  assert.equal(result.json().skipped[0].reason, 'id-conflict');
  assert.equal(await f.raw.stat(backup.meta.id), undefined);
  assert.equal((await f.inspect(backup.bytes)).sessions[0].conflict, true);
});




test('official modern backend: permanent deletion handles current and compressed historical sessions', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const oldId = 'session-historical-only';
  const mixedId = 'session-mixed-generations';
  const currentId = 'session-current';
  const directId = 'session-direct-delete';
  const paths = new Map();
  for (const id of [oldId, mixedId, currentId, directId]) {
    const meta = { version: sessionFormatVersion, id, createdAt: 42, cwd: f.root, isSeeded: false, delegationDepth: 0 };
    const path = (await locateSessionArtifact(f.raw, meta)).path;
    paths.set(id, path);
    if (id !== oldId) {
      const handle = await f.raw.create(meta);
      await handle.flush(); await handle.close();
    }
    if (id === oldId || id === mixedId) {
      await mkdir(dirname(path), { recursive: true });
      const historical = { type: 'session', ...meta, version: 3 };
      await writeFile(join(dirname(path), 'session.v3.jsonl.zstd'),
        zlib.zstdCompressSync(Buffer.from(JSON.stringify(historical) + '\n')));
    }
    await f.workspace.attachSession(id);
  }
  const inventory = await f.raw.list();
  assert.equal(inventory.length, 4, 'real Host inventory includes historical and current sessions');
  assert.equal((await locateSessionArtifact(f.raw, inventory.find(item => item.header.id === oldId).header)).path, paths.get(oldId));
  await assert.rejects(access(paths.get(oldId)), { code: 'ENOENT' });
  const historicalPath = join(dirname(paths.get(oldId)), 'session.v3.jsonl.zstd');
  const historicalBytes = await readFile(historicalPath);
  f.registry.state.archivedSessionIds = [oldId, mixedId, currentId, directId];

  for (const id of [currentId, directId, oldId, mixedId]) {
    const result = await confirmedDelete(f, '/delete-all', [id]);
    assert.deepEqual(result.json().deleted, [id], result.bytes.toString());
    assert.deepEqual(result.json().failed, []);
    await assert.rejects(access(dirname(paths.get(id))), { code: 'ENOENT' });
    if (id === currentId) assert.deepEqual(await readFile(historicalPath), historicalBytes, 'deleting a sibling preserves historical bytes');
  }
  assert.deepEqual((await f.call('/deletion-tasks')).json().sessions, []);
  assert.deepEqual(f.registry.archivedSessionIds, []);
  assert.deepEqual(f.workspace.sessionIds, []);
});

test('official modern backend: cascade preserves forks and unrelated sessions', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const parent = 'session-native-parent';
  const headers = [
    { id: parent },
    { id: 'native-child', parentSession: 'native-parent', origin: 'subagent', delegationDepth: 1 },
    { id: 'native-grandchild', parentSession: 'native-child', origin: 'subagent', delegationDepth: 2 },
    { id: 'native-fork', parentSession: parent },
    { id: 'native-fork-child', parentSession: 'native-fork', origin: 'subagent', delegationDepth: 1 },
    { id: 'native-orphan', parentSession: 'missing-parent', origin: 'subagent', delegationDepth: 1 },
    { id: 'native-blank' },
  ];
  for (const fields of headers) {
    const header = { version: sessionFormatVersion, createdAt: 42, cwd: f.root, isSeeded: false, ...fields };
    const handle = await f.raw.create(header);
    if (fields.id === 'native-orphan') await handle.append([{ seq: 0, time: 42, type: 'user/message', surfaceOp: 'append', data: {
      id: 'orphan-message', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic orphan content' }],
    } }]);
    await handle.flush(); await handle.close();
  }
  f.registry.state.archivedSessionIds = [parent];
  await f.workspace.attachSession(parent);
  const removed = await confirmedDelete(f, '/delete-all', [parent]);
  assert.equal(removed.status, 200, removed.bytes.toString());
  assert.deepEqual(removed.json().deleted.sort(), ['native-child', 'native-grandchild', parent].sort());
  const remaining = (await f.raw.list()).map(item => item.header.id);
  assert.equal(remaining.includes('native-fork'), true);
  assert.equal(remaining.includes('native-fork-child'), true);
  assert.equal(remaining.includes('native-orphan'), true);
  assert.equal(remaining.includes('native-blank'), true);
  const preview = await f.call('/preview', { sessionId: 'native-orphan', scope: 'orphan' });
  assert.equal(preview.status, 400);
  assert.equal(preview.json().error, 'preview-scope-invalid');
  const untouched = await f.raw.open('native-orphan', 'read');
  assert.equal((await untouched.read()).events[0].data.content[0].text, 'Synthetic orphan content');
  await untouched.close();
});

// These origins are not legal in the older pinned Hosts, even those on v4.
for (const origin of usesSessionData ? ['side', 'rewind'] : []) {
  test(`official JSONL: a ${origin} child preserves the inventory and its archived source`, async t => {
    const f = await fixture(t);
    const parent = { version: sessionFormatVersion, id: 'session-source', createdAt: 42, cwd: f.root, isSeeded: false };
    const child = { ...parent, id: `session-${origin}`, createdAt: 84, isSeeded: true, parentSession: parent.id, origin };
    const seed = [{ seq: 0, time: 43, type: 'session/title',
      data: { title: 'Source title', messageSeqs: [], source: { kind: 'user' } } }];
    const fork = f.Session.create(child.id, seed, child, seed.length);
    fork.append('turn/start', { turn: 1 });
    for (const [header, events] of [[parent, seed], [child, fork.snapshotEvents()]]) {
      const handle = await f.raw.create(header, { inheritedEventCount: header.isSeeded ? seed.length : 0 });
      try { await handle.append(events); await handle.flush(); }
      finally { await handle.close(); }
      await f.workspace.attachSession(header.id);
    }
    await f.registry.archiveSession(parent.id);
    const archived = await f.call('/state');
    assert.equal(archived.status, 200, archived.bytes.toString());
    assert.equal(archived.json().sessions.find(row => row.id === parent.id).createdAt, parent.createdAt);
    const unarchived = await f.call('/unarchived');
    assert.equal(unarchived.status, 200, unarchived.bytes.toString());
    assert.equal(unarchived.json().sessions.find(row => row.id === child.id).origin, origin);
    const lineage = await f.call('/lineage');
    assert.equal(lineage.status, 200, lineage.bytes.toString());
    const source = lineage.json().roots.find(row => row.id === parent.id);
    assert.equal(source.status, 'archived');
    assert.equal(source.children.find(row => row.id === child.id).origin, origin);
  });
}

test('official projection cache publishes restored titles and prompt times to cold listing', { skip: !nativeRoot }, async t => {
  const f = await fixture(t, { projections: true });
  const { Session } = f;
  const records = [
    { id: 'session-cache-false', isSeeded: false, title: 'Restored title' },
    { id: 'session-cache-true', isSeeded: true, title: 'Restored title' },
  ];
  if (usesSessionData) records.push({ id: 'session-cache-untitled', isSeeded: false, title: null, v1: true });
  for (const { id, isSeeded, title, v1 } of records) {
    const meta = { version: sessionFormatVersion, id, createdAt: 42, cwd: f.root, isSeeded,
      ...(isSeeded ? { parentSession: 'missing-parent' } : {}) };
    const seed = [{ seq: 0, time: 42, type: 'session/title',
      data: { title: 'Inherited title', messageSeqs: [], source: { kind: 'user' } } }];
    const session = Session.create(id, isSeeded ? seed : [], meta, isSeeded ? 1 : 0);
    if (title !== null) session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } });
    if (usesSessionData) {
      session.append('turn/start', { turn: 1 });
      session.append('user/message', { id: 'message-greeting', role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: 'Later human prompt' }] }, { surfaceOp: 'append' });
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    }
    // Distinguish creation, last human prompt and end-of-turn even on fast CI.
    const events = session.snapshotEvents().map(event => usesSessionData ? { ...event, time: 100 + event.seq } : event);
    const zip = await createExportZip({ plan: planExport([{ id, title, workspaceId: f.workspace.id }]),
      inspect: async () => ({ meta, events, inheritedEventCount: isSeeded ? 1 : 0 }), generatorVersion: 'test' });
    const [bytes] = await Promise.all([buffer(zip.stream), zip.completion]);
    const inspected = await f.inspect(v1 ? asV1Backup(bytes) : bytes);
    const response = await f.call('/import/restore', { token: inspected.token, nonce: inspected.nonce, sessionIds: [id] });
    assert.equal(response.status, 200, response.bytes.toString());
    assert.deepEqual(response.json().restored, [id]);
    const legacy = !usesSessionData && f.cache.cachedSnapshot.length >= 3;
    assert.deepEqual(response.json().warnings, legacy && isSeeded
      ? [{ id, reason: 'title-publication-degraded', detail: 'seeded-cold-list-unsupported' }] : []);
    const observed = usesSessionData ? f.projections.getProjectionsFromCache(meta, ['title', 'sessionListMetadata'])
      : legacy ? f.cache.cachedSnapshot(meta, isSeeded ? 1 : 0, ['title'])
      : f.cache.cachedSnapshot(meta, ['title']);
    assert.ok(observed, `missing cold projection for ${id}`);
    assert.equal(observed.values.title, title);
    assert.equal(observed.asOfSeq, events.at(-1).seq);
    const listed = (await f.call('/state')).json().sessions.find(row => row.id === id);
    assert.equal(listed.title, legacy && isSeeded ? null : title, 'list uses official saved projection without activating the session');
    if (usesSessionData) {
      const promptAt = events.find(event => event.type === 'user/message').time;
      assert.equal(observed.values.sessionListMetadata.lastPromptAt, promptAt);
      assert.equal(listed.updatedAt, promptAt);
      await f.registry.unarchiveSession(id);
      const active = await f.call('/unarchived');
      assert.equal(active.status, 200, active.bytes.toString());
      assert.equal(active.json().sessions.find(row => row.id === id).updatedAt, promptAt);
    }
    const handle = await f.raw.open(id, 'read');
    assert.equal(handle.inheritedEventCount, isSeeded ? 1 : 0);
    assert.deepEqual((await handle.read()).events, events);
    await handle.close();
  }
});

test('official modern backend: incompatible cwd is blocked before restore without changing the ZIP or Host', { skip: !nativeRoot }, async t => {
  const f = await fixture(t);
  const id = 'session-foreign-cwd';
  const cwd = process.platform === 'win32' ? '/home/test/project' : 'C:\\Users\\test\\project';
  const backup = await smallBackup(id, cwd);
  const original = Buffer.from(backup.bytes);
  const preview = await f.inspect(backup.bytes);
  assert.equal(preview.sessions[0].conflict, false);
  assert.equal(preview.sessions[0].restoreBlocked, 'restore-cwd-platform-unsupported');
  const restored = await f.call('/import/restore', { token: preview.token, nonce: preview.nonce, sessionIds: [id] });
  assert.equal(restored.status, 409, restored.bytes.toString());
  assert.equal(restored.json().error, 'restore-cwd-platform-unsupported');
  assert.deepEqual(restored.json().skipped, [{ id, reason: 'restore-cwd-platform-unsupported' }]);
  assert.deepEqual(await f.raw.list(), []);
  assert.deepEqual(f.registry.archivedSessionIds, []);
  assert.deepEqual(f.workspace.sessionIds, []);
  assert.deepEqual(backup.bytes, original);
});
