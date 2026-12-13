import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(root, path), 'utf8');
const packageManifest = JSON.parse(read('package.json'));
const packageLock = JSON.parse(read('package-lock.json'));
const packageVersion = packageManifest.version;
const publicReadmes = [
  'README.md',
  'README.en.md',
  'README.ja.md',
  'README.es.md',
  'README.fr.md',
  'README.de.md',
  'README.ru.md',
  'README.pt-BR.md',
];
const declaredScreenshots = JSON.parse(read('screenshots.json'));
const publicRoutes = [
  'GET  /plugins/dsh-archived-chats/about',
  'POST /plugins/dsh-archived-chats/about/check-updates',
  'POST /plugins/dsh-archived-chats/about/install-update',
  'GET  /plugins/dsh-archived-chats/state',
  'GET  /plugins/dsh-archived-chats/stats',
  'GET  /plugins/dsh-archived-chats/lineage',
  'POST /plugins/dsh-archived-chats/unarchived/delete',
  'GET  /plugins/dsh-archived-chats/workspace-archive/workspaces',
  'POST /plugins/dsh-archived-chats/workspace-archive/preview',
  'POST /plugins/dsh-archived-chats/workspace-archive/apply',
  'POST /plugins/dsh-archived-chats/preview',
  'POST /plugins/dsh-archived-chats/preview/image',
  'POST /plugins/dsh-archived-chats/search',
  'POST /plugins/dsh-archived-chats/export',
  'POST /plugins/dsh-archived-chats/import/inspect',
  'POST /plugins/dsh-archived-chats/import/restore',
  'POST /plugins/dsh-archived-chats/metadata',
  'GET  /plugins/dsh-archived-chats/deletion-tasks',
  'POST /plugins/dsh-archived-chats/deletion-tasks/retry',
  'POST /plugins/dsh-archived-chats/deletion/preview',
  'POST /plugins/dsh-archived-chats/deletion/execute',
  'POST /plugins/dsh-archived-chats/unarchive',
  'POST /plugins/dsh-archived-chats/unarchive-all',
  'POST /plugins/dsh-archived-chats/forget-missing',
  'POST /plugins/dsh-archived-chats/delete',
  'POST /plugins/dsh-archived-chats/delete-all',
  'GET  /plugins/dsh-archived-chats/unarchived',
  'POST /plugins/dsh-archived-chats/unarchived/export',
];

