import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePersistenceCompat, sessionCwdRestoreIssue } from '../lib/persistence-compat.js';

const HEADER = Object.freeze({
  id: 'session-modern',
  version: 2,
  cwd: '/workspace',
  createdAt: 42,
  isSeeded: false,
});

const HEADER_V3 = Object.freeze({
  ...HEADER,
  version: 3,
});

const HEADER_V4 = Object.freeze({
  ...HEADER,
  version: 4,
});

test('preserves the modern public locate contract for a session-scoped purge location', async () => {
  const raw = {
    async list() { return [{ header: HEADER, revision: 'rev' }]; },
    async open() { throw new Error('unused'); },
    async locate(header) {
      assert.equal(this, raw);
      assert.equal(header, HEADER);
      return { kind: 'jsonl', path: '/sessions/session-modern/session.v2.jsonl' };
    },
  };
  const view = resolvePersistenceCompat(raw);
  assert.deepEqual(await view.locate(HEADER), {
    kind: 'jsonl',
    path: '/sessions/session-modern/session.v2.jsonl',
  });
  raw.locate = async () => undefined;
  assert.equal(await view.locate(HEADER), undefined);
  for (const location of [
    { kind: '', path: '/sessions/session-modern/session.v2.jsonl' },
    { kind: 'jsonl', path: 'session-modern/session.v2.jsonl' },
    { path: '/sessions/session-modern/session.v2.jsonl' },
  ]) {
    raw.locate = async () => location;
    await assert.rejects(view.locate(HEADER), { code: 'session-location-unavailable' });
  }
  assert.equal(view.create, undefined);
  assert.equal(view.append, undefined);
});

test('preserves a legacy inspection surface and its method receiver', async () => {
  const legacy = {
    marker: 'legacy',
    async inspect(id) {
      assert.equal(this, legacy);
      return { meta: { id }, events: [] };
    },
  };

  const view = resolvePersistenceCompat(legacy);

  assert.equal(view, legacy);
  assert.deepEqual(await view.inspect('session-legacy'), {
    meta: { id: 'session-legacy' },
    events: [],
  });
});

test('refuses non-object snapshots and invalid snapshot counters', async () => {
  const listings = [
    ['not-an-object'],
    [null],
    [{ header: HEADER, revision: 'rev-1', eventCount: -1 }],
    [{ header: HEADER, revision: 'rev-1', eventCount: 1.5 }],
    [{ header: HEADER, revision: 'rev-1', sizeBytes: -2 }],
    [{ header: HEADER, revision: 'rev-1', sizeBytes: '128' }],
  ];
  for (const listing of listings) {
    const view = resolvePersistenceCompat({
      async list() { return listing; },
      async open() { throw new Error('not used'); },
    });
    await assert.rejects(view.listSnapshots(), { code: 'persistence-response-invalid' });
  }
});

test('refuses persistence without a readable surface or a valid read handle', async () => {
  for (const raw of [{}, { list: async () => [] }, { open: async () => ({}) }]) {
    assert.throws(() => resolvePersistenceCompat(raw), { code: 'persistence-read-unsupported' });
  }
  for (const handle of [null, {}, { close: async () => {} }]) {
    const view = resolvePersistenceCompat({
      async list() { return []; },
      async open() { return handle; },
    });
    await assert.rejects(view.inspect(HEADER.id), { code: 'persistence-response-invalid' });
  }
});

test('forwards createWriteHandle to modern persistence after validating the header', async () => {
  const created = [];
  const raw = {
    async list() { return []; },
    async open() { throw new Error('not used'); },
    async locate() { return { kind: 'jsonl', path: '/sessions/ordinary/session.jsonl' }; },
    async create(...args) { created.push(args); return { marker: 'write-handle' }; },
  };
  const view = resolvePersistenceCompat(raw);
  assert.equal(typeof view.createWriteHandle, 'function');
  const handle = await view.createWriteHandle(HEADER, { mode: 'create' });
  assert.deepEqual(handle, { marker: 'write-handle' });
  assert.equal(created.length, 1);
  assert.equal(created[0][0], HEADER);
  await assert.rejects(view.createWriteHandle({ ...HEADER, version: 1 }, {}),
    { code: 'persistence-response-invalid' });
  assert.equal(created.length, 1, 'an invalid header never reaches the backend');
});

