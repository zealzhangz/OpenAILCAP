/* M09 dictionary workspace: versioned local dictionary management for the interactive prototype. */
(function () {
  const Settings = App.mods.settings;
  if (!Settings) return;
  const esc = value => UI.esc(value);
  const clone = value => JSON.parse(JSON.stringify(value));
  const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
  let idSequence = 0;
  const state = { selectedId: null, activeTab: 'items', view: 'tree', selectedPaths: [], dictQuery: '', dictType: 'all', itemQuery: '', itemStatus: 'all' };
  const dictionaries = () => Store.get('dicts') || [];

  const walkItems = (items, visitor, path) => (items || []).forEach((item, index) => {
    const currentPath = path ? path + '.' + index : String(index);
    visitor(item, currentPath);
    walkItems(item.children || [], visitor, currentPath);
  });

  const normalizeItems = items => (items || []).map((item, index) => {
    const next = Object.assign({}, item);
    if (next.v === undefined && next.value !== undefined) next.v = next.value;
    if (next.zh === undefined) next.zh = next.labels && next.labels['zh-CN'] || '';
    if (next.en === undefined) next.en = next.labels && next.labels['en-US'] || '';
    next.v = String(next.v === undefined ? '' : next.v);
    next.zh = String(next.zh || '');
    next.en = String(next.en || '');
    next.sort = Number.isFinite(Number(next.sort)) ? Number(next.sort) : index + 1;
    next.status = next.status === 'off' ? 'off' : 'on';
    next.isDefault = !!(next.isDefault || next.default);
    next.children = normalizeItems(next.children || []);
    if (!next.children.length) delete next.children;
    delete next.value; delete next.labels; delete next.default;
    return next;
  }).sort((a, b) => a.sort - b.sort);

  const snapshot = (dictionary, note) => ({
    version: Number(dictionary.version || 1), code: dictionary.code, name: dictionary.name,
    type: dictionary.type, items: clone(dictionary.items || []), note: note || '版本快照',
    updatedAt: dictionary.updatedAt || now()
  });

  const ensure = () => {
    const list = dictionaries();
    let changed = false;
    list.forEach(dictionary => {
      const before = JSON.stringify(dictionary);
      dictionary.version = Number.isInteger(Number(dictionary.version)) && Number(dictionary.version) > 0 ? Number(dictionary.version) : 1;
      dictionary.type = dictionary.type === 'tree' ? 'tree' : 'list';
      dictionary.status = dictionary.status === 'off' ? 'off' : 'on';
      dictionary.category = dictionary.category || '业务字典';
      dictionary.description = dictionary.description || '';
      dictionary.createdAt = dictionary.createdAt || dictionary.updatedAt || now();
      dictionary.updatedAt = dictionary.updatedAt || now();
      dictionary.items = normalizeItems(dictionary.items || []);
      dictionary.history = Array.isArray(dictionary.history) ? dictionary.history : [];
      if (!dictionary.history.some(entry => Number(entry.version) === dictionary.version)) dictionary.history.push(snapshot(dictionary, '初始化版本'));
      if (JSON.stringify(dictionary) !== before) changed = true;
    });
    if (changed) Store.save();
    if (!state.selectedId || !list.some(dictionary => dictionary.id === state.selectedId)) state.selectedId = list[0] ? list[0].id : null;
    return list;
  };

  const selectedDictionary = () => ensure().find(dictionary => dictionary.id === state.selectedId) || null;
  const flattenItems = items => {
    const result = [];
    const visit = (list, depth, parentName, prefix) => (list || []).forEach((item, index) => {
      const path = prefix ? prefix + '.' + index : String(index);
      result.push({ item, path, depth, parentName: parentName || '根节点' });
      visit(item.children || [], depth + 1, item.zh || item.en || item.v, path);
    });
    visit(items || [], 0, '根节点', '');
    return result;
  };

  const references = dictionary => {
    if (!dictionary) return [];
    const refs = [], seen = new Set();
    const add = (source, name, field, version) => {
      const key = [source, name, field, version || ''].join('|');
      if (!seen.has(key)) { seen.add(key); refs.push({ source, name, field, version: version || null }); }
    };
    (Store.get('forms') || []).forEach(form => (form.fields || []).forEach(field => {
      if (field.dictCode === dictionary.code) add('表单', form.name || form.id, field.label || field.field, field.dictVersion);
    }));
    (Store.get('models') || []).forEach(model => (model.fields || []).forEach(field => {
      if (field.dict === dictionary.code) add('数据模型', model.display || model.name || model.id, field.name, null);
    }));
    (Store.get('appSpecs') || []).forEach(spec => (spec.forms || []).forEach(form => (form.fields || []).forEach(field => {
      if (field.dictionaryRef && field.dictionaryRef.dictionaryId === dictionary.id) {
        add('AppSpec', spec.meta && (spec.meta.name || spec.meta.appId) || '应用规格',
          (form.name || form.id) + ' / ' + (field.label || field.field), field.dictionaryRef.version);
      }
    })));
    return refs;
  };

  const validateDictionary = (candidate, existing) => {
    const errors = [], code = String(candidate.code || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(code)) errors.push('字典编码须以英文字母开头，长度 2–64 位，仅允许字母、数字和下划线');
    if (!String(candidate.name || '').trim()) errors.push('字典名称不能为空');
    if (!['list', 'tree'].includes(candidate.type)) errors.push('字典类型必须为列表或树形');
    if ((existing || []).some(item => item.id !== candidate.id && item.code === code)) errors.push('字典编码已存在');
    const values = new Set();
    const visit = (items, path) => (items || []).forEach((item, index) => {
      const itemPath = path ? path + '.' + index : String(index);
      const value = String(item.v === undefined ? '' : item.v).trim();
      if (!value) errors.push('字典项 ' + itemPath + ' 的值不能为空');
      if (value && values.has(value)) errors.push('字典项值重复：' + value);
      if (value) values.add(value);
      if (!String(item.zh || '').trim() && !String(item.en || '').trim()) errors.push('字典项 ' + itemPath + ' 至少填写一种语言标签');
      if (candidate.type === 'list' && (item.children || []).length) errors.push('列表字典不能包含子级字典项');
      visit(item.children || [], itemPath);
    });
    visit(candidate.items || [], '');
    return errors;
  };

  const toAppSpec = (includeDisabled = false) => ensure().filter(dictionary => includeDisabled || dictionary.status !== 'off').map(dictionary => {
    const mapItems = items => (items || []).filter(item => item.status !== 'off').map(item => ({
      value: item.v,
      labels: { 'zh-CN': item.zh || item.en || String(item.v), 'en-US': item.en || item.zh || String(item.v) },
      ...(item.children && item.children.length ? { children: mapItems(item.children) } : {})
    }));
    return { id: dictionary.id, code: dictionary.code, name: dictionary.name, version: Number(dictionary.version || 1),
      type: dictionary.type === 'tree' ? 'tree' : 'list', items: mapItems(dictionary.items) };
  });

  const addSnapshot = (dictionary, note) => {
    dictionary.history = Array.isArray(dictionary.history) ? dictionary.history : [];
    dictionary.history.push(snapshot(dictionary, note));
    dictionary.history = dictionary.history.slice(-30);
  };
  const commitVersion = (dictionary, note) => {
    dictionary.version = Number(dictionary.version || 1) + 1;
    dictionary.updatedAt = now(); dictionary.updatedBy = '当前用户（原型）';
    addSnapshot(dictionary, note); Store.save();
  };
  const id = prefix => prefix + '_' + Date.now().toString(36) + '_' + (++idSequence).toString(36);
  const typeLabel = type => type === 'tree' ? '树形字典' : '列表字典';
  const statusTag = status => status === 'off' ? '<span class="tag tag-gray">已停用</span>' : '<span class="tag tag-green">启用中</span>';

  const renderOverview = list => {
    const active = list.filter(item => item.status !== 'off').length;
    const itemCount = list.reduce((sum, item) => sum + flattenItems(item.items).length, 0);
    const referenceCount = list.reduce((sum, item) => sum + references(item).length, 0);
    return '<div class="dict-overview">' +
      '<div class="dict-kpi"><span class="dict-kpi-icon">▦</span><div><small>字典总数</small><strong>' + list.length + '</strong><em>列表与树形字典</em></div></div>' +
      '<div class="dict-kpi"><span class="dict-kpi-icon">✓</span><div><small>启用字典</small><strong>' + active + '</strong><em>可用于新建配置</em></div></div>' +
      '<div class="dict-kpi"><span class="dict-kpi-icon">≡</span><div><small>字典项总数</small><strong>' + itemCount + '</strong><em>包含树形子级</em></div></div>' +
      '<div class="dict-kpi"><span class="dict-kpi-icon">↗</span><div><small>引用位置</small><strong>' + referenceCount + '</strong><em>表单、模型与 AppSpec</em></div></div></div>';
  };

  const renderSidebar = list => {
    const entries = list.map(dictionary => {
      const count = flattenItems(dictionary.items).length;
      return '<button type="button" class="dict-nav-entry ' + (dictionary.id === state.selectedId ? 'active' : '') +
        '" data-action="select-dict" data-id="' + esc(dictionary.id) + '" data-search="' +
        esc((dictionary.name + ' ' + dictionary.code).toLowerCase()) + '" data-type="' + dictionary.type + '">' +
        '<span class="dict-nav-symbol">' + (dictionary.type === 'tree' ? '⌘' : '≡') + '</span>' +
        '<span class="dict-nav-copy"><strong>' + esc(dictionary.name) + '</strong><small>' + esc(dictionary.code) +
        ' · v' + Number(dictionary.version || 1) + '</small></span><span class="dict-nav-count">' + count + '</span></button>';
    }).join('');
    return '<aside class="dict-sidebar"><div class="dict-side-heading"><div><strong>字典资源库</strong><span>' + list.length +
      ' 个字典</span></div><button type="button" class="btn btn-sm btn-p" data-action="new-dict">＋ 新建</button></div>' +
      '<div class="dict-side-filters"><input class="input" id="dictSearch" value="' + esc(state.dictQuery) + '" placeholder="搜索名称或编码…">' +
      '<select class="input" id="dictTypeFilter"><option value="all">全部类型</option><option value="list" ' +
      (state.dictType === 'list' ? 'selected' : '') + '>列表字典</option><option value="tree" ' +
      (state.dictType === 'tree' ? 'selected' : '') + '>树形字典</option></select></div>' +
      '<div class="dict-nav-list">' + (entries || '<div class="empty">暂无字典</div>') + '</div>' +
      '<div class="dict-side-foot"><span class="dict-live-dot"></span>本地字典库 · 自动保存到浏览器</div></aside>';
  };

  const renderItemRows = dictionary => {
    const rows = flattenItems(dictionary.items);
    if (!rows.length) return '<tr><td colspan="8"><div class="dict-empty"><span>≡</span><strong>还没有字典项</strong><small>添加第一条数据，开始维护字典内容</small></div></td></tr>';
    return rows.map(row => {
      const item = row.item, path = row.path, checked = state.selectedPaths.includes(path) ? 'checked' : '';
      const label = item.zh || item.en || item.v;
      return '<tr class="dict-row" data-search="' + esc((item.v + ' ' + item.zh + ' ' + item.en + ' ' + row.parentName).toLowerCase()) +
        '" data-status="' + (item.status || 'on') + '"><td><input type="checkbox" data-item-select="' + esc(path) +
        '" ' + checked + ' aria-label="选择 ' + esc(label) + '"></td><td><div class="dict-item-label" style="padding-left:' +
        ((state.view === 'tree' ? row.depth : 0) * 18) + 'px">' + (state.view === 'tree' && row.depth ? '<span class="dict-tree-branch">↳</span>' : '') +
        '<span class="dict-value">' + esc(item.v) + '</span></div></td><td><strong>' + esc(item.zh || '—') +
        '</strong></td><td><span class="dict-secondary">' + esc(item.en || '—') + '</span></td><td><span class="dict-secondary">' +
        esc(row.parentName) + '</span></td><td><span class="dict-sort">' + Number(item.sort || 0) + '</span></td><td>' +
        statusTag(item.status) + (item.isDefault ? '<span class="tag tag-blue">默认</span>' : '') +
        '</td><td><div class="dict-row-actions"><button type="button" data-action="move-item" data-path="' + esc(path) +
        '" data-direction="-1" title="上移">↑</button><button type="button" data-action="move-item" data-path="' + esc(path) +
        '" data-direction="1" title="下移">↓</button><button type="button" data-action="toggle-item" data-path="' + esc(path) +
        '">' + (item.status === 'off' ? '启用' : '停用') + '</button><button type="button" data-action="edit-item" data-path="' + esc(path) +
        '">编辑</button><button type="button" class="danger" data-action="delete-item" data-path="' + esc(path) +
        '">删除</button></div></td></tr>';
    }).join('');
  };

  const renderItems = dictionary => {
    const rows = flattenItems(dictionary.items);
    return '<div class="dict-item-toolbar"><div class="dict-item-filters"><input class="input" id="dictItemSearch" value="' +
      esc(state.itemQuery) + '" placeholder="搜索编码、中文、英文或上级项…"><select class="input" id="dictItemStatus">' +
      '<option value="all">全部状态</option><option value="on" ' + (state.itemStatus === 'on' ? 'selected' : '') +
      '>启用</option><option value="off" ' + (state.itemStatus === 'off' ? 'selected' : '') + '>停用</option></select></div>' +
      '<div class="dict-item-actions"><button type="button" class="btn btn-sm ' + (state.view === 'list' ? 'active' : '') + '" data-action="set-view" data-view="list">列表视图</button>' +
      (dictionary.type === 'tree' ? '<button type="button" class="btn btn-sm ' + (state.view === 'tree' ? 'active' : '') + '" data-action="set-view" data-view="tree">树形视图</button><button type="button" class="btn btn-sm" data-action="add-child">＋ 添加子级</button>' : '') +
      '<button type="button" class="btn btn-sm btn-p" data-action="add-item">＋ 新增字典项</button></div></div>' +
      '<div class="dict-bulkbar" id="dictBulkBar" style="display:' + (state.selectedPaths.length ? 'flex' : 'none') +
      '"><span>已选择 <b id="dictSelectedCount">' + state.selectedPaths.length + '</b> 项</span>' +
      '<button type="button" data-action="bulk-toggle">批量停用</button><button type="button" class="danger" data-action="bulk-delete">批量删除</button>' +
      '<button type="button" data-action="clear-selection">取消选择</button></div>' +
      '<div class="dict-table-wrap"><table class="tbl dict-table"><thead><tr><th><input type="checkbox" id="dictSelectAll" aria-label="选择当前可见项"></th>' +
      '<th>字典值 / 层级</th><th>中文标签</th><th>英文标签</th><th>上级节点</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>' +
      '<tbody id="dictItemRows">' + renderItemRows(dictionary) + '</tbody></table></div>' +
      '<div class="dict-table-foot"><span>共 ' + rows.length + ' 项 · ' + typeLabel(dictionary.type) +
      '</span><span>修改字典项将生成新的本地版本快照</span></div>';
  };

  const renderReferences = dictionary => {
    const refs = references(dictionary);
    if (!refs.length) return '<div class="dict-empty dict-reference-empty"><span>↗</span><strong>暂无引用</strong><small>该字典尚未被表单字段或数据模型使用</small></div>';
    return '<div class="dict-reference-intro"><strong>引用关系</strong><span>以下位置使用编码 <code>' + esc(dictionary.code) +
      '</code>，修改或停用前请先评估影响</span></div><div class="dict-table-wrap"><table class="tbl dict-table">' +
      '<thead><tr><th>引用来源</th><th>对象名称</th><th>字段 / 位置</th><th>引用版本</th><th>状态</th></tr></thead><tbody>' +
      refs.map(ref => '<tr><td><span class="tag tag-blue">' + esc(ref.source) + '</span></td><td>' + esc(ref.name) +
        '</td><td>' + esc(ref.field) + '</td><td>' + (ref.version ? 'v' + Number(ref.version) : '—') +
        '</td><td><span class="tag tag-green">已登记</span></td></tr>').join('') +
      '</tbody></table></div><p class="help">引用统计来自当前浏览器 Store；生产环境需由服务端执行跨应用、跨租户引用完整性校验。</p>';
  };

  const renderHistory = dictionary => {
    const history = (dictionary.history || []).slice().sort((a, b) => Number(b.version) - Number(a.version));
    return '<div class="dict-history-intro"><div><strong>版本记录</strong><span>当前版本 v' + Number(dictionary.version || 1) +
      ' · 保留最近 ' + history.length + ' 个本地快照</span></div><span class="tag tag-orange">LOCAL DEMO</span></div>' +
      '<div class="dict-table-wrap"><table class="tbl dict-table"><thead><tr><th>版本</th><th>变更说明</th><th>字典项数</th><th>更新时间</th><th>操作</th></tr></thead><tbody>' +
      history.map(entry => '<tr><td><strong>v' + Number(entry.version) + '</strong>' +
        (Number(entry.version) === Number(dictionary.version) ? ' <span class="tag tag-green">当前</span>' : '') +
        '</td><td>' + esc(entry.note || '版本快照') + '</td><td>' + flattenItems(entry.items).length +
        '</td><td>' + esc(entry.updatedAt || '—') + '</td><td><div class="dict-row-actions">' +
        '<button type="button" data-action="view-version" data-version="' + Number(entry.version) + '">查看</button>' +
        (Number(entry.version) !== Number(dictionary.version) ? '<button type="button" data-action="restore-version" data-version="' +
          Number(entry.version) + '">恢复为新版本</button>' : '') + '</div></td></tr>').join('') +
      '</tbody></table></div><p class="help">恢复操作不会覆盖历史版本，而是将选定快照复制为一个新的版本号。</p>';
  };

  const renderMain = dictionary => {
    if (!dictionary) return '<section class="dict-detail"><div class="dict-empty"><span>▦</span><strong>选择一个字典开始管理</strong><small>也可以新建一个字典资源</small><button class="btn btn-p" data-action="new-dict">＋ 新建字典</button></div></section>';
    const refs = references(dictionary), itemCount = flattenItems(dictionary.items).length;
    const content = state.activeTab === 'references' ? renderReferences(dictionary)
      : state.activeTab === 'history' ? renderHistory(dictionary) : renderItems(dictionary);
    return '<section class="dict-detail"><div class="dict-detail-head"><div class="dict-title-wrap">' +
      '<div class="dict-title-icon">' + (dictionary.type === 'tree' ? '⌘' : '≡') + '</div><div>' +
      '<div class="dict-title-line"><h2>' + esc(dictionary.name) + '</h2>' + statusTag(dictionary.status) +
      '<span class="tag tag-blue">' + typeLabel(dictionary.type) + '</span></div><div class="dict-code-line"><code>' +
      esc(dictionary.code) + '</code><span>版本 v' + Number(dictionary.version || 1) + '</span><span>更新于 ' +
      esc(dictionary.updatedAt || '—') + '</span></div></div></div><div class="dict-head-actions">' +
      '<button type="button" class="btn btn-sm" data-action="export-dict">导出</button><button type="button" class="btn btn-sm" data-action="clone-dict">复制</button>' +
      '<button type="button" class="btn btn-sm" data-action="edit-dict">编辑信息</button><button type="button" class="btn btn-sm" data-action="toggle-dict">' +
      (dictionary.status === 'off' ? '启用' : '停用') + '</button><button type="button" class="btn btn-sm btn-ghost btn-danger" data-action="delete-dict">删除</button>' +
      '</div></div><div class="dict-description">' + esc(dictionary.description || '暂无描述') + '</div>' +
      '<div class="dict-meta-row"><span>分类 <b>' + esc(dictionary.category || '业务字典') + '</b></span><span>字典项 <b>' +
      itemCount + '</b></span><span>引用位置 <b>' + refs.length + '</b></span><span>最近更新 <b>' +
      esc(dictionary.updatedAt || '—') + '</b></span></div><div class="dict-tabs">' +
      '<button type="button" data-action="set-tab" data-tab="items" class="' + (state.activeTab === 'items' ? 'active' : '') +
      '">字典项维护 <span>' + itemCount + '</span></button><button type="button" data-action="set-tab" data-tab="references" class="' +
      (state.activeTab === 'references' ? 'active' : '') + '">引用关系 <span>' + refs.length + '</span></button>' +
      '<button type="button" data-action="set-tab" data-tab="history" class="' + (state.activeTab === 'history' ? 'active' : '') +
      '">版本记录 <span>' + (dictionary.history || []).length + '</span></button></div><div class="dict-panel">' + content + '</div></section>';
  };

  const render = () => {
    const list = ensure();
    const current = selectedDictionary();
    if (current && current.type !== 'tree') state.view = 'list';
    return '<div class="dict-workspace" id="dictWorkspace"><div class="dict-page-heading"><div>' +
      '<div class="dict-eyebrow">PLATFORM CONFIGURATION / DATA DICTIONARY</div><h2>数据字典</h2>' +
      '<p>统一维护业务枚举、层级选项与多语言标签，为数据模型和表单提供可复用的数据标准</p></div>' +
      '<div class="dict-page-actions"><button type="button" class="btn" data-action="import-dicts">导入 JSON</button>' +
      '<button type="button" class="btn" data-action="export-all">导出全部</button><button type="button" class="btn btn-p" data-action="new-dict">＋ 新建字典</button></div></div>' +
      renderOverview(list) + '<div class="dict-shell">' + renderSidebar(list) + renderMain(current) + '</div>' +
      '<div class="dict-footnote"><span class="dict-live-dot"></span>交互式原型 · 数据保存在当前浏览器 localStorage，不代表生产字典服务</div></div>';
  };

  const refresh = () => App.go('settings');
  const applyFilters = root => {
    const query = (root.querySelector('#dictSearch')?.value || '').trim().toLowerCase();
    const type = root.querySelector('#dictTypeFilter')?.value || 'all';
    root.querySelectorAll('.dict-nav-entry').forEach(entry => {
      entry.hidden = !((!query || (entry.dataset.search || '').includes(query)) && (type === 'all' || entry.dataset.type === type));
    });
    const itemQuery = (root.querySelector('#dictItemSearch')?.value || '').trim().toLowerCase();
    const status = root.querySelector('#dictItemStatus')?.value || 'all';
    root.querySelectorAll('.dict-row').forEach(row => {
      row.hidden = !((!itemQuery || (row.dataset.search || '').includes(itemQuery)) && (status === 'all' || row.dataset.status === status));
    });
  };
  const updateBulkBar = root => {
    const bar = root.querySelector('#dictBulkBar');
    if (!bar) return;
    bar.style.display = state.selectedPaths.length ? 'flex' : 'none';
    const count = root.querySelector('#dictSelectedCount');
    if (count) count.textContent = String(state.selectedPaths.length);
  };
  const findAtPath = (dictionary, path) => {
    const parts = String(path).split('.').map(Number);
    let list = dictionary.items || [], item = null;
    for (let index = 0; index < parts.length; index++) {
      item = list[parts[index]];
      if (!item) return null;
      if (index < parts.length - 1) list = item.children || [];
    }
    return { item, list, index: parts[parts.length - 1] };
  };
  const removeAtPath = (dictionary, path) => {
    const found = findAtPath(dictionary, path);
    if (found) found.list.splice(found.index, 1);
  };
  const clearDefaults = items => (items || []).forEach(item => { item.isDefault = false; clearDefaults(item.children || []); });

  const openDictionaryForm = dictionaryId => {
    const list = ensure(), existing = list.find(item => item.id === dictionaryId) || null;
    const refs = existing ? references(existing) : [];
    const body = UI.drawerForm([
      { key: 'name', label: '字典名称', req: true, ph: '例如：订单状态' },
      { key: 'code', label: '字典编码', req: true, ph: '例如：order_status', help: '全局唯一；创建后若已被引用，不允许修改编码' },
      { key: 'type', label: '字典类型', type: 'select', options: [{ v: 'list', l: '列表字典' }, { v: 'tree', l: '树形字典' }] },
      { key: 'category', label: '业务分类', type: 'select', options: [{ v: '业务字典', l: '业务字典' }, { v: '系统字典', l: '系统字典' }, { v: '基础字典', l: '基础字典' }] },
      { key: 'description', label: '用途说明', type: 'textarea', ph: '说明字典的业务含义、适用范围和维护约束' }
    ], existing || { type: 'list', category: '业务字典' });
    UI.modal({ title: existing ? '编辑字典信息' : '新建数据字典', size: 'lg', body, okText: existing ? '保存修改' : '创建字典',
      onOk: () => {
        const values = UI.collectForm();
        const candidate = { id: existing ? existing.id : 'pending', code: String(values.code || '').trim(),
          name: String(values.name || '').trim(), type: values.type || 'list', category: values.category || '业务字典',
          description: String(values.description || '').trim(), items: existing ? existing.items : [] };
        const errors = validateDictionary(candidate, list);
        if (existing && refs.length && candidate.code !== existing.code) errors.push('该字典已存在引用，不能直接修改编码');
        if (existing && candidate.type !== existing.type && candidate.type === 'list' && flattenItems(existing.items).some(row => row.depth > 0)) {
          errors.push('当前字典包含树形子级，不能直接切换为列表类型');
        }
        if (errors.length) return UI.toast(errors[0], 'warn');
        if (existing) {
          const changed = ['code', 'name', 'type', 'category', 'description'].some(key => candidate[key] !== existing[key]);
          if (!changed) { UI.closeModal(); return UI.toast('信息没有变化', 'info'); }
          Object.assign(existing, { code: candidate.code, name: candidate.name, type: candidate.type, category: candidate.category, description: candidate.description });
          commitVersion(existing, '更新字典基本信息');
          state.selectedId = existing.id;
        } else {
          const created = { id: id('dict'), code: candidate.code, name: candidate.name, type: candidate.type,
            category: candidate.category, description: candidate.description, status: 'on', version: 1, items: [], history: [],
            createdAt: now(), updatedAt: now() };
          addSnapshot(created, '创建字典'); list.push(created); state.selectedId = created.id;
        }
        state.activeTab = 'items'; state.selectedPaths = []; Store.save(); UI.closeModal(); refresh();
        UI.toast(existing ? '字典信息已保存，新版本已生成' : '字典已创建');
      }
    });
  };

  const openItemForm = (path, parentPath) => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    const found = path === null || path === undefined ? null : findAtPath(dictionary, path);
    const editing = found ? found.item : null, excluded = new Set();
    if (path !== null && path !== undefined) flattenItems(dictionary.items).forEach(row => {
      if (row.path === String(path) || row.path.startsWith(String(path) + '.')) excluded.add(row.path);
    });
    const parentOptions = [{ v: '', l: '根节点' }].concat(flattenItems(dictionary.items)
      .filter(row => !excluded.has(row.path)).map(row => ({ v: row.path, l: '— '.repeat(row.depth) + (row.item.zh || row.item.en || row.item.v) })));
    const fields = [
      { key: 'v', label: '字典值', req: true, ph: '例如：approved', help: '作为表单提交值和业务逻辑判断值，保存后不应随意变更' },
      { key: 'zh', label: '中文标签', ph: '例如：已审批' }, { key: 'en', label: '英文标签', ph: '例如：Approved', help: '中文或英文至少填写一项' },
      { key: 'sort', label: '排序号', type: 'number' },
      { key: 'status', label: '状态', type: 'select', options: [{ v: 'on', l: '启用' }, { v: 'off', l: '停用' }] },
      { key: 'isDefault', label: '设为默认项', type: 'switch', help: '同一字典仅允许一个默认项' }
    ];
    if (dictionary.type === 'tree' && !editing) fields.splice(3, 0, { key: 'parent', label: '上级节点', type: 'select', options: parentOptions });
    const values = editing ? { v: editing.v, zh: editing.zh, en: editing.en, sort: editing.sort, status: editing.status || 'on', isDefault: !!editing.isDefault }
      : { sort: flattenItems(dictionary.items).length + 1, status: 'on', isDefault: false, parent: parentPath || '' };
    UI.modal({ title: editing ? '编辑字典项' : (parentPath ? '新增子级字典项' : '新增字典项'), size: 'lg',
      body: UI.drawerForm(fields, values), okText: editing ? '保存字典项' : '添加字典项',
      onOk: () => {
        const form = UI.collectForm(), value = String(form.v || '').trim(), zh = String(form.zh || '').trim(), en = String(form.en || '').trim();
        if (!value) return UI.toast('字典值不能为空', 'warn');
        if (!zh && !en) return UI.toast('中文或英文标签至少填写一项', 'warn');
        const duplicate = flattenItems(dictionary.items).some(row => String(row.item.v) === value && (!editing || row.path !== String(path)));
        if (duplicate) return UI.toast('字典值在当前字典中必须唯一', 'warn');
        const item = editing ? editing : { children: [] };
        item.v = value; item.zh = zh; item.en = en; item.sort = Number(form.sort || 0);
        item.status = form.status === 'off' ? 'off' : 'on'; item.isDefault = !!form.isDefault;
        if (!editing) {
          const selectedParent = dictionary.type === 'tree' ? (form.parent || parentPath || '') : '';
          if (selectedParent) {
            const parent = findAtPath(dictionary, selectedParent);
            if (!parent) return UI.toast('上级节点不存在，请重新选择', 'warn');
            parent.item.children = parent.item.children || []; parent.item.children.push(item);
          } else dictionary.items.push(item);
        }
        if (item.isDefault) {
          clearDefaults(dictionary.items);
          if (editing) { const target = findAtPath(dictionary, path); if (target) target.item.isDefault = true; }
          else item.isDefault = true;
        }
        dictionary.items = normalizeItems(dictionary.items);
        commitVersion(dictionary, editing ? '编辑字典项：' + value : '新增字典项：' + value);
        state.selectedPaths = []; UI.closeModal(); refresh(); UI.toast(editing ? '字典项已更新，版本已递增' : '字典项已添加，版本已递增');
      }
    });
  };

  const deleteItem = path => {
    const dictionary = selectedDictionary(), found = dictionary && findAtPath(dictionary, path);
    if (!found) return;
    const label = found.item.zh || found.item.en || found.item.v;
    UI.confirm('确定删除字典项「' + esc(label) + '」及其全部子级吗？此操作将生成新的字典版本。', () => {
      removeAtPath(dictionary, path); commitVersion(dictionary, '删除字典项：' + label);
      state.selectedPaths = []; refresh(); UI.toast('字典项已删除');
    });
  };
  const toggleItem = path => {
    const dictionary = selectedDictionary(), found = dictionary && findAtPath(dictionary, path);
    if (!found) return;
    found.item.status = found.item.status === 'off' ? 'on' : 'off';
    if (found.item.status === 'off') found.item.isDefault = false;
    commitVersion(dictionary, '切换字典项状态：' + found.item.v); refresh();
  };
  const moveItem = (path, direction) => {
    const dictionary = selectedDictionary(), found = dictionary && findAtPath(dictionary, path);
    if (!found) return;
    const nextIndex = found.index + Number(direction);
    if (nextIndex < 0 || nextIndex >= found.list.length) return UI.toast('已到当前层级边界', 'info');
    const temp = found.list[found.index]; found.list[found.index] = found.list[nextIndex]; found.list[nextIndex] = temp;
    found.list.forEach((item, index) => { item.sort = index + 1; });
    commitVersion(dictionary, '调整字典项排序'); refresh();
  };

  const deleteDictionary = () => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    const refs = references(dictionary);
    if (refs.length) return UI.modal({ title: '无法删除：字典仍被引用', footer: false,
      body: '<div class="alert alert-error">该字典当前有 <b>' + refs.length + '</b> 处引用。请先解除表单、模型或 AppSpec 引用，再执行删除。</div>' +
        '<ul>' + refs.slice(0, 12).map(ref => '<li>' + esc(ref.source + ' · ' + ref.name + ' · ' + ref.field) + '</li>').join('') + '</ul>' });
    UI.confirm('确定删除字典「' + esc(dictionary.name) + '」吗？删除后无法从当前浏览器恢复。', () => {
      const list = dictionaries(), index = list.findIndex(item => item.id === dictionary.id);
      if (index >= 0) list.splice(index, 1);
      state.selectedId = list[0] ? list[0].id : null; state.selectedPaths = []; Store.save(); refresh(); UI.toast('字典已删除');
    });
  };
  const toggleDictionary = () => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    const nextStatus = dictionary.status === 'off' ? 'on' : 'off', refs = references(dictionary);
    const apply = () => {
      dictionary.status = nextStatus; commitVersion(dictionary, nextStatus === 'off' ? '停用字典' : '启用字典');
      refresh(); UI.toast(nextStatus === 'off' ? '字典已停用' : '字典已启用');
    };
    if (nextStatus === 'off' && refs.length) return UI.confirm('该字典仍有 ' + refs.length +
      ' 处引用。停用后不会进入新的 AppSpec 快照，已有应用版本不受影响。确定继续？', apply, false);
    apply();
  };
  const cloneDictionary = () => {
    const source = selectedDictionary();
    if (!source) return;
    const list = dictionaries();
    let code = source.code + '_copy', suffix = 2;
    while (list.some(item => item.code === code)) code = source.code + '_copy' + suffix++;
    const copy = { id: id('dict'), code, name: source.name + '（副本）', type: source.type, category: source.category,
      description: source.description, status: 'on', version: 1, items: clone(source.items), history: [], createdAt: now(), updatedAt: now() };
    addSnapshot(copy, '复制字典'); list.push(copy); state.selectedId = copy.id; state.activeTab = 'items';
    Store.save(); refresh(); UI.toast('已复制字典，可继续编辑副本');
  };

  const downloadJson = (filename, data) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob), anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename; document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
  };
  const exportDictionary = () => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    downloadJson(dictionary.code + '.json', { schemaVersion: '1.1.0', dictionaries: toAppSpec(true).filter(item => item.id === dictionary.id) });
    UI.toast('已导出当前字典的 AppSpec 1.1.0 快照');
  };
  const exportAll = () => {
    downloadJson('openailcap-dictionaries.json', { schemaVersion: '1.1.0', dictionaries: toAppSpec() });
    UI.toast('已导出全部启用字典');
  };
  const importItem = item => {
    if (item.value !== undefined) {
      const labels = item.labels || {};
      return { v: String(item.value), zh: labels['zh-CN'] || labels.zh || '', en: labels['en-US'] || labels.en || '',
        sort: 0, status: 'on', isDefault: false, children: (item.children || []).map(importItem) };
    }
    return normalizeItems([item])[0];
  };
  const importDictionaries = () => UI.modal({
    title: '导入字典 JSON', size: 'lg',
    body: '<div class="form-item"><label>JSON 内容</label><textarea class="input" data-fk="json" rows="14" placeholder="粘贴 AppSpec 1.1.0 的 dictionaries 数组或导出文件内容"></textarea>' +
      '<div class="help">支持本平台导出文件、AppSpec 1.1.0 dictionaries 数组或单个字典对象。导入前会校验编码和字典项唯一性。</div></div>',
    okText: '校验并导入',
    onOk: () => {
      let parsed;
      try { parsed = JSON.parse(UI.collectForm().json || ''); }
      catch (error) { return UI.toast('JSON 格式错误：' + error.message, 'warn'); }
      if (!parsed || typeof parsed !== 'object') return UI.toast('JSON 根节点必须是对象或数组', 'warn');
      const incoming = Array.isArray(parsed) ? parsed : Array.isArray(parsed.dictionaries) ? parsed.dictionaries :
        Array.isArray(parsed.dicts) ? parsed.dicts : [parsed];
      if (!incoming.length) return UI.toast('没有可导入的字典', 'warn');
      const list = dictionaries();
      const pending = incoming.map(raw => ({
        id: id('dict'), code: String(raw.code || '').trim(), name: raw.name || '', type: raw.type === 'tree' ? 'tree' : 'list',
        category: raw.category || '业务字典', description: raw.description || '', status: 'on', version: 1,
        items: (raw.items || []).map(importItem), history: [], createdAt: now(), updatedAt: now()
      }));
      const errors = [];
      pending.forEach(candidate => errors.push(...validateDictionary(candidate, list.concat(pending.filter(item => item !== candidate)))));
      if (errors.length) return UI.toast('导入校验失败：' + errors[0], 'warn');
      pending.forEach(dictionary => addSnapshot(dictionary, '从 JSON 导入'));
      list.push(...pending); state.selectedId = pending[0].id; state.activeTab = 'items'; Store.save();
      UI.closeModal(); refresh(); UI.toast('成功导入 ' + pending.length + ' 个字典');
    }
  });

  const viewVersion = version => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    const entry = (dictionary.history || []).find(item => Number(item.version) === Number(version));
    if (!entry) return UI.toast('找不到该版本快照', 'warn');
    UI.modal({ title: dictionary.name + ' · v' + Number(entry.version), size: 'lg', footer: false,
      body: '<div class="dict-version-preview"><div class="dict-meta-row"><span>版本 <b>v' + Number(entry.version) +
        '</b></span><span>字典项 <b>' + flattenItems(entry.items).length + '</b></span><span>更新时间 <b>' +
        esc(entry.updatedAt || '—') + '</b></span></div><p>' + esc(entry.note || '版本快照') + '</p><pre>' +
        esc(JSON.stringify(entry.items, null, 2)) + '</pre>' +
        (Number(entry.version) !== Number(dictionary.version) ? '<button class="btn btn-p" onclick="DictionaryM.restoreVersion(' +
          Number(entry.version) + ')">恢复为新版本</button>' : '') + '</div>' });
  };
  const restoreVersion = version => {
    const dictionary = selectedDictionary();
    if (!dictionary) return;
    const entry = (dictionary.history || []).find(item => Number(item.version) === Number(version));
    if (!entry) return UI.toast('找不到该版本快照', 'warn');
    UI.confirm('将 v' + Number(version) + ' 的字典项内容恢复为新版本？现有历史版本不会被覆盖。', () => {
      dictionary.items = clone(entry.items || []); commitVersion(dictionary, '从 v' + Number(version) + ' 恢复内容（新版本）');
      UI.closeModal(); state.activeTab = 'history'; refresh(); UI.toast('已从历史快照创建新版本 v' + dictionary.version);
    }, false);
  };

  const onClick = event => {
    const control = event.target.closest('[data-action]');
    if (!control) return;
    const action = control.dataset.action, path = control.dataset.path, dictionary = selectedDictionary();
    if (action === 'select-dict') { state.selectedId = control.dataset.id; state.activeTab = 'items'; state.selectedPaths = []; state.view = selectedDictionary()?.type === 'tree' ? 'tree' : 'list'; refresh(); }
    else if (action === 'new-dict') openDictionaryForm(null);
    else if (action === 'edit-dict') openDictionaryForm(dictionary && dictionary.id);
    else if (action === 'delete-dict') deleteDictionary();
    else if (action === 'toggle-dict') toggleDictionary();
    else if (action === 'clone-dict') cloneDictionary();
    else if (action === 'set-tab') { state.activeTab = control.dataset.tab; state.selectedPaths = []; refresh(); }
    else if (action === 'add-item') openItemForm(null, '');
    else if (action === 'add-child') openItemForm(null, path || '');
    else if (action === 'edit-item') openItemForm(path);
    else if (action === 'delete-item') deleteItem(path);
    else if (action === 'toggle-item') toggleItem(path);
    else if (action === 'move-item') moveItem(path, control.dataset.direction);
    else if (action === 'set-view') { state.view = control.dataset.view; refresh(); }
    else if (action === 'bulk-toggle') {
      state.selectedPaths.forEach(itemPath => { const found = dictionary && findAtPath(dictionary, itemPath); if (found) { found.item.status = 'off'; found.item.isDefault = false; } });
      if (dictionary) commitVersion(dictionary, '批量停用字典项');
      state.selectedPaths = []; refresh(); UI.toast('已批量停用字典项');
    } else if (action === 'bulk-delete') {
      if (!dictionary) return;
      UI.confirm('确定批量删除选中的 ' + state.selectedPaths.length + ' 个字典项及其子级吗？', () => {
        state.selectedPaths.slice().sort((a, b) => b.split('.').length - a.split('.').length ||
          b.localeCompare(a, undefined, { numeric: true })).forEach(itemPath => removeAtPath(dictionary, itemPath));
        commitVersion(dictionary, '批量删除字典项'); state.selectedPaths = []; refresh(); UI.toast('已批量删除字典项');
      });
    } else if (action === 'clear-selection') { state.selectedPaths = []; refresh(); }
    else if (action === 'export-dict') exportDictionary();
    else if (action === 'export-all') exportAll();
    else if (action === 'import-dicts') importDictionaries();
    else if (action === 'view-version') viewVersion(control.dataset.version);
    else if (action === 'restore-version') restoreVersion(control.dataset.version);
  };

  const mount = () => {
    const root = document.getElementById('dictWorkspace');
    if (!root) return;
    root.addEventListener('click', onClick);
    root.addEventListener('input', () => applyFilters(root));
    root.addEventListener('change', event => {
      if (event.target.id === 'dictTypeFilter' || event.target.id === 'dictItemStatus') applyFilters(root);
      if (event.target.matches('[data-item-select]')) {
        const path = event.target.dataset.itemSelect;
        if (event.target.checked && !state.selectedPaths.includes(path)) state.selectedPaths.push(path);
        if (!event.target.checked) state.selectedPaths = state.selectedPaths.filter(item => item !== path);
        updateBulkBar(root);
      }
      if (event.target.id === 'dictSelectAll') {
        Array.from(root.querySelectorAll('.dict-row')).filter(row => !row.hidden).forEach(row => {
          const checkbox = row.querySelector('[data-item-select]');
          if (!checkbox) return;
          checkbox.checked = event.target.checked;
          const path = checkbox.dataset.itemSelect;
          if (event.target.checked && !state.selectedPaths.includes(path)) state.selectedPaths.push(path);
          if (!event.target.checked) state.selectedPaths = state.selectedPaths.filter(item => item !== path);
        });
        updateBulkBar(root);
      }
    });
    applyFilters(root);
  };

  const DictionaryM = { state, ensure, render, mount, validateDictionary, toAppSpec, references, flattenItems, commitVersion, restoreVersion };
  globalThis.DictionaryM = DictionaryM;
  const originalBody = Settings.body, originalMount = Settings.mount;
  Settings.body = function () { return this.tab === 4 ? DictionaryM.render() : originalBody.call(this); };
  Settings.mount = function () { if (this.tab === 4) return DictionaryM.mount(); if (originalMount) return originalMount.call(this); };
})();