function parseArchitectureRoutes(contents) {
  const block = contents.match(/## (?:Host routes|Host 路由)[\s\S]*?```text\r?\n([\s\S]*?)\r?\n```/)?.[1];
  return block?.split(/\r?\n/);
}

test('retired residual maintenance has no shipped UI, routes or public types', () => {
  assert.doesNotMatch(read('lib/client.js'), /ResidualSessionsDialog|fetchOrphans|onMaintenance|dac-about-maintenance/);
  assert.doesNotMatch(read('lib/index.js'), /collectOrphans|requireOrphanRows|\/orphans|orphan-subagent/);
  assert.doesNotMatch(read('lib/deletion.js'), /deleteOrphans/);
  assert.doesNotMatch(read('lib/types/index.d.ts'), /OrphanSessionRow/);
});

test('package and lock root publish one approved identity', () => {
  assert.equal(
    packageManifest.description,
    '查看、搜索和管理会话归档，支持工作区批量归档、标签备注、ZIP 备份和会话谱系。',
  );
  assert.equal(packageManifest.author, 'Ultroncn');
  assert.equal(packageLock.name, packageManifest.name);
  assert.equal(packageLock.version, packageManifest.version);
  assert.equal(packageLock.packages?.['']?.name, packageManifest.name);
  assert.equal(packageLock.packages?.['']?.version, packageManifest.version);
});

test('each public overview states its own destructive and backup boundaries', () => {
  const expected = new Map([
    ['README.en.md', [
      'Deletion failures',
      'Successful exports are validated against the same format and budgets as import before the download starts.',
      'A chat without a working directory remains in Archived',
    ]],
    ['README.md', [
      '删除失败',
      '导出成功前会按导入使用的同一格式和预算完成验证。',
      '没有工作目录的聊天会留在已归档',
    ]],
    ['docs/USER_GUIDE.md', [
      'Deletion failures show an error with Retry',
      'A successful plugin export is therefore within the plugin importer\'s format and size budgets.',
      'Download started does not mean the browser has saved the file to disk.',
    ]],
    ['docs/USER_GUIDE.zh-CN.md', [
      '删除失败',
      '因此，本插件成功导出的备份会符合本插件导入器的格式与大小预算。',
      '“已开始下载”不表示浏览器已将文件保存到磁盘。',
    ]],
  ]);

  for (const [path, phrases] of expected) {
    const contents = read(path);
    for (const phrase of phrases) assert(contents.includes(phrase), `${path} missing: ${phrase}`);
  }
});

test('both architecture documents list every current public route exactly once', () => {
  const runtime = read('lib/index.js');
  for (const line of publicRoutes) {
    const path = line.slice(5).trim();
    assert(runtime.includes(path.replace('/plugins/dsh-archived-chats', '${ROUTE_PREFIX}')), `runtime route missing: ${path}`);
  }

  for (const path of ['docs/ARCHITECTURE.en.md', 'docs/ARCHITECTURE.md']) {
    const routes = parseArchitectureRoutes(read(path));
    assert(routes, `${path} route block missing`);
    assert.deepEqual(routes, publicRoutes, `${path} route inventory is stale`);
  }
});

test('architecture route inventory parser accepts LF and CRLF documents', () => {
  for (const path of ['docs/ARCHITECTURE.en.md', 'docs/ARCHITECTURE.md']) {
    const lf = read(path).replace(/\r\n/g, '\n');
    const variants = new Map([
      ['LF', lf],
      ['CRLF', lf.replace(/\n/g, '\r\n')],
    ]);
    for (const [lineEnding, contents] of variants) {
      const routes = parseArchitectureRoutes(contents);
      assert(routes, `${path} ${lineEnding} route block missing`);
      assert.deepEqual(routes, publicRoutes, `${path} ${lineEnding} route inventory is stale`);
    }
  }
});

test('package declares the supported Host baseline and its exact development fixture', () => {
  assert.equal(packageManifest.dsh?.engines?.dsh, '>=0.1.0-rc.7 || 0.2.3-alpha.2 || 0.3.0-rc.1');
  assert.equal(packageManifest.dependencies?.['@deepseek-ai/dsh-session'], undefined);
  assert.equal(packageManifest.peerDependencies?.['@deepseek-ai/cordis'], '^4.0.1 || 4.2.0-alpha.1');
  assert.equal(packageManifest.devDependencies?.['@deepseek-ai/dsh-session'], '0.3.0-rc.1');
  assert.equal(
    packageManifest.peerDependencies?.['@deepseek-ai/dsh-session'],
    '>=0.1.0-rc.7 <0.1.1-0 || >=0.1.1-rc.1 <0.1.2-0 || >=0.1.2-alpha.1 <0.2.0-0 || 0.1.5-rc.2 || 0.1.7-rc.2 || 0.2.0-rc.2 || 0.2.1-rc.2 || 0.2.1-rc.5 || >=0.2.2-rc.1 || 0.2.3-alpha.2 || 0.3.0-rc.1',
  );
  assert.equal(packageManifest.peerDependenciesMeta?.['@deepseek-ai/dsh-session']?.optional, true);
});

test('package declares the Host range at top-level engines.dsh', () => {
  // The Host compatibility check reads top-level `engines.dsh` (DSH
  // v0.2.1-alpha.3 upgrade guide: plugin-engines-dsh); the nested
  // `dsh.engines.dsh` range is ignored and only the peerDependencies
  // fallback keeps the package accepted.
  assert.equal(typeof packageManifest.engines?.dsh, 'string', 'top-level engines.dsh must be declared');
  assert.equal(packageManifest.engines.dsh, packageManifest.dsh?.engines?.dsh, 'top-level engines.dsh must match the nested range');
  assert(!packageManifest.engines.dsh.includes('workspace:'), 'engines.dsh must not contain workspace: values');
});

test('user-facing docs state the same declared Host range as the manifest', () => {
  const declaredRange = packageManifest.dsh?.engines?.dsh;
  assert(declaredRange, 'manifest declares no DSH range');
  for (const path of [
    ...publicReadmes,
    'docs/USER_GUIDE.md',
    'docs/USER_GUIDE.zh-CN.md',
    'docs/ARCHITECTURE.en.md',
    'docs/ARCHITECTURE.md',
  ]) {
    assert(read(path).includes(declaredRange), `${path} states a stale declared Host range`);
  }
});

test('all public overviews identify the current version and backend requirements', () => {
  const alphaFixture = JSON.parse(read('test/fixtures/native-host-0.2.3-alpha.2/package.json'));
  const nodeRange = alphaFixture.engines?.node;
  assert(nodeRange, 'alpha Host fixture declares no Node.js requirement');
  for (const path of publicReadmes) {
    const contents = read(path);
    const documentedVersion = contents.match(/^> .*?\b(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)\b/m)?.[1];
    assert.equal(documentedVersion, packageVersion, `${path} describes a stale plugin version`);
    // These markers guard against omitting the backend/Host requirements when
    // translating. The meaning of each localized limitation still needs review.
    for (const requirement of ['JSONL', 'SQLite', nodeRange]) {
      assert(contents.includes(requirement), `${path} omits ${requirement}`);
    }
  }
});

test('all public overviews list the native Host versions selected by CI', () => {
  const fixtures = new Set([...read('.github/workflows/ci.yml')
    .matchAll(/^\s*fixture:\s*(native-host[\w.-]*)\s*$/gm)].map(match => match[1]));
  assert(fixtures.size > 0, 'CI native Host fixture inventory is empty');
  for (const fixture of fixtures) {
    const manifest = JSON.parse(read(`test/fixtures/${fixture}/package.json`));
    const version = manifest.dependencies?.['@deepseek-ai/dsh-session'];
    assert(version, `${fixture} declares no Host session version`);
    for (const path of publicReadmes) {
      assert(read(path).includes('`' + version + '`'), `${path} omits tested Host ${version}`);
    }
  }
});

test('demo image captions stay synchronized and absent recordings remain commented', () => {
  const storyboard = read('assets/demo/README.md');
  const imagePattern = /<img\b[^>]*src="assets\/demo\/quick-recall\.gif"[^>]*>/g;
  for (const [path, locale] of [['README.md', 'zh-CN'], ['README.en.md', 'en']]) {
    const contents = read(path);
    const images = contents.match(imagePattern) ?? [];
    assert.equal(images.length, 1, `${path} must have one demo image slot`);
    const caption = storyboard.split(/\r?\n/)
      .find(line => line.startsWith(`| ${locale} |`))?.split('|')[2]?.trim();
    assert(caption, `missing ${locale} demo caption`);
    assert.equal(images[0].match(/\balt="([^"]*)"/)?.[1], caption, `${path} demo caption differs`);
    if (!existsSync(join(root, 'assets/demo/quick-recall.gif'))) {
      const comments = contents.match(/<!--[\s\S]*?-->/g) ?? [];
      assert(comments.some(comment => comment.includes(images[0])), `${path} exposes an absent demo image`);
    }
  }
});

test('runtime dependencies stay free of the builtin-slash resolution chain', () => {
  // DSH 0.1.6-alpha.2 routes module resolution through a layer that calls
  // createRequire().resolve.paths() and iterates the result. `readable-stream@4`
  // requests 'process/' (trailing slash, to dodge the builtin) and that layer
  // strips the slash, resolves a builtin, receives null, and throws while
  // iterating — which aborts the whole host boot. The chain reached this package
  // through zip-stream, so the export writer must not reintroduce it.
  const offenders = ['zip-stream', 'compress-commons', 'crc32-stream', 'readable-stream'];
  const installed = new Set(
    Object.keys(packageLock.packages ?? {})
      .filter((path) => path.startsWith('node_modules/'))
      .map((path) => path.slice('node_modules/'.length)),
  );
  for (const offender of offenders) {
    assert(!installed.has(offender), `published dependency tree must not contain ${offender}`);
  }
  for (const [name, range] of Object.entries(packageManifest.dependencies ?? {})) {
    assert(!offenders.includes(name), `runtime dependency must not be ${name} (${range})`);
  }
});

for (const [hostVersion, cordisVersion, reactVersion = '18.3.1'] of [
  ['0.1.7-rc.2', '4.0.4'],
  ['0.2.0-rc.2', '4.0.4'],
  ['0.2.1-rc.2', '4.0.5'],
  ['0.2.1-rc.5', '4.0.5'],
  ['0.2.2-rc.1', '4.1.0'],
  ['0.2.2-rc.2', '4.1.0'],
  ['0.2.2-rc.3', '4.1.0'],
  ['0.2.2-rc.5', '4.1.0'],
  ['0.2.3-alpha.2', '4.2.0-alpha.1'],
  ['0.2.3', '4.1.0'],
  ['0.3.0-rc.1', '4.2.0', '19.3.1'],
]) {
  test(`packed artifact resolves normally beside Host ${hostVersion}`, () => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const fixture = mkdtempSync(join(tmpdir(), 'dac-peer-resolution-'));
    const packDirectory = join(fixture, 'pack');
    const peerDirectory = join(fixture, 'peers');
    const consumer = join(fixture, 'consumer');
    const cache = join(fixture, 'npm-cache');
    mkdirSync(packDirectory, { recursive: true });
    mkdirSync(peerDirectory, { recursive: true });
    mkdirSync(consumer, { recursive: true });
    const localPackage = (directory, name, version) => {
      const path = join(peerDirectory, directory);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'package.json'), `${JSON.stringify({ name, version })}\n`);
      const packed = spawnSync(npm, ['pack', '--json', '--pack-destination', packDirectory, path], {
        cwd: fixture,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: cache },
        shell: process.platform === 'win32',
      });
      assert.equal(packed.status, 0, packed.stderr || packed.stdout);
      const [{ filename }] = JSON.parse(packed.stdout);
      return `file:${join(packDirectory, filename)}`;
    };

    try {
      const packed = spawnSync(npm, ['pack', '--json', '--pack-destination', packDirectory], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: cache },
        shell: process.platform === 'win32',
      });
      assert.equal(packed.status, 0, packed.stderr || packed.stdout);
      const [{ filename }] = JSON.parse(packed.stdout);
      writeFileSync(join(consumer, 'package.json'), `${JSON.stringify({
        name: 'dsh-archived-chats-peer-resolution-test',
        version: '1.0.0',
        private: true,
        dependencies: {
          'dsh-archived-chats': `file:${join(packDirectory, filename)}`,
          '@deepseek-ai/dsh-session': localPackage('dsh-session', '@deepseek-ai/dsh-session', hostVersion),
          '@deepseek-ai/cordis': localPackage('cordis', '@deepseek-ai/cordis', cordisVersion),
          react: localPackage('react', 'react', reactVersion),
          fflate: localPackage('fflate', 'fflate', '0.8.3'),
        },
      }, null, 2)}\n`);

      const installed = spawnSync(npm, ['install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'], {
        cwd: consumer,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: cache },
        shell: process.platform === 'win32',
      });

      assert.equal(installed.status, 0, installed.stderr || installed.stdout);
      assert(existsSync(join(consumer, 'node_modules', 'dsh-archived-chats', 'package.json')));
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

}