test('a stat-only backend remains readable without advertising a restorable writer', async () => {
  const snapshot = { header: HEADER, revision: 'stored-1' };
  const view = resolvePersistenceCompat({
    async list() { return [snapshot]; },
    async stat() { return snapshot; },
    async open() {
      return { header: HEADER, inheritedEventCount: 0, async read() { return { events: [] }; }, async close() {} };
    },
    async create() { assert.fail('an unsupported restore must never write data'); },
  });
  assert.equal(view.createWriteHandle, undefined);
  assert.deepEqual(await view.list(), [HEADER]);
  assert.deepEqual((await view.readSession(HEADER.id)).events, []);
  assert.equal(await view.locate(HEADER), undefined);
});

test('title-only reads return the last non-empty session title', async () => {
  const events = [
    { seq: 0, type: 'session/title', data: { title: '  ' } },
    { seq: 1, type: 'session/title', data: { title: 'first' } },
    { seq: 2, type: 'user/message', data: { text: 'hello' } },
    { seq: 3, type: 'session/title', data: { title: 'final' } },
  ];
  const view = resolvePersistenceCompat({
    async list() { return []; },
    async open() {
      return {
        header: HEADER, inheritedEventCount: 0,
        async read() { return { events }; }, async close() {},
      };
    },
  });
  assert.equal(await view.readTitle(HEADER.id), 'final');

  const noTitle = resolvePersistenceCompat({
    async list() { return []; },
    async open() {
      return {
        header: HEADER, inheritedEventCount: 0,
        async read() { return []; }, async close() {},
      };
    },
  });
  assert.equal(await noTitle.readTitle(HEADER.id), undefined);
});

test('maps modern snapshots to legacy headers and forwards opaque revisions', async () => {
  const revision = 'backend-owned:revision:42';
  const snapshot = Object.freeze({ header: HEADER, revision, eventCount: 3, sizeBytes: 128 });
  const raw = {
    async list() {
      assert.equal(this, raw);
      return [snapshot];
    },
    async open() { throw new Error('not used'); },
  };

  const view = resolvePersistenceCompat(raw);

  assert.deepEqual(await view.list(), [HEADER]);
  const snapshots = await view.listSnapshots();
  assert.deepEqual(snapshots, [snapshot]);
  assert.equal(snapshots[0].revision, revision);
  assert.equal(view.locate, undefined);
  assert.equal(view.create, undefined);
  assert.equal(view.append, undefined);
});

test('opens modern persistence for exact read access and always closes after success', async () => {
  const events = Object.freeze([
    { seq: 0, type: 'session/start', data: {} },
    { seq: 1, type: 'user/message', data: { text: 'hello' } },
  ]);
  const openCalls = [];
  const readCalls = [];
  let closes = 0;
  const handle = {
    header: HEADER,
    inheritedEventCount: 0,
    async read(...args) {
      assert.equal(this, handle);
      readCalls.push(args);
      return events;
    },
    async close() {
      assert.equal(this, handle);
      closes += 1;
    },
  };
  const raw = {
    async list() { return [{ header: HEADER, revision: 'rev-1' }]; },
    async open(...args) {
      assert.equal(this, raw);
      openCalls.push(args);
      return handle;
    },
  };

  const inspected = await resolvePersistenceCompat(raw).inspect(HEADER.id);

  assert.deepEqual(inspected, { meta: HEADER, events });
  assert.deepEqual(openCalls, [[HEADER.id, 'read']]);
  assert.deepEqual(readCalls, [[0, undefined]]);
  assert.equal(closes, 1);
});

test('accepts v3 headers and unwraps event slices returned by the current read contract', async () => {
  const events = Object.freeze([
    { seq: 0, type: 'session/start', data: {} },
    { seq: 1, type: 'user/message', data: { text: 'hello' } },
  ]);
  const handle = {
    header: HEADER_V3,
    inheritedEventCount: 0,
    async read(...args) {
      assert.deepEqual(args, [0, undefined]);
      return { eventState: { nextOffset: events.length }, events };
    },
    async close() {},
  };
  const raw = {
    async list() { return [{ header: HEADER_V3, revision: 'rev-v3' }]; },
    async open(id, mode) {
      assert.deepEqual([id, mode], [HEADER_V3.id, 'read']);
      return handle;
    },
  };

  const view = resolvePersistenceCompat(raw);

  assert.deepEqual(await view.list(), [HEADER_V3]);
  assert.deepEqual(await view.inspect(HEADER_V3.id), { meta: HEADER_V3, events });
});

