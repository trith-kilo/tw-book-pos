/**
 * next-import-wizard.js — 知識達文化圖書銷售系統 資料匯入精靈
 *
 * 用途：提供庫存、供應商、客戶的 CSV 匯入預覽與寫入功能，
 *       含欄位自動對應、驗證、重複偵測、備份與還原。
 *
 * 作者：QQK AMD Qwen4（Qwen4-35B-A3B，free）撰寫核心與 UI；PM 包 IIFE 防全域污染、修空白選填覆蓋舊值/
 *   對應選單未綁事件/引號未結束偵測等問題並補 Node 自測（原稿自測段遭輸出上限截斷）
 *
 * 整合方式：admin.html 加 <script>，先載入 next-import.js 再載入本檔；
 *           本檔亦可獨立運作（內嵌 fallback 實作）。
 *
 * 備份 key：knowderImportBackupsV1（故意不用 twBookPos 開頭，避免被雲端同步）
 */

(function () {
'use strict'; /* PM 修：原稿頂層 var 會污染全域與 admin 內嵌 script 撞名，包 IIFE */

/* ============================================================
 * 內嵌 fallback 實作（零相依）
 * ============================================================ */

var _EMBEDDED_SCHEMAS = {
  inventory: [
    { key: 'barcode', aliases: ['條碼', 'ISBN', 'isbn', 'barcode'], required: true, kind: 'barcode' },
    { key: 'title', aliases: ['書名', '名稱', 'title'], required: true, kind: 'text' },
    { key: 'price', aliases: ['售價', '定價', 'price', 'list_price'], required: true, kind: 'money' },
    { key: 'stock', aliases: ['庫存', '數量', 'stock', 'qty'], required: true, kind: 'int' },
    { key: 'cost', aliases: ['成本', 'cost'], required: false, kind: 'money' },
    { key: 'safetyStock', aliases: ['安全庫存', 'safetyStock'], required: false, kind: 'int' },
    { key: 'author', aliases: ['作者', 'author'], required: false, kind: 'text' },
    { key: 'publisher', aliases: ['出版社', 'publisher'], required: false, kind: 'text' }
  ],
  supplier: [
    { key: 'name', aliases: ['名稱', '供應商', 'name'], required: true, kind: 'text' },
    { key: 'contact', aliases: ['聯絡人', 'contact'], required: false, kind: 'text' },
    { key: 'phone', aliases: ['電話', 'phone'], required: false, kind: 'phone' },
    { key: 'email', aliases: ['email', '信箱'], required: false, kind: 'email' },
    { key: 'taxId', aliases: ['統一編號', '統編', 'taxId'], required: false, kind: 'text' },
    { key: 'address', aliases: ['地址', 'address'], required: false, kind: 'text' }
  ],
  customer: [
    { key: 'name', aliases: ['名稱', '客戶', 'name'], required: true, kind: 'text' },
    { key: 'contact', aliases: ['聯絡人', 'contact'], required: false, kind: 'text' },
    { key: 'phone', aliases: ['電話', 'phone'], required: false, kind: 'phone' },
    { key: 'email', aliases: ['email', '信箱'], required: false, kind: 'email' },
    { key: 'level', aliases: ['等級', 'level'], required: false, kind: 'text' },
    { key: 'address', aliases: ['地址', 'address'], required: false, kind: 'text' }
  ]
};

var _EMBEDDED_TEMPLATES = {
  inventory: '條碼,書名,售價,庫存,成本,安全庫存,作者,出版社\n9786269316106,測試書籍,350,10,200,5,測試作者,測試出版社',
  supplier: '名稱,聯絡人,電話,email,統一編號,地址\n測試供應商,王小明,02-23456789,supplier@test.com,12345678,台北市測試路100號',
  customer: '名稱,聯絡人,電話,email,等級,地址\n測試客戶,李大華,0912345678,customer@test.com,VIP,高雄市測試路200號'
};

/**
 * 內嵌 parseCSV：支援 BOM、引號逗號、雙引號跳脫（""）、CRLF、引號內換行、
 * 欄位數不符錯誤、引號未結束錯誤、正確 line 行號（含引號內換行）。
 */
function _embeddedParseCSV(text) {
  text = String(text == null ? '' : text); /* PM 修：null/undefined 不丟例外 */
  // 移除 BOM
  if (text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }

  var rows = [];
  var errors = [];
  var headers = [];
  var i = 0;
  var len = text.length;
  var line = 1; // 当前行号（从 1 开始）

  while (i < len) {
    var row = [];
    var rowStartLine = line;

    while (i < len) {
      var field = '';
      var inQuotes = false;
      var quoteClosed = false;

      // 检查是否有引号开头
      if (i < len && text[i] === '"') {
        inQuotes = true;
        i++; // 跳过开头引号
        while (i < len) {
          if (text[i] === '"') {
            if (i + 1 < len && text[i + 1] === '"') {
              // 双引号跳脱
              field += '"';
              i += 2;
            } else {
              // 结束引号
              quoteClosed = true;
              i++;
              break;
            }
          } else {
            if (text[i] === '\n') {
              line++;
            }
            field += text[i];
            i++;
          }
        }
        if (inQuotes && !quoteClosed) { /* PM 修：原稿 i>len 永遠不成立，未結束引號測不到 */
          errors.push({ line: rowStartLine, message: '引號未結束' });
          return { headers: headers, rows: rows, errors: errors };
        }
        // 引號欄位後若緊接非分隔字元，略過至分隔符（與 next-import.js 行為一致）
        while (i < len && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') i++;
      } else {
        // 非引号字段
        while (i < len && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') {
          field += text[i];
          i++;
        }
      }

      row.push(inQuotes ? field : field.trim()); /* PM 修：引號內容不 trim */

      // 检查分隔符
      if (i < len && text[i] === ',') {
        i++; // 跳過逗號，繼續下一個欄位
      } else {
        // 行结束
        break;
      }
    }

    // 处理行结束符
    if (i < len && text[i] === '\r') {
      i++;
    }
    if (i < len && text[i] === '\n') {
      i++;
      line++;
    }

    if (row.length === 1 && row[0] === '') continue; /* PM 修：空行略過，不報欄位數不符 */
    // 第一行是表头
    if (headers.length === 0) {
      headers = row;
    } else {
      // 检查栏位数
      if (row.length !== headers.length) {
        errors.push({ line: rowStartLine, message: '欄位數不符：預期 ' + headers.length + ' 欄，實際 ' + row.length + ' 欄' });
      }
      rows.push({ line: rowStartLine, values: row });
    }
  }

  return { headers: headers, rows: rows, errors: errors };
}

/**
 * 内嵌 normalizeCode：去空白、连字符，转大写
 */
function _embeddedNormalizeCode(s) {
  if (!s) return '';
  return String(s).replace(/[\s\-\u2010-\u2015]/g, '').toUpperCase();
}

/**
 * 内嵌 validBarcode：验 8-14 位数字与 978/979 ISBN 检查码
 */
function _embeddedValidBarcode(s) {
  if (!s) return false;
  var code = String(s).replace(/[\s\-]/g, '');
  if (!/^\d{8,14}$/.test(code)) return false;

  // ISBN-13 检查码验证（978/979 开头）
  if (/^97[89]\d{10}$/.test(code)) {
    var sum = 0;
    for (var i = 0; i < 12; i++) {
      sum += parseInt(code[i], 10) * (i % 2 === 0 ? 1 : 3);
    }
    var check = (10 - (sum % 10)) % 10;
    return check === parseInt(code[12], 10);
  }

  // ISBN-10 检查码验证
  if (/^\d{9}[\dX]$/i.test(code)) {
    var sum10 = 0;
    for (var j = 0; j < 9; j++) {
      sum10 += parseInt(code[j], 10) * (10 - j);
    }
    var last = code[9].toUpperCase() === 'X' ? 10 : parseInt(code[9], 10);
    sum10 += last;
    return sum10 % 11 === 0;
  }

  // 其他 8-14 位纯数字也接受
  return true;
}

/**
 * 内嵌 templateCSV
 */
function _embeddedTemplateCSV(type) {
  return _EMBEDDED_TEMPLATES[type] || '';
}

/* ============================================================
 * 工具函式
 * ============================================================ */

var KEYS = {
  inventory: 'twBookPosCatalogV1',
  supplier: 'twBookPosSuppliersV1',
  customer: 'twBookPosCustomersV1',
  ledger: 'twBookPosLedgerV1'
};

var TYPES = ['inventory', 'supplier', 'customer'];
var TYPE_LABELS = { inventory: '庫存', supplier: '供應商', customer: '客戶' };
var BACKUP_KEY = 'knowderImportBackupsV1';

/**
 * escapeHtml：跳脱 &<>"'
 */
function _safeParse(str, fallback) { /* PM 修：localStorage 壞 JSON 不丟例外 */
  if (!str) return fallback;
  try { var v = JSON.parse(str); return v == null ? fallback : v; } catch (e) { return fallback; }
}
function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 取得 importLib：options.importLib > window.NextImport > require > 内嵌
 */
function resolveImportLib(options) {
  // 明确传入（含 null 表示强制用内嵌）
  if (options && options.importLib !== undefined) {
    if (options.importLib === null) {
      return {
        parseCSV: _embeddedParseCSV,
        normalizeCode: _embeddedNormalizeCode,
        validBarcode: _embeddedValidBarcode,
        templateCSV: _embeddedTemplateCSV,
        SCHEMAS: _EMBEDDED_SCHEMAS
      };
    }
    return options.importLib;
  }

  // 浏览器环境
  if (typeof window !== 'undefined' && window.NextImport) {
    return window.NextImport;
  }

  // Node 环境尝试 require
  try {
    return require('./next-import.js');
  } catch (e) {
    // 使用内嵌 fallback
  }

  return {
    parseCSV: _embeddedParseCSV,
    normalizeCode: _embeddedNormalizeCode,
    validBarcode: _embeddedValidBarcode,
    templateCSV: _embeddedTemplateCSV,
    SCHEMAS: _EMBEDDED_SCHEMAS
  };
}

/**
 * autoMapping(type, headers)：回 {fieldKey: headerIndex 或 -1}
 */
function autoMapping(type, headers) {
  var schemas = _EMBEDDED_SCHEMAS[type] || [];
  var result = {};

  for (var i = 0; i < schemas.length; i++) {
    var schema = schemas[i];
    var found = -1;
    var allAliases = schema.aliases.concat([schema.key]);

    for (var j = 0; j < headers.length; j++) {
      var header = String(headers[j]).trim().toLowerCase();
      for (var k = 0; k < allAliases.length; k++) {
        if (header === allAliases[k].toLowerCase()) {
          found = j;
          break;
        }
      }
      if (found !== -1) break;
    }

    result[schema.key] = found;
  }

  return result;
}

/**
 * validateMapped(type, parsed, mapping, existingKeys)
 */
function validateMapped(type, parsed, mapping, existingKeys) {
  var schemas = _EMBEDDED_SCHEMAS[type] || [];
  var records = [];
  var errors = [];
  var duplicates = [];
  var missingFields = [];
  var seenKeys = {};

  // 检查必填未对应
  for (var i = 0; i < schemas.length; i++) {
    var schema = schemas[i];
    if (schema.required && mapping[schema.key] === -1) {
      missingFields.push(schema.key);
      errors.push({ line: 1, field: schema.key, message: '必填欄位「' + schema.key + '」未對應' });
    }
  }

  // 如果有必填未对应，直接返回空 records
  if (missingFields.length > 0) {
    return {
      ok: false,
      records: [],
      errors: errors,
      duplicates: duplicates,
      missingFields: missingFields
    };
  }

  // 合并 parsed.errors
  if (parsed.errors && parsed.errors.length > 0) {
    for (var e = 0; e < parsed.errors.length; e++) {
      errors.push({ line: parsed.errors[e].line, field: null, message: parsed.errors[e].message });
    }
  }

  // 验证每一行
  for (var r = 0; r < parsed.rows.length; r++) {
    var row = parsed.rows[r];
    var record = { _line: row.line };
    var rowHasError = false;

    for (var s = 0; s < schemas.length; s++) {
      var sch = schemas[s];
      var idx = mapping[sch.key];
      var value = idx >= 0 && idx < row.values.length ? String(row.values[idx]).trim() : ''; /* PM 修：值先 trim */

      // 必填检查
      if (sch.required && (!value || value.trim() === '')) {
        errors.push({ line: row.line, field: sch.key, message: '必填欄位不可為空' });
        rowHasError = true;
        continue;
      }

      // 类型验证
      if (value && value.trim() !== '') {
        if (sch.kind === 'barcode') {
          var normalized = _embeddedNormalizeCode(value);
          if (!_embeddedValidBarcode(normalized)) {
            errors.push({ line: row.line, field: sch.key, message: '條碼/ISBN 格式錯誤或檢查碼不符' });
            rowHasError = true;
            continue;
          }
          value = normalized;
        } else if (sch.kind === 'int') {
          var intVal = parseInt(value, 10);
          if (!/^-?\d+$/.test(value) || isNaN(intVal) || intVal < 0) { /* PM 修：接受 010、拒 1.5/abc */
            errors.push({ line: row.line, field: sch.key, message: '必須為非負整數' });
            rowHasError = true;
            continue;
          }
          value = intVal;
        } else if (sch.kind === 'money') {
          var moneyVal = Number(value);
          if (!isFinite(moneyVal) || moneyVal < 0) { /* PM 修：parseFloat 會把 12abc 當 12 */
            errors.push({ line: row.line, field: sch.key, message: '必須為非負數字' });
            rowHasError = true;
            continue;
          }
          value = moneyVal;
        } else if (sch.kind === 'email') {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
            errors.push({ line: row.line, field: sch.key, message: 'Email 格式錯誤' });
            rowHasError = true;
            continue;
          }
        }
        // phone/text 原样字符串
      }

      if (value !== '' || sch.required) record[sch.key] = value; /* PM 修：空白選填欄不寫入，避免匯入更新把舊電話/成本洗成空字串 */
    }

    if (rowHasError) continue;

    // 重复检查
    var dupKey = '';
    if (type === 'inventory') {
      dupKey = record.barcode;
    } else {
      dupKey = record.name + '|' + (record.phone || '');
    }

    if (seenKeys[dupKey]) {
      duplicates.push({ line: row.line, key: dupKey, reason: '檔案內重複' });
      continue;
    }

    if (existingKeys && existingKeys.indexOf(dupKey) !== -1) {
      duplicates.push({ line: row.line, key: dupKey, reason: '已存在' });
      continue;
    }

    seenKeys[dupKey] = true;
    records.push(record);
  }

  var ok = errors.length === 0 && duplicates.length === 0;

  return {
    ok: ok,
    records: records,
    errors: errors,
    duplicates: duplicates,
    missingFields: missingFields
  };
}

/**
 * planImport(type, records, existing)
 */
function planImport(type, records, existing) {
  var adds = [];
  var updates = [];

  if (type === 'inventory') {
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (existing && existing[rec.barcode]) {
        updates.push(rec);
      } else {
        adds.push(rec);
      }
    }
  } else {
    // supplier/customer：以 name 是否存在分
    var existingNames = {};
    if (existing && Array.isArray(existing)) {
      for (var j = 0; j < existing.length; j++) {
        existingNames[existing[j].name] = true;
      }
    }

    for (var k = 0; k < records.length; k++) {
      var r = records[k];
      if (existingNames[r.name]) {
        updates.push(r);
      } else {
        adds.push(r);
      }
    }
  }

  return { adds: adds, updates: updates };
}

/* ============================================================
 * createWizard
 * ============================================================ */

function createWizard(options) {
  if (!options || !options.storage) {
    throw new Error('createWizard: options.storage 必填');
  }

  var storage = options.storage;
  var importLib = resolveImportLib(options);
  var now = options.now || function () { return Date.now(); };
  var idGen = options.idGen || function (prefix) {
    return prefix + '-' + now() + '-' + Math.random().toString(36).slice(2, 8);
  };

  var wizard = {};

  /**
   * templateCSV(type)
   */
  wizard.templateCSV = function (type) {
    return importLib.templateCSV(type);
  };

  /**
   * existingKeysFor(type)
   */
  wizard.existingKeysFor = function (type) {
    if (type === 'inventory') {
      var catalogStr = storage.getItem(KEYS.inventory);
      var catalog = _safeParse(catalogStr, {});
      return Object.keys(catalog);
    } else {
      var key = KEYS[type];
      var arrStr = storage.getItem(key);
      var arr = _safeParse(arrStr, []);
      return arr.map(function (x) {
        return x.name + '|' + (x.phone || '');
      });
    }
  };

  /**
   * preview(type, text, opts)
   */
  wizard.preview = function (type, text, opts) {
    opts = opts || {};
    var mode = opts.mode || 'merge';

    var parsed = importLib.parseCSV(text);
    var mapping = opts.mapping || autoMapping(type, parsed.headers);

    var existingKeys = [];
    if (mode === 'new-only') {
      existingKeys = wizard.existingKeysFor(type);
    }

    var validation = validateMapped(type, parsed, mapping, existingKeys);

    var existing = null;
    if (type === 'inventory') {
      var catalogStr = storage.getItem(KEYS.inventory);
      existing = _safeParse(catalogStr, {});
    } else {
      var arrStr = storage.getItem(KEYS[type]);
      existing = _safeParse(arrStr, []);
    }

    var plan = planImport(type, validation.records, existing);

    return {
      type: type,
      headers: parsed.headers,
      mapping: mapping,
      records: validation.records,
      errors: validation.errors,
      duplicates: validation.duplicates,
      missingFields: validation.missingFields,
      adds: plan.adds.length,
      updates: plan.updates.length,
      previewRows: validation.records.slice(0, 10),
      ok: validation.ok
    };
  };

  /**
   * applyImport(type, text, opts)
   */
  wizard.applyImport = function (type, text, opts) {
    opts = opts || {};
    var preview = wizard.preview(type, text, opts);

    if (preview.missingFields.length > 0) {
      return {
        ok: false,
        message: '缺少必填欄位對應：' + preview.missingFields.join(', '),
        preview: preview
      };
    }

    if (preview.records.length === 0) {
      return {
        ok: false,
        message: '無有效資料列可匯入',
        preview: preview
      };
    }

    // 备份快照
    var backupKeys = {};
    if (type === 'inventory') {
      backupKeys[KEYS.inventory] = storage.getItem(KEYS.inventory);
      backupKeys[KEYS.ledger] = storage.getItem(KEYS.ledger);
    } else {
      backupKeys[KEYS[type]] = storage.getItem(KEYS[type]);
    }

    var backupId = 'backup-' + now() + '-' + Math.random().toString(36).slice(2, 8);
    var backup = {
      id: backupId,
      at: new Date(now()).toISOString(),
      type: type,
      keys: backupKeys
    };

    var backupsStr = storage.getItem(BACKUP_KEY);
    var backups = _safeParse(backupsStr, []);
    backups.unshift(backup);
    if (backups.length > 5) {
      backups = backups.slice(0, 5);
    }
    storage.setItem(BACKUP_KEY, JSON.stringify(backups));

    // 合并写入
    var added = 0;
    var updated = 0;

    if (type === 'inventory') {
      var catalogStr = storage.getItem(KEYS.inventory);
      var catalog = _safeParse(catalogStr, {});
      var ledgerStr = storage.getItem(KEYS.ledger);
      var ledger = _safeParse(ledgerStr, []);

      for (var i = 0; i < preview.records.length; i++) {
        var rec = preview.records[i];
        var barcode = rec.barcode;
        var old = catalog[barcode];
        var oldStock = old ? (old.stock || 0) : 0;
        var newStock = rec.stock || 0;

        var merged = Object.assign({}, old || {}, rec);
        delete merged._line;
        merged.id = barcode;
        merged.type = (old && old.type) || 'book';

        catalog[barcode] = merged;

        // ledger append
        var qty = newStock - oldStock;
        ledger.push({
          id: 'IMP' + now() + barcode,
          time: new Date(now()).toISOString(),
          date: new Date(now()).toISOString().slice(0, 10),
          type: 'import',
          barcode: barcode,
          title: rec.title,
          qty: qty,
          amount: 0,
          ref: 'csv-import',
          note: 'CSV匯入庫存'
        });

        if (old) {
          updated++;
        } else {
          added++;
        }
      }

      storage.setItem(KEYS.inventory, JSON.stringify(catalog));
      storage.setItem(KEYS.ledger, JSON.stringify(ledger));
    } else if (type === 'supplier') {
      var supStr = storage.getItem(KEYS.supplier);
      var sups = _safeParse(supStr, []);
      var supMap = {};
      for (var s = 0; s < sups.length; s++) {
        supMap[sups[s].name] = s;
      }

      for (var j = 0; j < preview.records.length; j++) {
        var srec = preview.records[j];
        var name = srec.name;

        if (supMap[name] !== undefined) {
          // 同名更新
          var oldSup = sups[supMap[name]];
          var mergedSup = Object.assign({}, oldSup, srec);
          delete mergedSup._line;
          mergedSup.id = oldSup.id;
          sups[supMap[name]] = mergedSup;
          updated++;
        } else {
          // 新增加
          var newSup = Object.assign({
            id: idGen('SUP'),
            contact: '',
            phone: '',
            email: '',
            payRate: 100,
            note: '',
            taxId: '',
            address: ''
          }, srec);
          delete newSup._line;
          sups.push(newSup);
          added++;
        }
      }

      storage.setItem(KEYS.supplier, JSON.stringify(sups));
    } else if (type === 'customer') {
      var cusStr = storage.getItem(KEYS.customer);
      var cuss = _safeParse(cusStr, []);
      var cusMap = {};
      for (var c = 0; c < cuss.length; c++) {
        cusMap[cuss[c].name] = c;
      }

      for (var k = 0; k < preview.records.length; k++) {
        var crec = preview.records[k];
        var cname = crec.name;

        if (cusMap[cname] !== undefined) {
          // 同名更新
          var oldCus = cuss[cusMap[cname]];
          var mergedCus = Object.assign({}, oldCus, crec);
          delete mergedCus._line;
          mergedCus.id = oldCus.id;
          cuss[cusMap[cname]] = mergedCus;
          updated++;
        } else {
          // 新增加
          var newCus = Object.assign({
            id: idGen('CUS'),
            contact: '',
            phone: '',
            email: '',
            level: '一般',
            discountRate: 0,
            note: '',
            address: ''
          }, crec);
          delete newCus._line;
          cuss.push(newCus);
          added++;
        }
      }

      storage.setItem(KEYS.customer, JSON.stringify(cuss));
    }

    // 触发事件
    try {
      if (typeof window !== 'undefined' && window.CustomEvent) {
        window.dispatchEvent(new CustomEvent('twBookPosDataChanged', {
          detail: { source: 'import-wizard', type: type }
        }));
      }
    } catch (e) {
      // Node 环境无 window，跳过
    }

    if (options.onImported) {
      options.onImported({ type: type, added: added, updated: updated });
    }

    return {
      ok: true,
      added: added,
      updated: updated,
      skippedErrors: preview.errors.length,
      skippedDuplicates: preview.duplicates.length,
      backupId: backupId,
      message: '匯入完成：新增 ' + added + ' 筆，更新 ' + updated + ' 筆'
    };
  };

  /**
   * listBackups()
   */
  wizard.listBackups = function () {
    var backupsStr = storage.getItem(BACKUP_KEY);
    return _safeParse(backupsStr, []);
  };

  /**
   * restoreBackup(id?)
   */
  wizard.restoreBackup = function (id) {
    var backups = wizard.listBackups();
    if (backups.length === 0) {
      return { ok: false, message: '無備份可還原' };
    }

    var target = null;
    if (id) {
      for (var i = 0; i < backups.length; i++) {
        if (backups[i].id === id) {
          target = backups[i];
          break;
        }
      }
    } else {
      target = backups[0]; // 最新一份
    }

    if (!target) {
      return { ok: false, message: '找不到指定備份' };
    }

    var restored = [];
    for (var key in target.keys) {
      if (target.keys.hasOwnProperty(key)) {
        var value = target.keys[key];
        if (value === null) {
          storage.removeItem(key);
        } else {
          storage.setItem(key, value);
        }
        restored.push(key);
      }
    }

    // 触发事件
    try {
      if (typeof window !== 'undefined' && window.CustomEvent) {
        window.dispatchEvent(new CustomEvent('twBookPosDataChanged', {
          detail: { source: 'import-wizard-restore' }
        }));
      }
    } catch (e) {
      // Node 环境无 window，跳过
    }

    return {
      ok: true,
      message: '已還原備份：' + target.id,
      restored: restored
    };
  };

  return wizard;
}

/* ============================================================
 * mount() — 浏览器 UI 自动注入
 * ============================================================ */

function mount(options) {
  if (typeof document === 'undefined') return;
  if (document.getElementById('impWiz-panel')) return; // 已挂载

  var storage = (options && options.storage) || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!storage) return;

  var wizard = createWizard(Object.assign({ storage: storage }, options || {}));

  var panel = document.createElement('div');
  panel.id = 'impWiz-panel';
  panel.style.cssText = 'position:fixed;left:12px;bottom:54px;z-index:9998;font-family:sans-serif;font-size:13px;';

  var toggle = document.createElement('button');
  toggle.id = 'impWiz-toggle';
  toggle.textContent = '📥 資料匯入';
  toggle.style.cssText = 'padding:6px 12px;cursor:pointer;border:1px solid #ccc;border-radius:4px;background:#fff;';

  var body = document.createElement('div');
  body.id = 'impWiz-body';
  body.style.cssText = 'display:none;width:420px;max-width:94vw;max-height:70vh;overflow-y:auto;background:#fff;border:1px solid #ccc;border-radius:6px;padding:12px;margin-top:6px;box-shadow:0 2px 8px rgba(0,0,0,0.15);';

  var expanded = false;
  toggle.onclick = function () {
    expanded = !expanded;
    body.style.display = expanded ? 'block' : 'none';
  };

  // 类型选择
  var typeLabel = document.createElement('label');
  typeLabel.textContent = '類型：';
  var typeSelect = document.createElement('select');
  typeSelect.id = 'impWiz-type';
  TYPES.forEach(function (t) {
    var opt = document.createElement('option');
    opt.value = t;
    opt.textContent = TYPE_LABELS[t];
    typeSelect.appendChild(opt);
  });

  // 模式选择
  var modeLabel = document.createElement('span');
  modeLabel.style.marginLeft = '12px';
  modeLabel.textContent = '模式：';
  var modeMerge = document.createElement('input');
  modeMerge.type = 'radio';
  modeMerge.name = 'impWiz-mode';
  modeMerge.value = 'merge';
  modeMerge.checked = true;
  var modeMergeLabel = document.createElement('label');
  modeMergeLabel.textContent = '合併更新';
  var modeNew = document.createElement('input');
  modeNew.type = 'radio';
  modeNew.name = 'impWiz-mode';
  modeNew.value = 'new-only';
  var modeNewLabel = document.createElement('label');
  modeNewLabel.textContent = '只新增';
  modeNewLabel.style.marginLeft = '8px';

  var row1 = document.createElement('div');
  row1.style.marginBottom = '8px';
  row1.appendChild(typeLabel);
  row1.appendChild(typeSelect);
  row1.appendChild(modeLabel);
  row1.appendChild(modeMerge);
  row1.appendChild(modeMergeLabel);
  row1.appendChild(modeNew);
  row1.appendChild(modeNewLabel);

  // 下载范本按钮
  var dlBtn = document.createElement('button');
  dlBtn.textContent = '下載範本';
  dlBtn.style.cssText = 'margin-bottom:8px;cursor:pointer;';
  dlBtn.onclick = function () {
    var type = typeSelect.value;
    var csv = wizard.templateCSV(type);
    var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = type + '-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  // 拖放区 + file input + textarea
  var dropZone = document.createElement('div');
  dropZone.id = 'impWiz-drop';
  dropZone.style.cssText = 'border:2px dashed #aaa;padding:16px;text-align:center;margin-bottom:8px;color:#666;cursor:pointer;';
  dropZone.textContent = '拖放 CSV 檔案至此或點擊選擇';

  var fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.csv,text/csv';
  fileInput.style.display = 'none';
  fileInput.id = 'impWiz-file';

  dropZone.onclick = function () { fileInput.click(); };
  dropZone.ondragover = function (e) { e.preventDefault(); dropZone.style.borderColor = '#007bff'; };
  dropZone.ondragleave = function () { dropZone.style.borderColor = '#aaa'; };
  dropZone.ondrop = function (e) {
    e.preventDefault();
    dropZone.style.borderColor = '#aaa';
    var file = e.dataTransfer.files[0];
    if (file) readFile(file);
  };

  fileInput.onchange = function () {
    if (fileInput.files[0]) readFile(fileInput.files[0]);
  };

  function readFile(file) {
    var reader = new FileReader();
    reader.onload = function (ev) {
      textarea.value = ev.target.result;
      dropZone.textContent = '已載入：' + file.name;
    };
    reader.readAsText(file, 'UTF-8');
  }

  var textarea = document.createElement('textarea');
  textarea.id = 'impWiz-text';
  textarea.style.cssText = 'width:100%;height:80px;margin-bottom:8px;font-size:12px;';
  textarea.placeholder = '或貼上 CSV 內容...';

  /* PM 修：類型/模式/內容變更後舊預覽失效，避免筆數與實際匯入不符 */
  function invalidatePreview() { currentPreview = null; currentMapping = null; updateApplyBtn(); }
  typeSelect.onchange = invalidatePreview;
  modeMerge.onchange = invalidatePreview;
  modeNew.onchange = invalidatePreview;
  textarea.oninput = invalidatePreview;

  // 解析预览按钮
  var previewBtn = document.createElement('button');
  previewBtn.textContent = '解析預覽';
  previewBtn.style.cssText = 'margin-bottom:8px;cursor:pointer;';

  var resultDiv = document.createElement('div');
  resultDiv.id = 'impWiz-result';
  resultDiv.style.cssText = 'margin-bottom:8px;';

  var currentPreview = null;
  var currentMapping = null; /* PM 修：手動對應要能套用到確認匯入 */

  previewBtn.onclick = function () {
    var type = typeSelect.value;
    var text = textarea.value;
    var mode = modeMerge.checked ? 'merge' : 'new-only';

    currentMapping = null;
    currentPreview = wizard.preview(type, text, { mode: mode });
    renderPreview(currentPreview, type);
  };

  function renderPreview(preview, type) {
    var html = '';

    // 栏位对应
    if (preview.headers && preview.headers.length > 0) {
      html += '<div style="margin-bottom:8px;"><strong>欄位對應：</strong><br>';
      var schemas = _EMBEDDED_SCHEMAS[type] || [];
      schemas.forEach(function (sch) {
        html += '<span style="display:inline-block;margin:2px 4px;">' + escapeHtml(sch.key) + '：';
        html += '<select data-field="' + escapeHtml(sch.key) + '" class="impWiz-map">';
        html += '<option value="-1">（未對應）</option>';
        preview.headers.forEach(function (h, idx) {
          var sel = preview.mapping[sch.key] === idx ? ' selected' : '';
          html += '<option value="' + idx + '"' + sel + '>' + escapeHtml(h) + '</option>';
        });
        html += '</select></span>';
      });
      html += '</div>';
    }

    // 预览表格
    if (preview.previewRows && preview.previewRows.length > 0) {
      html += '<div style="margin-bottom:8px;"><strong>預覽（前 ' + preview.previewRows.length + ' 筆）：</strong>';
      html += '<table style="border-collapse:collapse;width:100%;font-size:11px;"><tr>';
      var keys = Object.keys(preview.previewRows[0]).filter(function (k) { return k !== '_line'; });
      keys.forEach(function (k) { html += '<th style="border:1px solid #ddd;padding:2px 4px;">' + escapeHtml(k) + '</th>'; });
      html += '</tr>';
      preview.previewRows.forEach(function (row) {
        html += '<tr>';
        keys.forEach(function (k) { html += '<td style="border:1px solid #ddd;padding:2px 4px;">' + escapeHtml(row[k]) + '</td>'; });
        html += '</tr>';
      });
      html += '</table></div>';
    }

    // 验证报告
    html += '<div style="margin-bottom:8px;"><strong>驗證報告：</strong>';
    html += '有效 ' + preview.records.length + ' 筆 / 新增 ' + preview.adds + ' / 更新 ' + preview.updates;
    html += ' / 錯誤 ' + preview.errors.length + ' / 重複 ' + preview.duplicates.length;
    html += ' / 缺欄位 ' + preview.missingFields.length;
    html += '</div>';

    if (preview.errors.length > 0) {
      html += '<div style="color:red;font-size:11px;margin-bottom:4px;"><strong>錯誤：</strong><br>';
      preview.errors.forEach(function (e) {
        html += '行 ' + e.line + (e.field ? ' [' + escapeHtml(e.field) + ']' : '') + '：' + escapeHtml(e.message) + '<br>';
      });
      html += '</div>';
    }

    if (preview.duplicates.length > 0) {
      html += '<div style="color:orange;font-size:11px;margin-bottom:4px;"><strong>重複：</strong><br>';
      preview.duplicates.forEach(function (d) {
        html += '行 ' + d.line + ' [' + escapeHtml(d.key) + ']：' + escapeHtml(d.reason) + '<br>';
      });
      html += '</div>';
    }

    resultDiv.innerHTML = html;
    /* PM 修：原稿對應選單未綁事件，改了沒作用 */
    var selects = resultDiv.querySelectorAll('.impWiz-map');
    selects.forEach(function (sel) {
      sel.onchange = function () {
        var mapping = Object.assign({}, currentPreview.mapping);
        selects.forEach(function (s2) { mapping[s2.getAttribute('data-field')] = parseInt(s2.value, 10); });
        currentMapping = mapping;
        currentPreview = wizard.preview(typeSelect.value, textarea.value,
          { mode: modeMerge.checked ? 'merge' : 'new-only', mapping: mapping });
        renderPreview(currentPreview, typeSelect.value);
      };
    });
    updateApplyBtn();
  }

  // 确认导入按钮
  var applyBtn = document.createElement('button');
  applyBtn.id = 'impWiz-apply';
  applyBtn.textContent = '確認匯入';
  applyBtn.disabled = true;
  applyBtn.style.cssText = 'margin-bottom:8px;cursor:pointer;';

  function updateApplyBtn() {
    if (!currentPreview || currentPreview.missingFields.length > 0 || currentPreview.records.length === 0) {
      applyBtn.disabled = true;
      applyBtn.textContent = '確認匯入';
    } else {
      applyBtn.disabled = false;
      applyBtn.textContent = '確認匯入（' + currentPreview.records.length + ' 筆）';
    }
  }

  applyBtn.onclick = function () {
    var type = typeSelect.value;
    var text = textarea.value;
    var mode = modeMerge.checked ? 'merge' : 'new-only';

    var result = wizard.applyImport(type, text, { mode: mode, mapping: currentMapping || undefined });
    statusDiv.textContent = result.message || (result.ok ? '匯入完成' : '匯入失敗');
    statusDiv.style.color = result.ok ? 'green' : 'red';

    if (result.ok) {
      resultDiv.innerHTML += '<div style="color:green;margin-top:8px;">✅ ' + escapeHtml(result.message) + '<br>請重新整理頁面查看</div>';
      updateRestoreBtn();
      currentPreview = null; updateApplyBtn(); /* PM 修：匯入後須重新預覽，避免重複匯入 */
    }
  };

  // 还原上次备份按钮
  var restoreBtn = document.createElement('button');
  restoreBtn.textContent = '還原上次備份';
  restoreBtn.style.cssText = 'margin-bottom:8px;cursor:pointer;';

  function updateRestoreBtn() {
    var backups = wizard.listBackups();
    restoreBtn.disabled = backups.length === 0;
  }
  updateRestoreBtn();

  restoreBtn.onclick = function () {
    if (!confirm('確定要還原上次備份？目前資料將被覆蓋。')) return;
    var result = wizard.restoreBackup();
    statusDiv.textContent = result.message;
    statusDiv.style.color = result.ok ? 'green' : 'red';
    updateRestoreBtn();
  };

  // 状态消息区
  var statusDiv = document.createElement('div');
  statusDiv.id = 'impWiz-status';
  statusDiv.style.cssText = 'font-size:12px;min-height:18px;';

  // 组装
  body.appendChild(row1);
  body.appendChild(dlBtn);
  body.appendChild(dropZone);
  body.appendChild(fileInput);
  body.appendChild(textarea);
  body.appendChild(previewBtn);
  body.appendChild(resultDiv);
  body.appendChild(applyBtn);
  body.appendChild(document.createElement('br'));
  body.appendChild(restoreBtn);
  body.appendChild(statusDiv);

  panel.appendChild(toggle);
  panel.appendChild(body);
  document.body.appendChild(panel);
}

/* ============================================================
 * UMD 外殼
 * ============================================================ */

var EXPORTS = {
  createWizard: createWizard,
  mount: mount,
  SCHEMAS: _EMBEDDED_SCHEMAS,
  autoMapping: autoMapping,
  validateMapped: validateMapped,
  planImport: planImport,
  escapeHtml: escapeHtml,
  KEYS: KEYS,
  BACKUP_KEY: BACKUP_KEY,
  TYPES: TYPES,
  TYPE_LABELS: TYPE_LABELS
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = EXPORTS;
}

if (typeof window !== 'undefined') {
  window.NextImportWizard = EXPORTS;

  // DOM ready 自动 mount
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { mount(); });
  } else {
    mount();
  }
}