test('client bootstrap declares only the locale injection dependency', () => {
  assert.deepEqual(packageManifest.dsh?.client?.inject, ['@deepseek-ai/dsh-client-locale']);
});

test('public runtime exports stay paired with their TypeScript declarations', () => {
  for (const [specifier, runtime, declarations] of [
    ['.', './lib/index.js', './lib/types/index.d.ts'],
    ['./client', './lib/client.js', './lib/types/client/index.d.ts'],
  ]) {
    assert.deepEqual(packageManifest.exports?.[specifier], {
      types: declarations,
      default: runtime,
    });
  }
});

test('screenshot manifest contains 1-8 safe existing image paths', () => {
  assert(Array.isArray(declaredScreenshots), 'screenshots.json must be an array');
  assert(declaredScreenshots.length >= 1 && declaredScreenshots.length <= 8, 'market accepts 1-8 screenshots');
  assert.equal(new Set(declaredScreenshots).size, declaredScreenshots.length, 'screenshot paths must be unique');

  for (const screenshot of declaredScreenshots) {
    assert.equal(typeof screenshot, 'string');
    assert.match(screenshot, /^assets\/screenshots\/[^/]+\.png$/);
    assert(!isAbsolute(screenshot), `screenshot path must be relative: ${screenshot}`);
    assert(!screenshot.split('/').includes('..'), `screenshot path escapes repository: ${screenshot}`);
    assert(existsSync(join(root, screenshot)), `missing screenshot: ${screenshot}`);
  }
});