test('accepts v4 headers published by the current Host persistence contract', async () => {
  const handle = {
    header: HEADER_V4,
    inheritedEventCount: 0,
    async read() { return { events: [] }; },
    async close() {},
  };
  const raw = {
    async list() { return [{ header: HEADER_V4, revision: 'rev-v4' }]; },
    async open(id, mode) {
      assert.deepEqual([id, mode], [HEADER_V4.id, 'read']);
      return handle;
    },
  };

  const view = resolvePersistenceCompat(raw);

  assert.deepEqual(await view.list(), [HEADER_V4]);
  assert.deepEqual(await view.inspect(HEADER_V4.id), { meta: HEADER_V4, events: [] });
});

test('closes a modern read handle when reading fails', async () => {
  const failure = Object.assign(new Error('read failed'), { code: 'backend-read-failed' });
  let closes = 0;
  const raw = {
    async list() { return [{ header: HEADER, revision: 'rev-1' }]; },
    async open() {
      return {
        header: HEADER,
        inheritedEventCount: 0,
        async read() { throw failure; },
        async close() { closes += 1; },
      };
    },
  };

  await assert.rejects(resolvePersistenceCompat(raw).inspect(HEADER.id), (error) => error === failure);
  assert.equal(closes, 1);
});

test('refuses malformed or ambiguous modern persistence responses', async () => {
  const malformedListings = [
    null,
    [HEADER],
    [{ header: null, revision: 'rev-1' }],
    [{ header: { ...HEADER, id: '' }, revision: 'rev-1' }],
    [{ header: HEADER, revision: '' }],
    [
      { header: HEADER, revision: 'rev-1' },
      { header: { ...HEADER }, revision: 'rev-2' },
    ],
  ];
  for (const listing of malformedListings) {
    const view = resolvePersistenceCompat({
      async list() { return listing; },
      async open() { throw new Error('not used'); },
    });
    await assert.rejects(view.listSnapshots(), { code: 'persistence-response-invalid' });
  }

  const malformedHandle = resolvePersistenceCompat({
    async list() { return [{ header: HEADER, revision: 'rev-1' }]; },
    async open() {
      return {
        header: { ...HEADER, id: 'another-session' },
        inheritedEventCount: 0,
        async read() { return []; },
        async close() {},
      };
    },
  });
  await assert.rejects(malformedHandle.inspect(HEADER.id), { code: 'persistence-response-invalid' });

  const malformedEvents = resolvePersistenceCompat({
    async list() { return [{ header: HEADER, revision: 'rev-1' }]; },
    async open() {
      return {
        header: HEADER,
        inheritedEventCount: 0,
        async read() { return null; },
        async close() {},
      };
    },
  });
  await assert.rejects(malformedEvents.inspect(HEADER.id), { code: 'persistence-response-invalid' });
});

test('refuses incomplete or invalid current Host headers from both list and inspect', async () => {
  const malformedHeaders = [
    { id: HEADER.id },
    { ...HEADER, version: 1 },
    { ...HEADER, version: '2' },
    { ...HEADER, createdAt: -1 },
    { ...HEADER, createdAt: 1.5 },
    { ...HEADER, createdAt: '42' },
    { ...HEADER, isSeeded: 'false' },
    { ...HEADER, cwd: 42 },
    { ...HEADER, cwd: 'relative/path' },
    { ...HEADER, parentSession: 42 },
    { ...HEADER, origin: 'chat' },
    { ...HEADER, origin: 'side' },
    { ...HEADER_V3, origin: 'rewind' },
    { ...HEADER_V4, origin: 'unknown' },
    { ...HEADER_V4, origin: null },
    { ...HEADER, delegationDepth: -1 },
    { ...HEADER, delegationDepth: 1.5 },
    { ...HEADER, agentPreset: 42 },
    { ...HEADER, seedLength: 0 },
  ];

  for (const header of malformedHeaders) {
    const listing = resolvePersistenceCompat({
      async list() { return [{ header, revision: 'rev-invalid' }]; },
      async open() { throw new Error('not used'); },
    });
    await assert.rejects(listing.listSnapshots(), { code: 'persistence-response-invalid' });

    let closes = 0;
    const inspection = resolvePersistenceCompat({
      async list() { return [{ header: HEADER, revision: 'rev-valid' }]; },
      async open() {
        return {
          header,
          inheritedEventCount: 0,
          async read() { return []; },
          async close() { closes += 1; },
        };
      },
    });
    await assert.rejects(inspection.inspect(HEADER.id), { code: 'persistence-response-invalid' });
    assert.equal(closes, 1);
  }
});

