import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const moduleRoot = process.env.DSH_CLIENT_MODULE_ROOT;
const skip = !moduleRoot && 'Run scripts/check-client-host.mjs with a pinned client fixture';
const pluginPath = fileURLToPath(new URL('../lib/client.js', import.meta.url));
let host;

if (moduleRoot) {
  const root = resolve(moduleRoot);
  const fixture = JSON.parse(await readFile(join(root, '..', 'package.json'), 'utf8'));
  host = fixture.dependencies['@deepseek-ai/dsh-client-ui-react']
    ? await loadBrowserHost(root) : await loadLegacyHost(root);
}

// In 0.3 the React provider and primitives are browser rows. Run their
// published bundles in one realm, with the same three shell seeds as Web.
async function loadBrowserHost(root, isolated = false) {
  const require = createRequire(join(root, '__client-contract.cjs'));
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://test.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  test.after(() => dom.window.close());
  Object.assign(dom.window, { TextEncoder, TextDecoder, structuredClone });
  const evaluate = async path => vm.runInContext(await readFile(path, 'utf8'), dom.getInternalVMContext(), { filename: path });
  const pkgRoot = name => join(root, '@deepseek-ai', 'dsh-client-' + name);
  const cordis = await import(pathToFileURL(join(root, '@deepseek-ai/cordis/lib/index.js')));
  const store = await import(pathToFileURL(join(pkgRoot('store'), 'lib/index.js')));
  let bootstrap;
  dom.window.__ModuleLoader__ = { load(row) { bootstrap = row; } };
  await evaluate(join(pkgRoot('modules'), 'lib/client.js'));
  const loader = bootstrap.factory(() => assert.fail('Unexpected bootstrap dependency'));
  const target = { mode: 'queue', pendingQueue: [], load(row) { this.pendingQueue.push(row); } };
  dom.window.__ModuleLoader__ = target;
  const packages = ['ui-react', 'ui-slots', 'ui-primitives', 'ui-renderer', 'locale', 'ui-settings-general'];
  const rows = [];
  for (const dir of [...packages.map(pkgRoot), fileURLToPath(new URL('..', import.meta.url))]) {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    rows.push({ id: pkg.name, rev: pkg.version, url: pkg.name + '/lib/client.js', ...pkg.dsh.client });
    const lib = join(dir, 'lib');
    if (dir === pkgRoot('ui-react')) {
      for (const file of await readdir(lib)) if (/^client\..+\.js$/.test(file)) await evaluate(join(lib, file));
    }
    if (pkg.name === 'dsh-archived-chats' && isolated) {
      // Use a separate JS realm for the plugin. The published Host still
      // controls resolution, ownership, activation and the modal layer stack.
      assert.notEqual(pkg.dsh.client.immediately, true, 'immediate modules cannot opt into script isolation');
      rows.at(-1).isolation = 'scriptandstyle';
      const doc = dom.window.document;
      const frame = doc.body.appendChild(doc.createElement('iframe'));
      frame.contentWindow.__ModuleLoader__ = target;
      frame.contentWindow.eval(await readFile(join(lib, 'client.js'), 'utf8'));
    } else await evaluate(join(lib, 'client.js'));
  }
  const system = loader.createClientModuleSystem(target, { id: bootstrap.id, exports: loader }, {
    boot: { rev: 'test', entries: rows, batches: [{ phase: 'bootstrap', url: 'boot.js', rev: '1', entries: rows.filter(row => !row.isolation).map(row => row.id) }] },
    staticModules: [{ id: '@deepseek-ai/cordis', factory: () => cordis }, { id: 'zod', factory: () => require('zod') },
      store.__$dsh_client_module_manifest],
    loadBundle: () => assert.fail('The isolated contract must not fetch a browser bundle'),
  });
  test.after(() => system.dispose?.());
  const client = name => system.import('@deepseek-ai/dsh-client-' + name + '/client');
  const React = await system.import('react');
  const { flushSync, version } = await system.import('react-dom');
  const { createRoot } = await system.import('react-dom/client');
  assert.equal(React.version, '19.3.1');
  assert.equal(version, React.version);
  const render = element => {
    const container = dom.window.document.createElement('div');
    const mounted = createRoot(container);
    try {
      flushSync(() => mounted.render(element));
      return container.innerHTML;
    } finally { mounted.unmount(); }
  };
  return { ...cordis, ...await client('ui-renderer'), ...await client('locale'), React, render, system,
    primitives: await client('ui-primitives'), settings: await client('ui-settings-general'),
    plugin: await system.import('dsh-archived-chats/client') };
}

