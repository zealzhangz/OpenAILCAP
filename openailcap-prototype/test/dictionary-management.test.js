import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const read = path => readFile(join(root, path), 'utf8');
let readCache = '';

function setup(data) {
  const settings = { tab: 4, body() { return 'base-settings'; }, mount() {} };
  const store = { data: structuredClone(data), saved: false, get(key) { return this.data[key] || []; }, save() { this.saved = true; } };
  const sandbox = {
    App: { mods: { settings } }, Store: store,
    UI: {
      esc(value) { return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); },
      toast() {}, modal() {}, confirm() {}, drawerForm() { return ''; }, collectForm() { return {}; }, closeModal() {}
    },
    document: { getElementById() { return null; } }, Date, JSON, Number, Set, Array, Math
  };
  vm.runInNewContext(readCache, sandbox);
  return { sandbox, store, settings, api: sandbox.DictionaryM };
}

test('dictionary workspace loads after settings and preserves the other settings tabs', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const html = await read('public/index.html');
  assert.ok(html.indexOf('js/modules/settings.js') < html.indexOf('js/modules/dictionary-management.js'));
  assert.ok(html.indexOf('js/modules/dictionary-management.js') < html.indexOf('js/modules/data-management.js'));
  const { settings } = setup({ dicts: [] });
  settings.tab = 3;
  assert.equal(settings.body(), 'base-settings');
  settings.tab = 4;
  assert.match(settings.body(), /dictWorkspace/);
});

test('legacy dictionaries normalize to versioned local snapshots', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const { api, store } = setup({ dicts: [{ id: 'd1', code: 'order_status', name: '订单状态', type: 'list', items: [{ v: 'open', zh: '打开', en: 'Open' }] }] });
  const dictionary = api.ensure()[0];
  assert.equal(dictionary.version, 1);
  assert.equal(dictionary.status, 'on');
  assert.equal(dictionary.items[0].status, 'on');
  assert.equal(dictionary.history.length, 1);
  assert.equal(store.saved, true);
  const before = JSON.stringify(dictionary.history[0].items);
  dictionary.items[0].zh = '已打开';
  api.commitVersion(dictionary, '修改标签');
  assert.equal(dictionary.version, 2);
  assert.equal(JSON.stringify(dictionary.history[0].items), before);
});

test('dictionary validation rejects duplicate codes, duplicate values and invalid list hierarchies', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const { api } = setup({ dicts: [{ id: 'd1', code: 'status', name: '状态', type: 'list', items: [] }] });
  const candidate = { id: 'd2', code: 'status', name: '状态2', type: 'list', items: [{ v: 'a', zh: '甲' }] };
  assert.ok(api.validateDictionary(candidate, [{ id: 'd1', code: 'status' }]).some(message => message.includes('编码已存在')));
  candidate.code = 'status2';
  candidate.items.push({ v: 'a', zh: '乙' });
  assert.ok(api.validateDictionary(candidate, []).some(message => message.includes('字典项值重复')));
  candidate.items = [{ v: 'a', zh: '甲', children: [{ v: 'b', zh: '乙' }] }];
  assert.ok(api.validateDictionary(candidate, []).some(message => message.includes('列表字典不能包含子级')));
});

test('AppSpec export uses only 1.1.0 dictionary properties and locale labels', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const { api } = setup({ dicts: [{
    id: 'd1', code: 'status', name: '状态', type: 'list', version: 3, status: 'on',
    category: '业务字典', description: '本地元数据不进入 AppSpec',
    items: [{ v: 'open', zh: '打开', en: 'Open', status: 'on' }, { v: 'closed', zh: '关闭', en: 'Closed', status: 'off' }]
  }] });
  const exported = api.toAppSpec()[0];
  assert.deepEqual(JSON.parse(JSON.stringify(Object.keys(exported).sort())), ['code', 'id', 'items', 'name', 'type', 'version']);
  assert.equal(exported.version, 3);
  assert.equal(exported.items.length, 1);
  assert.equal(exported.items[0].labels['zh-CN'], '打开');
  assert.equal(exported.items[0].labels['en-US'], 'Open');
  assert.equal('category' in exported, false);
});

test('dictionary reference inventory covers form fields and model fields', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const { api } = setup({
    dicts: [{ id: 'd1', code: 'status', name: '状态', type: 'list', items: [] }],
    forms: [{ name: '订单表单', fields: [{ dictCode: 'status', dictVersion: 2, label: '订单状态' }] }],
    models: [{ display: '订单表', fields: [{ dict: 'status', name: 'status' }] }]
  });
  const refs = api.references(api.ensure()[0]);
  assert.equal(refs.length, 2);
  assert.ok(refs.some(ref => ref.source === '表单' && ref.version === 2));
  assert.ok(refs.some(ref => ref.source === '数据模型'));
});

test('dictionary page exposes CRUD, reference, version, import and export controls', async () => {
  readCache = await read('public/js/modules/dictionary-management.js');
  const { api } = setup({ dicts: [{ id: 'd1', code: 'status', name: '状态', type: 'list', items: [{ v: 'open', zh: '打开' }] }] });
  const html = api.render();
  for (const token of ['字典资源库', '字典项维护', '引用关系', '版本记录', 'new-dict', 'import-dicts', 'export-all', 'delete-item', 'toggle-item']) {
    assert.ok(html.includes(token), 'missing dictionary UI control: ' + token);
  }
  const treeStore = setup({ dicts: [{ id: 'tree1', code: 'org_tree', name: '组织层级', type: 'tree', items: [{ v: 'root', zh: '总部', children: [{ v: 'branch', zh: '分部' }] }] }] });
  const treeHtml = treeStore.api.render();
  assert.ok(treeHtml.includes('data-view="tree"'));
  assert.ok(treeHtml.includes('data-view="list"'));
});