test('accepts valid current Host optional fields and preserves unknown header extensions', async () => {
  const header = Object.freeze({
    ...HEADER,
    parentSession: 'parent-session',
    isSeeded: true,
    origin: 'subagent',
    delegationDepth: 1,
    agentPreset: 'coder',
    extension: { retained: true },
  });
  const snapshot = Object.freeze({ header, revision: 'opaque-revision' });
  const view = resolvePersistenceCompat({
    async list() { return [snapshot]; },
    async open() { throw new Error('not used'); },
  });

  assert.equal((await view.list())[0], header);
  assert.equal((await view.listSnapshots())[0], snapshot);
});

test('v4 side and rewind children preserve a mixed inventory and their exact read and write headers', async () => {
  const children = ['side', 'rewind'].map(origin => Object.freeze({
    ...HEADER_V4, id: `session-${origin}`, parentSession: HEADER_V4.id, isSeeded: true, origin,
  }));
  const headers = [HEADER_V4, ...children];
  const events = [{ seq: 0, time: 42, type: 'session/title', data: { title: 'Source' } }];
  const view = resolvePersistenceCompat({
    async list() { return headers.map(header => ({ header, revision: 'rev' })); },
    async open(id) {
      return { header: headers.find(header => header.id === id), inheritedEventCount: 1,
        async read() { return { events }; }, async close() {} };
    },
    async locate() { throw new Error('not used'); },
    async create(header, options) { return { header, options }; },
  });
  assert.deepEqual(await view.list(), headers);
  for (const header of children) {
    const source = await view.readSession(header.id);
    assert.deepEqual(source, { meta: header, events, inheritedEventCount: 1 });
    const options = { inheritedEventCount: source.inheritedEventCount };
    assert.deepEqual(await view.createWriteHandle(source.meta, options), { header, options });
  }
});

test('refuses inherited sessions before reading away lineage evidence and closes the handle', async () => {
  let reads = 0;
  let closes = 0;
  const raw = {
    async list() { return [{ header: { ...HEADER, isSeeded: true }, revision: 'rev-fork' }]; },
    async open() {
      return {
        header: { ...HEADER, isSeeded: true },
        inheritedEventCount: 2,
        async read() { reads += 1; return []; },
        async close() { closes += 1; },
      };
    },
  };

  await assert.rejects(resolvePersistenceCompat(raw).inspect(HEADER.id), {
    code: 'session-inspection-unsupported',
    status: 501,
  });
  assert.equal(reads, 0);
  assert.equal(closes, 1);
});

test('title-only reads close a fork handle after a failed read without masking the failure', async () => {
  let closed = false;
  const view = resolvePersistenceCompat({
    async list() { return []; },
    async open() {
      return {
        header: { ...HEADER, isSeeded: true }, inheritedEventCount: 2,
        async read() { throw Object.assign(new Error('unreadable fork'), { code: 'read-failed' }); },
        async close() { closed = true; },
      };
    },
  });
  await assert.rejects(view.readTitle(HEADER.id), { code: 'read-failed' });
  assert.equal(closed, true);
});