async function loadLegacyHost(root) {
  const { registerHooks } = await import('node:module');
  // rc.5 publishes CSS module imports. Node supplies class names for semantic
  // rendering only; this test deliberately makes no layout or browser claim.
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.css')) {
        readFileSync(new URL(url), 'utf8');
        return { format: 'module', shortCircuit: true,
          source: 'export default new Proxy({}, { get: (_, key) => String(key) });' };
      }
      return nextLoad(url, context);
    },
  });
  test.after(() => hooks.deregister());
  const require = createRequire(join(root, '__client-contract.cjs'));
  const native = name => import(pathToFileURL(join(root, '@deepseek-ai', name, 'lib/index.js')).href);
  const [cordis, slots, primitives, store] = await Promise.all([
    native('cordis'), native('dsh-client-ui-slots'), native('dsh-client-ui-primitives'), native('dsh-client-store'),
  ]);
  const modules = new Map([
    ['@deepseek-ai/cordis', cordis], ['@deepseek-ai/dsh-client-ui-slots', slots],
    ['@deepseek-ai/dsh-client-ui-primitives', primitives], ['@deepseek-ai/dsh-client-store', store],
    ...['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'].map(name => [name, require(name)]),
  ]);
  const evaluate = async (path, target) => {
    const styles = new Map();
    vm.runInNewContext(await readFile(path, 'utf8'), {
      window: { __ModuleLoader__: target },
      navigator: { language: 'en', languages: ['en'] },
      document: { body: null, querySelector: () => null, querySelectorAll: () => [],
        getElementById: id => styles.get(id) ?? null,
        createElement: () => ({ dataset: {}, setAttribute() {}, remove() { styles.delete(this.id); } }),
        head: { appendChild(node) { styles.set(node.id, node); } } },
      Symbol, console, setTimeout, clearTimeout, queueMicrotask,
    }, { filename: path });
  };
  const load = async path => {
    let definition;
    await evaluate(path, { load(value) { definition = value; } });
    assert.equal(typeof definition?.factory, 'function', `${path} must register a client factory`);
    return definition.factory(name => {
      assert.ok(modules.has(name), `Unprovided client dependency: ${name}`);
      return modules.get(name);
    });
  };
  const locale = await load(join(root, '@deepseek-ai/dsh-client-locale/lib/client.js'));
  const renderer = await load(join(root, '@deepseek-ai/dsh-client-ui-renderer/lib/client.js'));
  const moduleSystem = await load(join(root, '@deepseek-ai/dsh-client-modules/lib/client.js'));
  const plugin = await load(pluginPath);
  return { ...cordis, ...renderer, ...locale, primitives, plugin, React: require('react'),
    render: require('react-dom/server').renderToStaticMarkup, moduleSystem, modules, evaluate };
}

async function legacySystem(t) {
  const target = { mode: 'queue', pendingQueue: [], load(value) { this.pendingQueue.push(value); } };
  const system = new host.moduleSystem.ClientModuleSystem({
    manifest: { rev: 'isolated-client-contract', modules: [], plugins: [] },
    staticModules: [], registrationTarget: target,
    bootstrapModule: { id: '@deepseek-ai/dsh-client-modules', exports: host.moduleSystem },
    loadBundle: () => assert.fail('The isolated contract must not fetch a browser bundle'),
  });
  t.after(() => system.dispose?.());
  for (const id of ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives']) {
    target.load({ id, factory: () => host.modules.get(id) });
  }
  await host.evaluate(pluginPath, target);
  return system;
}

