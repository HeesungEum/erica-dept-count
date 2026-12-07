// Apps Script 서비스(SpreadsheetApp, DriveApp, Session 등)를 메모리로 흉내 내어
// Code.gs 를 Node 에서 실행하기 위한 시험용 도구입니다. 실제 배포에는 쓰이지 않습니다.
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Apps Script 처럼 프로젝트의 .gs 파일을 하나의 전역 공간에서 실행
const CODE = ["Code.gs", "ClientApp.gs"].map((f) => readFileSync(new URL("../src/" + f, import.meta.url), "utf8")).join("\n");

export function createWorld() {
  let seq = 0;
  const nid = (p) => `${p}${++seq}`;
  const props = {};
  const spreadsheets = {};
  const folders = {};
  const files = {};
  const cache = {};
  const world = { props, spreadsheets, folders, files, cache, user: "", effectiveUser: "", opens: 0 };

  /* ---- Drive ---- */
  function makeFolder(name, parent) {
    const f = {
      id: nid("folder_"), name, parent, trashed: false,
      getId: () => f.id, getName: () => f.name, getUrl: () => "https://drive.example/" + f.id,
      getFoldersByName: (n) => {
        const list = Object.values(folders).filter((x) => x.parent === f.id && x.name === n && !x.trashed);
        let i = 0;
        return { hasNext: () => i < list.length, next: () => list[i++] };
      },
      createFolder: (n) => makeFolder(n, f.id),
      createFile: (blob) => makeFile(blob.name, blob.mimeType, blob.bytes, f.id)
    };
    folders[f.id] = f;
    return f;
  }
  function makeFile(name, mimeType, bytes, parent) {
    const f = {
      id: nid("file_"), name, mimeType, bytes, parent, trashed: false,
      getId: () => f.id, getName: () => f.name, getSize: () => f.bytes.length, getMimeType: () => f.mimeType,
      getUrl: () => "https://drive.example/" + f.id,
      getBlob: () => ({ getBytes: () => f.bytes }),
      setTrashed: (v) => { f.trashed = v; return f; },
      moveTo: (folder) => { f.parent = folder.getId(); return f; }
    };
    files[f.id] = f;
    return f;
  }
  // CONFIG.ROOT_FOLDER_ID 에 적힌 폴더가 이미 드라이브에 있다고 가정
  const cfgRoot = (CODE.match(/ROOT_FOLDER_ID:\s*'([^']*)'/) || [])[1];
  if (cfgRoot) { const f = makeFolder("AiBL 포털", null); delete folders[f.id]; f.id = cfgRoot; folders[cfgRoot] = f; }
  const DriveApp = {
    createFolder: (n) => makeFolder(n, null),
    getFolderById: (id) => { if (!folders[id]) throw new Error("no folder " + id); return folders[id]; },
    getFileById: (id) => {
      if (files[id]) return files[id];
      if (spreadsheets[id]) return { moveTo: () => {}, getId: () => id };
      throw new Error("no file " + id);
    }
  };

  /* ---- Sheets ---- */
  function makeSheet(name) {
    const sh = {
      name, data: [], frozen: 0,
      getName: () => sh.name,
      getLastRow: () => sh.data.length,
      getLastColumn: () => sh.data.reduce((m, r) => Math.max(m, r.length), 0),
      getRange: (r, c, nr = 1, nc = 1) => range(sh, r, c, nr, nc),
      getDataRange: () => range(sh, 1, 1, Math.max(1, sh.getLastRow()), Math.max(1, sh.getLastColumn())),
      deleteRow: (r) => { sh.data.splice(r - 1, 1); },
      setFrozenRows: (n) => { sh.frozen = n; }
    };
    return sh;
  }
  function range(sh, r, c, nr, nc) {
    const rg = {
      getValues: () => {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = [];
          for (let j = 0; j < nc; j++) row.push(((sh.data[r - 1 + i] || [])[c - 1 + j]) ?? "");
          out.push(row);
        }
        return out;
      },
      setValues: (vals) => {
        vals.forEach((row, i) => {
          while (sh.data.length < r + i) sh.data.push([]);
          row.forEach((v, j) => { sh.data[r - 1 + i][c - 1 + j] = v; });
        });
        return rg;
      },
      setNumberFormat: () => rg, setFontWeight: () => rg, setBackground: () => rg
    };
    return rg;
  }
  function makeSpreadsheet(name) {
    const ss = {
      id: nid("ss_"), name, sheets: [makeSheet("Sheet1")],
      getId: () => ss.id, getUrl: () => "https://sheets.example/" + ss.id,
      getSheetByName: (n) => ss.sheets.find((s) => s.name === n) || null,
      insertSheet: (n) => { const s = makeSheet(n); ss.sheets.push(s); return s; },
      getSheets: () => ss.sheets.slice(),
      deleteSheet: (s) => { ss.sheets = ss.sheets.filter((x) => x !== s); }
    };
    spreadsheets[ss.id] = ss;
    return ss;
  }
  const SpreadsheetApp = {
    create: (n) => makeSpreadsheet(n),
    openById: (id) => { world.opens++; if (!spreadsheets[id]) throw new Error("no ss"); return spreadsheets[id]; },
    flush: () => {}
  };

  /* ---- 기타 서비스 ---- */
  const pad = (n) => String(n).padStart(2, "0");
  const Utilities = {
    formatDate: (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    base64Decode: (s) => Array.from(Buffer.from(s, "base64")),
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    newBlob: (bytes, mimeType, name) => ({ bytes, mimeType, name }),
    getUuid: () => "uuid-" + nid("")
  };
  const services = {
    SpreadsheetApp, DriveApp, Utilities,
    Session: {
      getActiveUser: () => ({ getEmail: () => world.user }),
      getEffectiveUser: () => ({ getEmail: () => world.effectiveUser || world.user })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cache ? cache[k] : null),
      put: (k, v) => { if (String(v).length > 100000) throw new Error("too big"); cache[k] = String(v); }
    }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    Logger: { log: () => {} },
    HtmlService: {}
  };

  // 실제 Apps Script 처럼 호출할 때마다 전역 상태를 새로 만든다.
  function run(fnName, args) {
    const ctx = vm.createContext({ ...services, console });
    vm.runInContext(CODE, ctx, { filename: "Code.gs" });
    return vm.runInContext(fnName, ctx)(...args);
  }
  world.setup = (asEmail) => { world.effectiveUser = asEmail; world.user = asEmail; return run("setup", []); };
  world.api = (asEmail, action, ...args) => {
    world.user = asEmail;
    const r = run("api", [action, args]);
    return r ? JSON.parse(r) : r;
  };
  world.clientCode = () => run("clientCode", []);
  world.boot = (asEmail) => { world.user = asEmail; return run("bootJson_", []); };
  world.apiRaw = (asEmail, action, args) => { world.user = asEmail; return run("api", [action, args]); };
  return world;
}