test('full read preserves a fork boundary beside its inherited and local events', async () => {
  const events = [{ seq: 0 }, { seq: 1 }, { seq: 2 }];
  let closed = 0;
  const header = { ...HEADER_V3, isSeeded: true, parentSession: 'parent' };
  const view = resolvePersistenceCompat({
    async list() { return []; },
    async open(id, mode) {
      assert.deepEqual([id, mode], [HEADER.id, 'read']);
      return { header, inheritedEventCount: 2,
        async read() { return { events }; }, async close() { closed++; } };
    },
  });
  assert.equal(typeof view.readSession, 'function');
  assert.deepEqual(await view.readSession(HEADER.id), { meta: header, events, inheritedEventCount: 2 });
  assert.equal(closed, 1);
  await assert.rejects(view.inspect(HEADER.id), { code: 'session-inspection-unsupported' });
});

test('full reads reject inconsistent fork boundaries and still close handles', async () => {
  for (const [seeded, count, events] of [[false, 1, [{ seq: 0 }]], [true, 2, [{ seq: 0 }]], [true, -1, []], [true, 1.5, []]]) {
    let closed = 0;
    const view = resolvePersistenceCompat({
      async list() { return []; },
      async open() { return { header: { ...HEADER_V3, isSeeded: seeded }, inheritedEventCount: count,
        async read() { return { events }; }, async close() { closed++; } }; },
    });
    assert.equal(typeof view.readSession, 'function');
    await assert.rejects(view.readSession(HEADER.id), { code: 'persistence-response-invalid' });
    assert.equal(closed, 1);
  }
});


test('reads the current Host session location from stat snapshots', async () => {
  const location = { kind: 'jsonl', path: '/sessions/session-modern/session.v4.jsonl.zstd' };
  const raw = {
    async list() { return []; },
    async open() { throw new Error('not used'); },
    async stat(id) {
      assert.equal(this, raw);
      assert.equal(id, HEADER.id);
      return { header: HEADER, revision: 'rev-v4', formatStatus: 'current', location };
    },
  };
  const view = resolvePersistenceCompat(raw);
  assert.deepEqual(await view.locate(HEADER), location);

  raw.stat = async () => undefined;
  assert.equal(await view.locate(HEADER), undefined);

  raw.stat = async () => ({ header: { ...HEADER, id: 'another-session' }, location });
  await assert.rejects(view.locate(HEADER), { code: 'session-location-unavailable' });

  raw.stat = async () => ({ header: HEADER, location: { kind: 'jsonl', path: 'relative/path' } });
  await assert.rejects(view.locate(HEADER), { code: 'session-location-unavailable' });
});


test('restore cwd compatibility distinguishes foreign paths without changing native path semantics', () => {
  const cases = [
    [undefined, 'linux', undefined],
    [undefined, 'win32', undefined],
    ['/home/test/project', 'linux', undefined],
    ['/home/test/project', 'win32', 'restore-cwd-platform-unsupported'],
    ['/tmp/project\\with-backslash', 'linux', undefined],
    ['//server/share/project', 'linux', undefined],
    ['//server/share/project', 'win32', undefined],
    ['/\\server\\share/project', 'linux', undefined],
    ['/\\server\\share/project', 'win32', undefined],
    ['//?/C:/project', 'linux', undefined],
    ['//?/C:/project', 'win32', undefined],
    ['C:\\Users\\test\\project', 'linux', 'restore-cwd-platform-unsupported'],
    ['c:/projects/test/项目', 'darwin', 'restore-cwd-platform-unsupported'],
    ['C:\\Users\\test\\project', 'win32', undefined],
    ['c:/projects/test/项目', 'win32', undefined],
    ['\\\\server\\share\\project', 'linux', 'restore-cwd-platform-unsupported'],
    ['\\\\server\\share\\project', 'win32', undefined],
    ['C:project', 'linux', 'restore-cwd-invalid'],
    ['C:project', 'win32', 'restore-cwd-invalid'],
    ['relative/project', 'linux', 'restore-cwd-invalid'],
    ['relative/project', 'win32', 'restore-cwd-invalid'],
    ['', 'linux', 'restore-cwd-invalid'],
    [null, 'linux', 'restore-cwd-invalid'],
    [12, 'win32', 'restore-cwd-invalid'],
    ['/tmp/with\0nul', 'linux', 'restore-cwd-invalid'],
  ];
  for (const [cwd, platform, expected] of cases) {
    assert.equal(sessionCwdRestoreIssue(cwd, platform), expected, `${platform}: ${JSON.stringify(cwd)}`);
  }
});