test('published Host module loader accepts and materializes the plugin lazy-CJS entry', { skip }, async t => {
  const system = host.system ?? await legacySystem(t);
  const entry = await system.import('dsh-archived-chats/client');
  assert.equal(typeof entry.apply, 'function');
  if (host.settings) {
    const current = Array.from(system.activeRecords()).find(record => record.exports === entry);
    assert.match(current.meta().stylesheets['archive.css'].text(), /\.dac-preview-feed\{/);
    assert.equal(entry.__test.resolvePreviewPrimitives(() => host.primitives).UserMessageBubble,
      host.primitives.UserMessageBubble);
    assert.ok(host.primitives.UserMessageBubble);
  }
  assert.deepEqual(Array.from(entry.inject), ['slots', 'locale']);
  assert.equal(entry.__test.HostButton({ children: 'Archive' }).type, host.primitives.Button);
  assert.equal(await system.import('dsh-archived-chats'), entry, 'Host caches the same materialized entry');
});

test('published Host primitives render archive controls with their real React implementations', { skip }, () => {
  const { plugin, primitives, render } = host;
  const api = plugin.__test;
  const resolved = api.resolvePreviewPrimitives(name => {
    assert.equal(name, '@deepseek-ai/dsh-client-ui-primitives');
    return primitives;
  });
  for (const name of ['Button', 'Input', 'Modal', 'Menu', 'Tooltip', 'MarkdownText', 'Toast']) {
    assert.equal(resolved[name], primitives[name]);
    assert.ok(resolved[name], `Host must export ${name}`);
  }
  const button = api.HostButton({ className: 'dac-btn-primary', disabled: true, children: 'Archive' });
  assert.equal(button.type, primitives.Button);
  const buttonMarkup = render(button);
  assert.match(buttonMarkup, /<button\b/);
  assert.match(buttonMarkup, /disabled=""/);
  assert.match(buttonMarkup, />Archive<\/button>/);
  for (const className of ['dac-iconbtn', 'dac-lineage-copy']) {
    const control = api.HostButton({ className, 'aria-label': 'Copy', children: host.React.createElement('svg', { width: 16 }) });
    assert.equal(control.props.size, 'sm');
    assert.match(render(control), /class="[^"]*\bdac-native-control dac-native-iconbtn\b/);
  }
  const input = api.HostInput({ type: 'text', defaultValue: 'release check', 'aria-label': 'Tags' });
  assert.equal(input.type, primitives.Input);
  const inputMarkup = render(input);
  assert.match(inputMarkup, /aria-label="Tags"/);
  assert.match(inputMarkup, /value="release check"/);
});

async function runtime(t, client = host) {
  const ctx = new client.Context();
  t.after(() => ctx.fiber.dispose());
  new client.SlotRegistry(ctx);
  const locale = new client.LocaleRuntime(ctx);
  ctx.provide('locale', locale);
  const slots = ctx.get('slots');
  slots.register({ name: 'root', children: {
    ...(client.settings ? {} : { 'settings.section': { kind: 'list', scope: 'root' } }),
    'workspace.toast': { kind: 'keyed', scope: 'root' },
    'sidebar.settings': { kind: 'single', scope: 'root' },
  } }, () => null);
  if (client.settings) {
    // Let the published settings plugin own the section and navigation store.
    // Supply only the surrounding shell services, without a remote connection.
    const services = {
      connection: {}, remote: { $host: { isLoopback: false }, settings: {} }, 'remote.settings': {}, configForms: {},
      shortcuts: { register: () => () => {}, catalog: {} }, modules: client.system,
      remoteAccess: { whenAccess: (id, callback) => callback() },
    };
    for (const [key, service] of Object.entries(services)) ctx.provide(key, service);
    await ctx.plugin(client.settings).await();
    assert.equal(slots.entriesOfSlot('settings.section')[0].options.id, 'general');
    const shell = slots.entriesOfSlot('sidebar.settings')[0].store.create();
    return { ctx, slots, locale, shell };
  }
  return { ctx, slots, locale };
}

