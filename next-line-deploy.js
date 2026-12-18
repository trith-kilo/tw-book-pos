'use strict';
/**
 * 知識達文化圖書銷售系統 - LINE token 部署精靈（部署步驟版）
 *
 * 用途：補強 next-line-wizard.js（設定精靈）之前的「部署」階段：
 * 步驟檢查清單、token 安全入口說明、部署指令產生、測試 payload 產生。
 * 本模組只產生「含 placeholder 的指令文字」讓人複製到終端機／Dashboard，
 * 前端絕不收、絕不存、絕不顯示 LINE Channel Access Token 本身；
 * sanitize 會剔除任何 token / secret 類欄位。
 *
 * 誠實限制：
 * - 未取得 Jesus 提供的 LINE Channel Access Token 與收件人 userId/groupId 前，
 *   無法真送 LINE 訊息；本精靈不會、也不能代填 token。
 * - 部署需 Supabase CLI 或 Dashboard 操作，本模組不執行任何指令。
 *
 * 作者：🦁OP獅團（三多利子任務直接撰寫；主力 ~z-ai/glm-latest:free 於
 * 2026-12-18 派工回 HTTP 429，改派 nvidia/nemotron-3.5-super-vl:free
 * 實質題目回空 content（helper max_tokens 256 被 reasoning 吃完），
 * 依指示自己寫並註明；custom.openrouter，只用 free 模型）
 */