/* ===== Node 自測（PM 補：原稿自測段遭輸出上限截斷，核心與 UI 為 AMD Qwen4 原稿）===== */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  (function () {
    var assert = require('assert');
    var n = 0;
    function pass(name) { n++; console.log('PASS ' + name); }
    function mem() {
      var m = {};
      return {
        get length() { return Object.keys(m).length; },
        key: function (i) { return Object.keys(m)[i]; },
        getItem: function (k) { return k in m ? m[k] : null; },
        setItem: function (k, v) { m[k] = String(v); },
        removeItem: function (k) { delete m[k]; }
      };
    }
    var seq = 0;
    function mkWiz(st, extra) {
      return createWizard(Object.assign({ storage: st, importLib: null,
        now: function () { return Date.parse('2026-12-18T10:00:00Z'); },
        idGen: function (p) { return p + (++seq); } }, extra || {}));
    }

    // 1 範本三類型可解析
    ['inventory', 'supplier', 'customer'].forEach(function (t) {
      var w = mkWiz(mem());
      var p = w.preview(t, w.templateCSV(t));
      assert.strictEqual(p.ok, true, t + ' ' + JSON.stringify(p.errors));
      assert.strictEqual(p.records.length, 1);
    });
    pass('庫存/供應商/客戶範本下載內容可直接匯入');

    // 2 欄位對應：英文表頭自動、自訂表頭手動覆寫
    var w2 = mkWiz(mem());
    var p2 = w2.preview('inventory', 'isbn,title,price,stock\n9786269316106,土地登記,650,10');
    assert.strictEqual(p2.ok, true, JSON.stringify(p2.errors));
    var csv2b = '條碼,品名,售價,庫存\n9786269316106,土地登記,650,10';
    var p2b = w2.preview('inventory', csv2b);
    assert.deepStrictEqual(p2b.missingFields, ['title']);
    var mapping = Object.assign({}, p2b.mapping, { title: 1 });
    var p2c = w2.preview('inventory', csv2b, { mapping: mapping });
    assert.strictEqual(p2c.ok, true, JSON.stringify(p2c.errors));
    assert.strictEqual(p2c.records[0].title, '土地登記');
    pass('欄位自動對應 + 手動對應覆寫');

    // 3 驗證報告：錯誤列行號、缺必填表頭拒絕寫入
    var st3 = mem(); var w3 = mkWiz(st3);
    var p3 = w3.preview('inventory',
      '條碼,書名,售價,庫存\n9786269316106,甲,650,-1\n9786269316107,乙,100,5\n9786269316113,,580,3\n4711234567890,丙,50,2');
    assert.strictEqual(p3.records.length, 1);
    assert.deepStrictEqual(p3.errors.map(function (e) { return e.line; }), [2, 3, 4]);
    var p3b = w3.preview('supplier', '名稱,email\n壞商,not-an-email');
    assert.strictEqual(p3b.records.length, 0);
    assert.strictEqual(p3b.errors[0].line, 2);
    var r3 = w3.applyImport('inventory', '書名,售價\n甲,100');
    assert.strictEqual(r3.ok, false);
    assert.strictEqual(st3.getItem(KEYS.inventory), null);
    pass('驗證報告逐行錯誤/壞 email/缺欄位拒絕寫入');

    // 4 重複：檔案內、new-only 已存在、merge 算更新
    var st4 = mem();
    st4.setItem(KEYS.inventory, JSON.stringify({ '9786269316113': { id: '9786269316113', title: '舊', price: 1, stock: 1 } }));
    var w4 = mkWiz(st4);
    var csv4 = '條碼,書名,售價,庫存\n9786269316106,甲,650,10\n9786269316106,甲2,650,5\n9786269316113,乙,580,3';
    var p4 = w4.preview('inventory', csv4);
    assert.deepStrictEqual(p4.duplicates.map(function (d) { return [d.line, d.reason]; }), [[3, '檔案內重複']]);
    assert.strictEqual(p4.adds, 1); assert.strictEqual(p4.updates, 1);
    var p4b = w4.preview('inventory', csv4, { mode: 'new-only' });
    assert.deepStrictEqual(p4b.duplicates.map(function (d) { return d.line; }), [3, 4]);
    assert.strictEqual(p4b.records.length, 1);
    pass('重複偵測：檔案內/new-only 已存在/merge 更新計數');

    // 5 庫存匯入：保留 cover/type、ledger 差額、空白選填不覆蓋舊值
    var st5 = mem();
    st5.setItem(KEYS.inventory, JSON.stringify({ '9786269316106':
      { id: '9786269316106', title: '舊名', price: 600, stock: 4, type: 'book', cover: 'data:image/jpeg;base64,AAA', cost: 420 } }));
    var w5 = mkWiz(st5);
    var r5 = w5.applyImport('inventory',
      '條碼,書名,售價,庫存,成本\n9786269316106,新名,650,10,\n9786269316113,乙書,580,3,300');
    assert.strictEqual(r5.ok, true, JSON.stringify(r5));
    assert.strictEqual(r5.added, 1); assert.strictEqual(r5.updated, 1);
    var cat5 = JSON.parse(st5.getItem(KEYS.inventory));
    assert.strictEqual(cat5['9786269316106'].cover, 'data:image/jpeg;base64,AAA');
    assert.strictEqual(cat5['9786269316106'].cost, 420);
    assert.strictEqual(cat5['9786269316106'].stock, 10);
    assert.strictEqual(cat5['9786269316113'].type, 'book');
    var led5 = JSON.parse(st5.getItem(KEYS.ledger));
    assert.strictEqual(led5.length, 2);
    assert.strictEqual(led5[0].qty, 6);
    assert.strictEqual(led5[0].type, 'import');
    pass('庫存匯入保留封面/成本、台帳差額正確');

    // 6 供應商/客戶：預設值、同名更新保留 id/payRate/discountRate
    var st6 = mem();
    st6.setItem(KEYS.supplier, JSON.stringify([{ id: 'SUP9', name: '知識達文化', contact: '舊', phone: '02-1', email: '', payRate: 85, note: '重要' }]));
    st6.setItem(KEYS.customer, JSON.stringify([{ id: 'CUS9', name: '陳大文', contact: '', level: 'VIP', discountRate: 10, note: '' }]));
    var w6 = mkWiz(st6);
    var r6 = w6.applyImport('supplier', '名稱,電話\n知識達文化,02-99999999\n新供應商,02-22222222');
    assert.strictEqual(r6.added, 1); assert.strictEqual(r6.updated, 1);
    var sup6 = JSON.parse(st6.getItem(KEYS.supplier));
    assert.strictEqual(sup6[0].id, 'SUP9');
    assert.strictEqual(sup6[0].payRate, 85);
    assert.strictEqual(sup6[0].phone, '02-99999999');
    assert.strictEqual(sup6[1].payRate, 100);
    var r6b = w6.applyImport('customer', '名稱,電話\n陳大文,0911111111\n新客戶,0922222222');
    assert.strictEqual(r6b.ok, true);
    var cus6 = JSON.parse(st6.getItem(KEYS.customer));
    assert.strictEqual(cus6[0].id, 'CUS9');
    assert.strictEqual(cus6[0].discountRate, 10);
    assert.strictEqual(cus6[0].level, 'VIP');
    assert.strictEqual(cus6[1].level, '一般');
    assert.strictEqual(cus6[1].discountRate, 0);
    pass('供應商/客戶匯入預設值與同名更新保留既有欄位');

    // 7 備份還原（含原本不存在的 key 被移除）
    var st7 = mem();
    var before7 = JSON.stringify({ '9786269316106': { id: '9786269316106', title: '原', price: 1, stock: 1 } });
    st7.setItem(KEYS.inventory, before7);
    var w7 = mkWiz(st7);
    assert.strictEqual(w7.applyImport('inventory', '條碼,書名,售價,庫存\n9786269316113,乙,580,3').ok, true);
    assert.strictEqual(w7.listBackups().length, 1);
    assert.notStrictEqual(st7.getItem(KEYS.inventory), before7);
    assert.strictEqual(w7.restoreBackup().ok, true);
    assert.strictEqual(st7.getItem(KEYS.inventory), before7);
    assert.strictEqual(st7.getItem(KEYS.ledger), null);
    pass('匯入前備份快照、還原回原始字串、不存在 key 移除');

    // 8 內嵌 fallback：BOM/引號逗號/引號內換行行號/引號未結束；假 importLib 有被使用
    var w8 = mkWiz(mem());
    var p8 = w8.preview('inventory',
      '\ufeff條碼,書名,售價,庫存\n9786269316106,"土地登記,實務\n學霸筆記書",650,10\n9786269316113,民法,580,3');
    assert.strictEqual(p8.ok, true, JSON.stringify(p8.errors));
    assert.strictEqual(p8.records[0].title, '土地登記,實務\n學霸筆記書');
    assert.strictEqual(p8.records[1]._line, 4);
    var p8b = w8.preview('inventory', '條碼,書名,售價,庫存\n9786269316106,"未結束,650,10');
    assert.ok(p8b.errors.some(function (e) { return e.message === '引號未結束'; }), JSON.stringify(p8b.errors));
    var used = 0;
    var fakeLib = {
      parseCSV: function (t) { used++; return _embeddedParseCSV(t); },
      normalizeCode: _embeddedNormalizeCode, validBarcode: _embeddedValidBarcode,
      templateCSV: _embeddedTemplateCSV, SCHEMAS: _EMBEDDED_SCHEMAS
    };
    var w8b = createWizard({ storage: mem(), importLib: fakeLib });
    w8b.preview('customer', '名稱\n甲');
    assert.strictEqual(used, 1);
    pass('內嵌 CSV 解析（BOM/引號/換行行號/未結束）+ 優先用外部 NextImport');

    // 9 escapeHtml
    assert.strictEqual(escapeHtml('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
    pass('escapeHtml');

    console.log('ALL PASS (' + n + ')');
  })();
}
})();