test(`published ${packageVersion} package contains public docs and runtime but no internal evidence`, () => {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const cache = mkdtempSync(join(tmpdir(), 'dac-npm-cache-'));
  const result = spawnSync(npm, ['pack', '--dry-run', '--json'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: cache },
    shell: process.platform === 'win32',
  });
  rmSync(cache, { recursive: true, force: true });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const [{ files, name, version }] = JSON.parse(result.stdout);
  assert.equal(name, packageManifest.name);
  assert.equal(version, packageVersion);
  const paths = new Set(files.map((file) => file.path));

  for (const required of [
    'screenshots.json',
    'assets/brand/archive-management-banner.png',
    'CHANGELOG.md',
    'docs/ARCHITECTURE.md',
    'docs/ARCHITECTURE.en.md',
    'docs/USER_GUIDE.md',
    'docs/USER_GUIDE.zh-CN.md',
    'lib/about.js',
    'lib/client.js',
    'lib/deletion-safety.js',
    'lib/durable.js',
    'lib/export.js',
    'lib/import.js',
    'lib/index.js',
    'lib/lineage.js',
    'lib/metadata.js',
    'lib/persistence-compat.js',
    'lib/deletion.js',
    'lib/deletion-tasks.js',
    'lib/restore.js',
    'lib/search.js',
    'lib/session-graph.js',
    'lib/stats.js',
    'lib/types/client/index.d.ts',
    'lib/types/index.d.ts',
    'lib/workspace-bulk-archive.js',
  ]) assert(paths.has(required), `missing ${required}`);

  assert(!paths.has('assets/brand/session-archive-banner.png'), 'obsolete banner must not be published');
  const packedScreenshots = [...paths].filter((path) => path.startsWith('assets/screenshots/')).sort();
  assert.deepEqual(packedScreenshots, [...declaredScreenshots].sort(), 'publish only manifest screenshots');

  for (const path of paths) {
    assert(!path.startsWith('data/'), `local data leaked: ${path}`);
    assert(!path.startsWith('.codegraph/'), `CodeGraph state leaked: ${path}`);
    assert(!path.startsWith('.superpowers/'), `planning evidence leaked: ${path}`);
    assert(!path.startsWith('docs/superpowers/'), `planning scratch leaked: ${path}`);
    assert(!path.startsWith('.worktrees/'), `worktree leaked: ${path}`);
    assert(!/(^|\/)(?:raw|source|sources|fixtures?|logs?)(\/|$)/i.test(path), `raw/log/fixture artifact leaked: ${path}`);
    assert(!/(?:\.bak|\.backup|\.log|\.tmp|~)$/i.test(path), `backup/log/temp file leaked: ${path}`);
    assert(!path.includes('/staging/'), `staging file leaked: ${path}`);
    assert(!path.startsWith('test/'), `test artifact leaked: ${path}`);
  }
});