test('published Cordis, slot registry and locale activate and unload the archive settings contribution', { skip }, async t => {
  const { ctx, slots, locale } = await runtime(t);
  const before = slots.entriesOfSlot('settings.section').map(row => row.options.id);
  const fiber = ctx.plugin(host.plugin);
  await fiber.await();
  const sections = slots.entriesOfSlot('settings.section');
  assert.equal(sections.length, before.length + 1);
  const archive = sections.find(row => row.options.id === 'archived-chats');
  const archiveIcon = () => slots.entriesOfSlot('settings.section.icon').find(row => row.options.id === archive.options.id);
  if (host.settings) {
    const icon = archiveIcon().component({ size: 16, active: true });
    assert.equal(icon.type, host.primitives.IconArchiveOutlineMedium);
    assert.equal(icon.props.size, 16);
    assert.match(host.render(icon), /<svg\b/);
  }
  assert.equal(archive.options.label(), 'Archive Management');
  locale.setLocale('zh');
  assert.equal(archive.options.label(), '归档管理');
  const injected = archive.inject();
  assert.equal(typeof injected.subscribeArchiveChanges(() => {}), 'function');
  await injected.refreshWorkspaceArchiveConsumers();
  await fiber.dispose();
  assert.deepEqual(slots.entriesOfSlot('settings.section').map(row => row.options.id), before);
  if (host.settings) {
    assert.equal(archiveIcon(), undefined);
    await verifyScopedDialog(t);
  }
  assert.equal(locale.bind(host.plugin.SETTINGS_NS)('nav'), 'nav');
});

async function verifyScopedDialog(t) {
  const client = await loadBrowserHost(resolve(moduleRoot), true);
  const { ctx, slots } = await runtime(t, client);
  const fiber = ctx.plugin(client.plugin);
  await fiber.await();
  const entry = slots.entriesOfSlot('settings.section').find(row => row.options.id === 'archived-chats');
  const record = Array.from(client.system.activeRecords()).find(row => row.exports === client.plugin);
  assert.equal(record.isolation.style, true);
  assert.equal(record.isolation.script, true);
  assert.match(record.meta().stylesheets['archive.css'].text(), /\.dac-preview-dialog\{/);
  // A raw body portal loses the scoped stylesheet. Verify that the settings
  // section supplies its document portal to dialogs, retaining Host controls.
  const h = client.React.createElement;
  const Portal = ({ children }) => h('section', { 'data-probe': 'scoped' }, children);
  const provider = entry.component({ useDocumentPortal: () => Portal });
  const content = h(client.plugin.__test.HostModal, { title: 'Archive', className: 'dac-confirm-overlay', onClick() {} },
    h(client.primitives.UserMessageBubble, null, 'Scoped preview'));
  const markup = client.render(client.React.cloneElement(provider, {}, content));
  assert.match(markup, /data-probe="scoped"/);
  assert.match(markup, /Scoped preview/);
  assert.match(markup, /data-shortcut-modal="dsh-archived-chats"/);
  await fiber.dispose();
}

test('published slot registry accepts the archive toast shadow and releases it on plugin unload', { skip }, async t => {
  const { ctx, slots, shell } = await runtime(t);
  let opened;
  if (!shell) slots.register({ name: 'sidebar.settings', store: {
    create: () => ({ actions: { openSection(id) { opened = id; } } }),
  } }, () => null);
  const original = props => host.React.createElement('span', null, props.display().text);
  const keys = ['archived', 'stoppedAndArchived'];
  for (const key of keys) slots.register({ name: 'workspace.toast', key, inject: () => ({}) }, original);
  const fiber = ctx.plugin(host.plugin);
  await fiber.await();
  for (const key of keys) {
    const winner = slots.entriesOfSlot('workspace.toast').find(row => row.options.key === key);
    assert.notEqual(winner.component, original);
    let dismissed = 0;
    const wrapped = winner.component({ display: () => ({ text: 'Archived', actions: [{ label: 'Undo' }] }),
      dismissToast() { dismissed++; } });
    assert.equal(wrapped.type, original);
    const actions = wrapped.props.display().actions;
    assert.deepEqual(Array.from(actions, action => action.label), ['Undo', 'View']);
    actions[1].onClick();
    if (shell) assert.equal(shell.getSnapshot().open, true);
    assert.equal(shell ? shell.getSnapshot().activeId : opened, 'archived-chats');
    assert.equal(dismissed, 1);
    shell?.actions.close();
    opened = undefined;
  }
  await fiber.dispose();
  for (const key of keys) {
    assert.equal(slots.entriesOfSlot('workspace.toast').find(row => row.options.key === key).component, original);
  }
});