(function () {
  var DEPLOY_KEY = 'twBookPosLineDeployV1';

  var TOKEN_SAFETY_NOTICE = [
    'LINE Channel Access Token 安全入口說明',
    '',
    '1. Token 絕不貼進聊天、絕不填進本系統前端、絕不 commit 到 Git。',
    '2. 安全入口二擇一：',
    '   A. Jesus 經 Muse 安全入口提供 token，由三多利在部署時直接寫入',
    '      Supabase Edge Function secret（不經聊天、不落檔案）。',
    '   B. Jesus 自行登入 Supabase Dashboard → Edge Functions → Secrets，',
    '      親手貼上 LINE_CHANNEL_ACCESS_TOKEN / LINE_NOTIFY_TO /',
    '      LINE_ALLOWED_EMAILS 三個值（最安全，不經任何人之手）。',
    '3. 本精靈只產生含 <placeholder> 的指令文字，複製後請在自己的終端機',
    '   把 placeholder 換成真值；指令歷史會留痕，共用機器請改用 Dashboard。',
    '4. 收件人 LINE_NOTIFY_TO 是 U/C/R 開頭 33 碼 userId/groupId/roomId，',
    '   不是 @ 開頭的 LINE ID，也不是電話號碼。',
    '5. Token 外洩時：LINE Developers Console 重新發行 → 更新 secret，',
    '   舊 token 立即失效。',
  ].join('\n');

  var STEPS = [
    { id: 'lineChannel', label: 'LINE Developers 建立 Messaging API channel（官方帳號）', hint: 'developers.line.biz → Providers → 建立 Messaging API channel' },
    { id: 'tokenIssued', label: '發行 Channel Access Token', hint: 'channel → Messaging API 分頁 → Issue；長效方便但外洩風險高，短期需定期更新' },
    { id: 'recipientId', label: '取得收件人 userId / groupId（U/C 開頭 33 碼）', hint: '加好友後由 Webhook follow/join 事件 source.userId / source.groupId 取得，不是 @LINE ID' },
    { id: 'friendConfirmed', label: '官方帳號已加好友 / 已加入群組', hint: '未加好友 push 會回 LINE 400' },
    { id: 'tokenViaSafeEntry', label: 'Token 經安全入口提供（不進聊天／前端／Git）', hint: '見 token 安全入口說明 A 或 B' },
    { id: 'secretsSet', label: 'Supabase secrets 設定完成（3 個鍵）', hint: 'LINE_CHANNEL_ACCESS_TOKEN / LINE_NOTIFY_TO / LINE_ALLOWED_EMAILS' },
    { id: 'functionDeployed', label: 'Edge Function line-notify 部署完成', hint: 'supabase functions deploy line-notify' },
    { id: 'statusChecked', label: '後端狀態檢查 ready=true', hint: '設定精靈 next-line-wizard.js 按「檢查後端狀態」' },
    { id: 'testReceived', label: '測試訊息已收到', hint: '設定精靈送 test 事件，收件人確認收到' },
  ];
  var STEP_IDS = STEPS.map(function (s) { return s.id; });

  function _isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /** project ref 只接受小寫英數與連字號（Supabase 格式）；不合格式回空字串。 */
  function sanitizeProjectRef(v) {
    if (typeof v !== 'string') return '';
    var ref = v.trim().toLowerCase();
    return /^[a-z0-9][a-z0-9-]{3,62}$/.test(ref) ? ref : '';
  }

  /**
   * 只保留 projectRef 與步驟勾選狀態；任何 token/secret 欄位一律剔除，
   * 就算有人塞進來也不會被保存。
   */
  function sanitizeDeployState(raw) {
    var out = { projectRef: '', done: {} };
    if (!_isObject(raw)) return out;
    out.projectRef = sanitizeProjectRef(raw.projectRef);
    if (_isObject(raw.done)) {
      STEP_IDS.forEach(function (id) {
        if (raw.done[id] === true) out.done[id] = true;
      });
    }
    return out;
  }

  function loadDeployState(storage) {
    try {
      var raw = storage && storage.getItem ? storage.getItem(DEPLOY_KEY) : null;
      return sanitizeDeployState(raw ? JSON.parse(raw) : null);
    } catch (e) {
      return sanitizeDeployState(null);
    }
  }

  function saveDeployState(storage, state) {
    var clean = sanitizeDeployState(state);
    if (storage && storage.setItem) {
      storage.setItem(DEPLOY_KEY, JSON.stringify(clean));
    }
    return clean;
  }

  /** 步驟檢查清單：[{id,label,hint,done}] + 進度彙總。 */
  function computeDeployChecklist(state) {
    var clean = sanitizeDeployState(state);
    var items = STEPS.map(function (s) {
      return { id: s.id, label: s.label, hint: s.hint, done: clean.done[s.id] === true };
    });
    var doneCount = items.filter(function (i) { return i.done; }).length;
    return {
      items: items,
      doneCount: doneCount,
      total: items.length,
      allDone: doneCount === items.length,
      nextStep: items.filter(function (i) { return !i.done; })[0] || null,
    };
  }

  function functionUrl(projectRef) {
    var ref = sanitizeProjectRef(projectRef);
    return ref
      ? 'https://' + ref + '.supabase.co/functions/v1/line-notify'
      : 'https://<project-ref>.supabase.co/functions/v1/line-notify';
  }

  /** env 檔範本：只有 placeholder，絕不含真 token。 */
  function buildEnvTemplate() {
    return [
      'LINE_CHANNEL_ACCESS_TOKEN=<channel-access-token>',
      'LINE_NOTIFY_TO=<userId-or-groupId>',
      'LINE_ALLOWED_EMAILS=<email1,email2>',
    ].join('\n');
  }

  /**
   * 部署指令清單 [{label, command, note}]，全部含 placeholder，
   * 由人在自己的終端機替換真值；本模組不執行指令、不收 token。
   */
  function buildDeployCommands(opts) {
    var o = _isObject(opts) ? opts : {};
    var ref = sanitizeProjectRef(o.projectRef) || '<project-ref>';
    return [
      { label: '1. 登入 Supabase CLI', command: 'supabase login', note: '開啟瀏覽器授權' },
      { label: '2. 連結專案', command: 'supabase link --project-ref ' + ref, note: 'knowder-pos 專案的 ref 在 Dashboard → Settings → General' },
      {
        label: '3a. 設定 secrets（建議：暫存 env 檔，用完刪除）',
        command: [
          "cat > .env.line.tmp <<'EOF'",
          buildEnvTemplate(),
          'EOF',
          'supabase secrets set --env-file .env.line.tmp',
          'rm -f .env.line.tmp',
        ].join('\n'),
        note: '把 <...> 換成真值後執行；或改用 Dashboard → Edge Functions → Secrets 親手貼上（最安全）',
      },
      { label: '3b.（替代）逐一設定 secrets', command: [
          'supabase secrets set LINE_CHANNEL_ACCESS_TOKEN=<channel-access-token>',
          'supabase secrets set LINE_NOTIFY_TO=<userId-or-groupId>',
          'supabase secrets set LINE_ALLOWED_EMAILS=<email1,email2>',
        ].join('\n'),
        note: '指令歷史會留痕，共用機器不要用這招' },
      { label: '4. 部署 Edge Function', command: 'supabase functions deploy line-notify', note: '在專案根目錄執行' },
      { label: '5. 確認 secret 名稱（只看名稱不看值）', command: 'supabase secrets list', note: '應看到上述三個鍵名' },
      { label: '6. 函式 URL 填入設定精靈', command: functionUrl(o.projectRef), note: '填入 next-line-wizard.js 設定畫面' },
    ];
  }

  /** 測試 payload 產生：status / test 兩種，不含任何 token。 */
  function buildTestPayload(kind, opts) {
    var o = _isObject(opts) ? opts : {};
    if (kind === 'status') return { action: 'status' };
    var text = typeof o.text === 'string' && o.text.trim()
      ? o.text.trim().slice(0, 4900)
      : '測試訊息：知識達文化圖書銷售系統 LINE 通知';
    return { event: 'test', text: text };
  }

  /** curl 範例：session token 用 placeholder，絕不放真值。 */
  function buildCurlExamples(opts) {
    var o = _isObject(opts) ? opts : {};
    var url = functionUrl(o.projectRef);
    return [
      '# 查狀態',
      'curl -X POST ' + url + ' \\',
      '  -H "Authorization: Bearer <session access token>" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '" + JSON.stringify(buildTestPayload('status')) + "'",
      '',
      '# 送測試訊息',
      'curl -X POST ' + url + ' \\',
      '  -H "Authorization: Bearer <session access token>" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '" + JSON.stringify(buildTestPayload('test')) + "'",
    ].join('\n');
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 部署精靈 HTML（檢查清單 + 安全說明 + 指令）；無 token 輸入欄位。 */
  function renderDeployHtml(state) {
    var clean = sanitizeDeployState(state);
    var checklist = computeDeployChecklist(clean);
    var commands = buildDeployCommands({ projectRef: clean.projectRef });
    var html = '<section class="line-deploy">';
    html += '<h3>LINE 通知部署精靈（' + checklist.doneCount + '/' + checklist.total + '）</h3>';
    html += '<p>未取得 LINE Channel Access Token 前不會真送訊息；token 絕不填進本頁。</p>';
    html += '<ol>';
    checklist.items.forEach(function (item) {
      html += '<li><label><input type="checkbox" data-deploy-step="' + escapeHtml(item.id) + '"' +
        (item.done ? ' checked' : '') + '> ' + escapeHtml(item.label) + '</label>' +
        '<div class="hint">' + escapeHtml(item.hint) + '</div></li>';
    });
    html += '</ol>';
    html += '<h4>Token 安全入口</h4><pre>' + escapeHtml(TOKEN_SAFETY_NOTICE) + '</pre>';
    html += '<h4>部署指令（複製到自己的終端機，placeholder 換真值）</h4>';
    commands.forEach(function (c) {
      html += '<div><strong>' + escapeHtml(c.label) + '</strong>' +
        '<pre>' + escapeHtml(c.command) + '</pre>' +
        '<div class="hint">' + escapeHtml(c.note) + '</div></div>';
    });
    html += '<h4>測試 payload</h4><pre>' +
      escapeHtml(JSON.stringify(buildTestPayload('test'), null, 2)) + '</pre>';
    html += '</section>';
    return html;
  }

  /** 掛載到 DOM 並綁勾選事件（瀏覽器用；node 自測不走這條）。 */
  function mount(target, deps) {
    if (!target || typeof document === 'undefined') return null;
    var d = _isObject(deps) ? deps : {};
    var storage = d.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    var state = loadDeployState(storage);
    if (typeof d.projectRef === 'string' && d.projectRef) {
      state.projectRef = sanitizeProjectRef(d.projectRef);
    }
    function render() {
      target.innerHTML = renderDeployHtml(state);
      var boxes = target.querySelectorAll('[data-deploy-step]');
      boxes.forEach(function (box) {
        box.addEventListener('change', function () {
          var id = box.getAttribute('data-deploy-step');
          if (box.checked) state.done[id] = true;
          else delete state.done[id];
          state = saveDeployState(storage, state);
          render();
        });
      });
    }
    render();
    return { getState: function () { return sanitizeDeployState(state); } };
  }

  var api = {
    DEPLOY_KEY: DEPLOY_KEY,
    STEPS: STEPS,
    TOKEN_SAFETY_NOTICE: TOKEN_SAFETY_NOTICE,
    sanitizeProjectRef: sanitizeProjectRef,
    sanitizeDeployState: sanitizeDeployState,
    loadDeployState: loadDeployState,
    saveDeployState: saveDeployState,
    computeDeployChecklist: computeDeployChecklist,
    functionUrl: functionUrl,
    buildEnvTemplate: buildEnvTemplate,
    buildDeployCommands: buildDeployCommands,
    buildTestPayload: buildTestPayload,
    buildCurlExamples: buildCurlExamples,
    renderDeployHtml: renderDeployHtml,
    mount: mount,
  };

  if (typeof window !== 'undefined') window.TwBookPosLineDeploy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // ---- node 自測：node next-line-deploy.js ----
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    var assert = require('assert');

    function memStorage() {
      var mem = {};
      return {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        _mem: mem,
      };
    }

    // sanitize：剔除 token 欄位、只留已知步驟
    var clean = sanitizeDeployState({
      projectRef: 'zkwrlapmsjbdsfyslvab',
      token: 'secret-token-value',
      LINE_CHANNEL_ACCESS_TOKEN: 'secret-token-value',
      done: { lineChannel: true, bogusStep: true, tokenIssued: 'yes' },
    });
    assert.strictEqual(clean.projectRef, 'zkwrlapmsjbdsfyslvab');
    assert.strictEqual(JSON.stringify(clean).indexOf('secret-token-value'), -1);
    assert.deepStrictEqual(clean.done, { lineChannel: true });
    assert.strictEqual(sanitizeProjectRef('BAD REF!'), '');
    assert.strictEqual(sanitizeProjectRef(''), '');

    // save/load 不存 token
    var st = memStorage();
    saveDeployState(st, { projectRef: 'abc123', token: 'secret-token-value', done: { lineChannel: true } });
    assert.strictEqual(st._mem[DEPLOY_KEY].indexOf('secret-token-value'), -1);
    assert.strictEqual(loadDeployState(st).done.lineChannel, true);

    // 檢查清單進度與下一步
    var list = computeDeployChecklist({ done: { lineChannel: true, tokenIssued: true } });
    assert.strictEqual(list.total, STEPS.length);
    assert.strictEqual(list.doneCount, 2);
    assert.strictEqual(list.allDone, false);
    assert.strictEqual(list.nextStep.id, 'recipientId');
    var all = {};
    STEP_IDS.forEach(function (id) { all[id] = true; });
    assert.strictEqual(computeDeployChecklist({ done: all }).allDone, true);

    // 指令產生：含 placeholder、不含真 token 樣式
    var cmds = buildDeployCommands({ projectRef: 'zkwrlapmsjbdsfyslvab' });
    var allCmd = cmds.map(function (c) { return c.command; }).join('\n');
    assert.strictEqual(allCmd.indexOf('supabase functions deploy line-notify') !== -1, true);
    assert.strictEqual(allCmd.indexOf('<channel-access-token>') !== -1, true);
    assert.strictEqual(allCmd.indexOf('https://zkwrlapmsjbdsfyslvab.supabase.co/functions/v1/line-notify') !== -1, true);
    assert.strictEqual(buildDeployCommands({}).length, cmds.length);
    assert.strictEqual(functionUrl(''), 'https://<project-ref>.supabase.co/functions/v1/line-notify');
    assert.strictEqual(buildEnvTemplate().indexOf('<channel-access-token>') !== -1, true);

    // 測試 payload
    assert.deepStrictEqual(buildTestPayload('status'), { action: 'status' });
    var test = buildTestPayload('test');
    assert.strictEqual(test.event, 'test');
    assert.strictEqual(test.text.indexOf('知識達文化') !== -1, true);
    assert.strictEqual(JSON.stringify(test).indexOf('token'), -1);
    assert.strictEqual(buildTestPayload('test', { text: '自訂' }).text, '自訂');

    // curl 範例只有 placeholder
    var curl = buildCurlExamples({ projectRef: 'abc123' });
    assert.strictEqual(curl.indexOf('<session access token>') !== -1, true);
    assert.strictEqual(curl.indexOf('abc123.supabase.co') !== -1, true);

    // 安全說明提到安全入口與不進聊天
    assert.strictEqual(TOKEN_SAFETY_NOTICE.indexOf('安全入口') !== -1, true);
    assert.strictEqual(TOKEN_SAFETY_NOTICE.indexOf('絕不貼進聊天') !== -1, true);

    // HTML：有清單與指令、無 token 輸入欄位、XSS 轉義
    var html = renderDeployHtml({ projectRef: 'abc123', done: { lineChannel: true } });
    assert.strictEqual(html.indexOf('data-deploy-step="lineChannel"') !== -1, true);
    assert.strictEqual(html.indexOf('checked') !== -1, true);
    assert.strictEqual(html.toLowerCase().indexOf('type="password"'), -1);
    assert.strictEqual(html.indexOf('<channel-access-token>'), -1); // placeholder 已轉義顯示
    assert.strictEqual(html.indexOf('&lt;channel-access-token&gt;') !== -1, true);

    console.log('next-line-deploy self-test PASS');
  }
})();
