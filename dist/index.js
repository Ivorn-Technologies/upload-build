"use strict";

// src/action.ts
var import_node_fs3 = require("node:fs");

// ../../web/frontend/lib/upload/abort.ts
function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}
function isAbortError(err) {
  return err?.name === "AbortError";
}

// src/english.ts
var fill = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (m, name) => String(vars[name] ?? m));
var t = fill;
var num = (n, options) => n.toLocaleString("en-US", options);
var tn = (n, one, other, vars) => fill(n === 1 ? one : other, { n: num(n), ...vars });

// ../../web/frontend/lib/upload/archive-error.ts
var ArchiveError = class extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
    this.name = "ArchiveError";
  }
};

// ../../web/frontend/lib/upload/concurrency.ts
async function mapWithConcurrency(items, limit, fn, signal) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  let firstError;
  const lane = async () => {
    while (!failed && next < items.length) {
      if (signal?.aborted) {
        failed = true;
        firstError = abortError();
        return;
      }
      const index = next++;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  if (failed) throw firstError;
  return results;
}
function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ../../web/frontend/lib/upload/normalize.ts
var DEFAULT_MAX_BUILD_FILES = 5e3;
var MAX_PATH_LENGTH = 300;
var MAX_BUILD_FILE_BYTES = 5 * 1024 ** 3;
var JUNK_DIR = "__MACOSX";
var JUNK_NAMES = /* @__PURE__ */ new Set([".ds_store", "thumbs.db"]);
function cleanPath(path) {
  let p = path.replace(/\\/g, "/").normalize("NFC");
  for (; ; ) {
    if (p.startsWith("./")) p = p.slice(2);
    else if (p.startsWith("/")) p = p.slice(1);
    else return p;
  }
}
function isJunkPath(path) {
  const segments = path.split("/");
  if (segments.includes(JUNK_DIR)) return true;
  const name = segments[segments.length - 1];
  return JUNK_NAMES.has(name.toLowerCase()) || name.startsWith("._");
}
var WINDOWS_INVALID = /[<>"|?*\x00-\x1f\x7f]/;
var RESERVED_DEVICE_BASE = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i;
var INVISIBLE = /[\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/;
function isWindowsUnsafeSegment(segment) {
  const dot = segment.indexOf(".");
  return /[. ]$/.test(segment) || WINDOWS_INVALID.test(segment) || INVISIBLE.test(segment) || RESERVED_DEVICE_BASE.test((dot < 0 ? segment : segment.slice(0, dot)).trimEnd());
}
function pathProblem(path) {
  const segments = path.split("/");
  if (path.includes("\\") || segments.some((s) => s === "" || s === "." || s === ".." || s.includes(":") || isWindowsUnsafeSegment(s))) {
    return "invalid-path";
  }
  return path.length > MAX_PATH_LENGTH ? "too-long" : null;
}
var BUNDLE_DIR = /\.(?:vst3|clap|aaxplugin|app)$/i;
function commonRoot(paths) {
  let root = null;
  for (const p of paths) {
    const slash = p.indexOf("/");
    if (slash <= 0) return null;
    const first = p.slice(0, slash);
    if (root === null) root = first;
    else if (root !== first) return null;
  }
  return root && BUNDLE_DIR.test(root) ? null : root;
}
function normalizeEntries(raw, opts) {
  let junk = 0;
  let links = 0;
  const kept = [];
  for (const entry of raw) {
    if (entry.kind === "directory") continue;
    if (entry.kind === "symlink") {
      links++;
      continue;
    }
    const path = cleanPath(entry.path);
    if (isJunkPath(path)) {
      junk++;
      continue;
    }
    kept.push({ path, source: entry });
  }
  const notes = [];
  if (links > 0) notes.push(tn(links, "Skipped {n} symbolic link", "Skipped {n} symbolic links"));
  if (junk > 0) notes.push(tn(junk, "Skipped {n} system file (__MACOSX, .DS_Store, Thumbs.db)", "Skipped {n} system files (__MACOSX, .DS_Store, Thumbs.db)"));
  const root = opts.stripCommonRoot ? commonRoot(kept.map((k) => k.path)) : null;
  if (root) notes.push(t("Stripped the common folder {folder}/", { folder: root }));
  const invalid = [];
  const tooLong = [];
  const tooLarge = [];
  const duplicates = [];
  const seen = /* @__PURE__ */ new Map();
  const entries = [];
  for (const { path: full, source } of kept) {
    const path = root ? full.slice(root.length + 1) : full;
    const problem = pathProblem(path);
    if (problem === "invalid-path") {
      invalid.push(path);
      continue;
    }
    if (problem === "too-long") {
      tooLong.push(path);
      continue;
    }
    if (source.size > MAX_BUILD_FILE_BYTES) {
      tooLarge.push(path);
      continue;
    }
    const key = path.toLowerCase();
    const prior = seen.get(key);
    if (prior !== void 0) {
      duplicates.push({ code: prior === path ? "duplicate" : "case-duplicate", paths: [prior, path] });
      continue;
    }
    seen.set(key, path);
    entries.push({ path, size: source.size, open: () => source.open() });
  }
  const problems = [];
  if (invalid.length) problems.push({ code: "invalid-path", paths: invalid });
  if (tooLong.length) problems.push({ code: "too-long", paths: tooLong });
  if (tooLarge.length) problems.push({ code: "too-large", paths: tooLarge });
  problems.push(...duplicates);
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_BUILD_FILES;
  if (entries.length > maxFiles) problems.push({ code: "too-many", paths: [], count: entries.length, max: maxFiles });
  if (entries.length === 0 && problems.length === 0) problems.push({ code: "empty", paths: [] });
  return { entries, notes, problems, strippedRoot: root };
}
function listPaths(paths) {
  const shown = paths.slice(0, 5).map((p) => `"${p}"`).join(", ");
  return paths.length > 5 ? t("{names} and {count} more", { names: shown, count: num(paths.length - 5) }) : shown;
}
var MAX_PROBLEM_LINES = 10;
function describeProblems(problems) {
  const lines = problems.slice(0, MAX_PROBLEM_LINES).map(describeProblem);
  const hidden = problems.length - lines.length;
  if (hidden > 0) lines.push(tn(hidden, "and {n} more problem", "and {n} more problems"));
  return lines;
}
function describeProblem(p) {
  const n = p.paths.length;
  const files = listPaths(p.paths);
  switch (p.code) {
    case "invalid-path":
      return tn(n, "{n} file has a name the installer can’t use: {files}", "{n} files have names the installer can’t use: {files}", { files });
    case "too-long":
      return tn(n, "{n} file has a path longer than {max} characters: {files}", "{n} files have paths longer than {max} characters: {files}", { max: MAX_PATH_LENGTH, files });
    case "too-large":
      return tn(n, "{n} file is larger than 5 GB, the limit for a single file: {files}", "{n} files are larger than 5 GB, the limit for a single file: {files}", { files });
    case "case-duplicate":
      return t('Two files differ only by letter case: "{first}" and "{second}"', { first: p.paths[0], second: p.paths[1] });
    case "duplicate":
      return t('"{file}" appears twice', { file: p.paths[0] });
    case "too-many":
      return `This build has ${(p.count ?? 0).toLocaleString("en-US")} files; no plan includes more than ${(p.max ?? DEFAULT_MAX_BUILD_FILES).toLocaleString("en-US")} per build. Leave out files the app does not need, pack small files into archives, or contact support`;
    case "empty":
      return t("There are no files to upload");
  }
}

// ../../web/frontend/lib/upload/prereq-detect.ts
var MAX_READ_BYTES = 64 * 1024;
var MAX_SLICE_READS = 32;
var MAX_PE_FILES = 4e3;
var MAX_DETECTED = 32;
var MAX_EVIDENCE = 160;
var MACHINES = {
  34404: "x64",
  332: "x86",
  43620: "arm64"
};
var MAX_SECTIONS = 96;
var MAX_DESCRIPTORS = 256;
var MAX_NAME = 256;
var NAME_WINDOW = 2048;
var VC_IMPORT = /^(vcruntime140(_1)?|msvcp140[a-z0-9_]*|concrt140)\.dll$/;
var NOT_REDIST = /(d|_clr\d+)\.dll$/;
var WEBVIEW2_FILES = /* @__PURE__ */ new Set(["webview2loader.dll", "microsoft.web.webview2.core.dll"]);
var WEBVIEW2_FIXED = "msedgewebview2.exe";
var DOTNET_FRAMEWORKS = /* @__PURE__ */ new Set(["Microsoft.WindowsDesktop.App", "Microsoft.NETCore.App"]);
var DOTNET_MAJORS = /* @__PURE__ */ new Set([6, 8, 10]);
var RUNTIMECONFIG = ".runtimeconfig.json";
var lower = (p) => p.toLowerCase();
var basename = (p) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
var isPePath = (p) => /\.(exe|dll)$/i.test(p);
var isRuntimeConfig = (p) => lower(p).endsWith(RUNTIMECONFIG);
var slashes = (p) => p.replace(/\\/g, "/");
var folderOf = (p) => lower(slashes(p)).slice(0, slashes(p).lastIndexOf("/") + 1);
function plainText(s, max) {
  const t2 = s.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "?");
  return t2.length <= max ? t2 : t2.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}
function evidenceText(all) {
  const list = [...new Set(all)].sort();
  const n = list.length - 1;
  const more = n > 0 ? ` (and ${n} more ${n === 1 ? "file" : "files"})` : "";
  return plainText(list[0], MAX_EVIDENCE - more.length) + more;
}
var BoundedReader = class {
  constructor(blob) {
    this.blob = blob;
    this.slices = 0;
    this.bytes = 0;
    this.windows = [];
  }
  /** `len` bytes at `off` (fewer at end of file), from an earlier window when possible; null past the budget or EOF. */
  async at(off, len, readLen = len) {
    if (!Number.isSafeInteger(off) || off < 0 || off >= this.blob.size) return null;
    for (const w of this.windows) {
      if (off >= w.off && off + len <= w.off + w.data.length) return w.data.subarray(off - w.off, off - w.off + len);
    }
    const n = Math.min(Math.max(len, readLen), this.blob.size - off, MAX_READ_BYTES - this.bytes);
    if (n <= 0 || this.slices >= MAX_SLICE_READS) return null;
    this.slices++;
    this.bytes += n;
    const data = new Uint8Array(await this.blob.slice(off, off + n).arrayBuffer());
    this.windows.push({ off, data });
    return data.subarray(0, Math.min(len, n));
  }
};
var u16 = (b, o) => b[o] | b[o + 1] << 8;
var u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
async function readPeImports(blob) {
  try {
    const r = new BoundedReader(blob);
    const dos = await r.at(0, 4096);
    if (!dos || dos.length < 64 || dos[0] !== 77 || dos[1] !== 90) return null;
    const peOff = u32(dos, 60);
    const hdr = await r.at(peOff, 24 + 240);
    if (!hdr || hdr.length < 24 + 96 || u32(hdr, 0) !== 17744) return null;
    const arch = MACHINES[u16(hdr, 4)] ?? null;
    const nSections = u16(hdr, 6);
    const optSize = u16(hdr, 20);
    const magic = u16(hdr, 24);
    if (magic !== 267 && magic !== 523) return null;
    const dirs = magic === 523 ? 112 : 96;
    if (optSize < dirs + 16 || hdr.length < 24 + dirs + 16 || u32(hdr, 24 + dirs - 4) < 2) return null;
    const importRva = u32(hdr, 24 + dirs + 8);
    if (importRva === 0) return { arch, imports: [] };
    if (nSections === 0 || nSections > MAX_SECTIONS) return null;
    const secTable = await r.at(peOff + 24 + optSize, nSections * 40);
    if (!secTable || secTable.length < nSections * 40) return null;
    const toOffset = (rva) => {
      for (let s = 0; s < nSections; s++) {
        const o = s * 40;
        const va = u32(secTable, o + 12);
        const span = Math.max(u32(secTable, o + 8), u32(secTable, o + 16));
        if (rva >= va && rva < va + span) return u32(secTable, o + 20) + (rva - va);
      }
      return null;
    };
    const descOff = toOffset(importRva);
    const desc = descOff === null ? null : await r.at(descOff, MAX_DESCRIPTORS * 20);
    const imports = [];
    if (!desc) return { arch, imports };
    for (let o = 0; o + 20 <= desc.length && o < MAX_DESCRIPTORS * 20; o += 20) {
      if (desc.subarray(o, o + 20).every((x) => x === 0)) break;
      const nameOff = toOffset(u32(desc, o + 12));
      if (nameOff === null) continue;
      const raw = await r.at(nameOff, MAX_NAME, NAME_WINDOW);
      if (!raw) continue;
      const end = raw.indexOf(0);
      const bytes = raw.subarray(0, end < 0 ? raw.length : end);
      if (end < 0 || bytes.length === 0 || bytes.some((c) => c < 32 || c > 126)) continue;
      imports.push(lower(String.fromCharCode(...bytes)));
    }
    return { arch, imports };
  } catch {
    return null;
  }
}
function stripJsonComments(text) {
  let out = "";
  let comma = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out += " ";
    } else if (/\s/.test(c)) {
      out += c;
    } else {
      if ((c === "}" || c === "]") && comma >= 0) out = out.slice(0, comma) + out.slice(comma + 1);
      comma = c === "," ? out.length : -1;
      if (c === '"') {
        const start = i;
        for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
        out += text.slice(start, i + 1);
      } else out += c;
    }
  }
  return out;
}
function parseRuntimeConfig(text) {
  let json;
  try {
    json = JSON.parse(stripJsonComments(text));
  } catch {
    return [];
  }
  const ro = json?.runtimeOptions;
  if (!ro || typeof ro !== "object") return [];
  const covered = ro.includedFrameworks !== void 0;
  const frameworks = covered ? Array.isArray(ro.includedFrameworks) ? ro.includedFrameworks : [] : [ro.framework, ...Array.isArray(ro.frameworks) ? ro.frameworks : []];
  const out = [];
  for (const fw of frameworks) {
    if (!fw || typeof fw.name !== "string" || typeof fw.version !== "string" || !DOTNET_FRAMEWORKS.has(fw.name))
      continue;
    const m = /^(\d{1,3})(\.|$)/.exec(fw.version);
    if (!m) continue;
    const major = Number(m[1]);
    const evidence = plainText(`${covered ? "self-contained " : ""}${fw.name} ${fw.version}`, MAX_EVIDENCE);
    if (DOTNET_MAJORS.has(major)) {
      const id = `dotnet-desktop-${major}`;
      out.push(covered ? { id, covered: true, evidence } : { id, evidence });
    } else if (!covered) out.push({ id: "unknown", name: `${fw.name} ${major}`, evidence });
  }
  return dedupeSorted(out);
}
var keyOf = (d) => d.id === "unknown" ? `unknown::${d.name}` : `${d.covered ? "covered:" : ""}${d.id}:${d.arch ?? ""}`;
function dedupeSorted(list) {
  const byKey = /* @__PURE__ */ new Map();
  for (const d of list) if (!byKey.has(keyOf(d))) byKey.set(keyOf(d), d);
  return [...byKey.keys()].sort().map((k) => byKey.get(k));
}
var WEBVIEW2_CLIENT = Uint8Array.from([..."{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"].flatMap((c) => [c.charCodeAt(0), 0]));
var MAX_LOADER_SCAN = 64 * 1024 * 1024;
var SCAN_CHUNK = 4 * 1024 * 1024;
async function holdsWebView2Loader(blob) {
  if (blob.size > MAX_LOADER_SCAN) return false;
  for (let off = 0; off < blob.size; off += SCAN_CHUNK) {
    const b = new Uint8Array(await blob.slice(off, off + SCAN_CHUNK + WEBVIEW2_CLIENT.length).arrayBuffer());
    for (let i = b.indexOf(123); i >= 0; i = b.indexOf(123, i + 1)) {
      if (WEBVIEW2_CLIENT.every((x, k) => b[i + k] === x)) return true;
    }
  }
  return false;
}
function createPrereqSniffer() {
  let peFiles = 0;
  const vcFiles = [];
  const exeArch = /* @__PURE__ */ new Map();
  const webviewExes = [];
  const configs = [];
  return {
    async sniffFile(path, blob) {
      try {
        if (isPePath(path)) {
          if (peFiles >= MAX_PE_FILES) return;
          peFiles++;
          const pe = await readPeImports(blob);
          if (!pe?.arch) return;
          if (/\.exe$/i.test(path)) {
            exeArch.set(lower(path), pe.arch);
            if (await holdsWebView2Loader(blob)) webviewExes.push(path);
          }
          const dlls = [...new Set(pe.imports.filter((dll) => VC_IMPORT.test(dll) && !NOT_REDIST.test(dll)))];
          if (dlls.length) vcFiles.push({ path, arch: pe.arch, dlls });
        } else if (isRuntimeConfig(path) && blob.size <= MAX_READ_BYTES) {
          const found = parseRuntimeConfig(await blob.slice(0, blob.size).text());
          if (found.length) configs.push({ path, stem: lower(path).slice(0, -RUNTIMECONFIG.length), found });
        }
      } catch {
      }
    },
    finish(paths) {
      const shipped = new Set(paths.map((p) => lower(slashes(p))));
      const hits = /* @__PURE__ */ new Map();
      const add = (d, evidence) => {
        const k = keyOf(d);
        const hit = hits.get(k);
        if (hit) hit.evidence.push(evidence);
        else hits.set(k, { d, evidence: [evidence] });
      };
      const exeFolders = new Set(paths.filter((p) => /\.exe$/i.test(p)).map(folderOf));
      for (const { path, arch, dlls } of vcFiles) {
        const dir = folderOf(path);
        const home = /^(?:.*\/)?_internal\//.exec(dir)?.[0] ?? (exeFolders.has(dir) ? dir : null);
        const missing = home !== null ? dlls.filter((dll) => !shipped.has(home + dll)) : dlls;
        if (missing.length) add({ id: "vcredist-2015plus", arch }, `${path} imports ${missing.join(", ")}`);
        else add({ id: "vcredist-2015plus", arch, covered: true }, `${dlls.join(", ")} next to ${path}`);
      }
      for (const { path, stem, found } of configs) {
        const arch = exeArch.get(`${stem}.exe`);
        for (const d of found) add(d.id !== "unknown" && arch ? { ...d, arch } : d, `${path}: ${d.evidence}`);
      }
      const fixed = paths.filter((p) => lower(basename(p)) === WEBVIEW2_FIXED);
      for (const p of paths.filter((p2) => WEBVIEW2_FILES.has(lower(basename(p2))))) {
        const runtime = fixed.find((f) => folderOf(f).startsWith(folderOf(p)));
        if (runtime) add({ id: "webview2", covered: true }, `Fixed Version runtime: ${runtime}`);
        else add({ id: "webview2" }, p);
      }
      for (const p of webviewExes) if (!fixed.length) add({ id: "webview2" }, `${p} has the WebView2 loader built in`);
      const list = dedupeSorted([...hits.values()].map(({ d, evidence }) => ({ ...d, evidence: evidenceText(evidence) })));
      const needed = list.filter((d) => d.id !== "unknown" && !d.covered);
      const covered = list.filter(
        (d) => d.id !== "unknown" && d.covered && !needed.some((n) => n.id === d.id && (!n.arch || !d.arch || n.arch === d.arch))
      );
      return [...needed, ...list.filter((d) => d.id === "unknown"), ...covered].slice(0, MAX_DETECTED);
    }
  };
}

// ../../web/frontend/lib/upload/pipeline.ts
var CHECK_CHUNK_SIZE = 500;
var UPLOAD_CONCURRENCY = 5;
var SMALL_FILE_BYTES = 1024 * 1024;
var SMALL_UPLOAD_CONCURRENCY = 24;
var PACK_FILE_BYTES = 256 * 1024;
var UPLOAD_RETRIES = 3;
var RETRY_BASE_DELAY_MS = 1e3;
var UPLOAD_CONTENT_TYPE = "application/octet-stream";
var UploadHttpError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.name = "UploadHttpError";
  }
};
var UploadError = class extends Error {
  constructor(message, resume, cause) {
    super(message, { cause });
    this.resume = resume;
    this.name = "UploadError";
  }
};
function isExpired(err) {
  return err instanceof UploadHttpError && (err.status === 403 || err.status === 400 && /expired/i.test(err.message));
}
function intoPacks(uploads, maxBytes, sizeOf) {
  const packs = [];
  let size = Infinity;
  for (const u of uploads) {
    const bytes = sizeOf(u.entry);
    if (size + bytes > maxBytes) {
      packs.push([]);
      size = 0;
    }
    packs[packs.length - 1].push(u);
    size += bytes;
  }
  return packs;
}
async function runUpload(input, deps, signal, resume, options = {}) {
  const { entries } = input;
  const { progress } = deps;
  const hashes = new Map(resume?.hashes ?? []);
  const done = new Map(resume?.done ?? []);
  const sizes = new Map(resume?.sizes ?? []);
  let sessionId = resume?.uploadSessionId ?? null;
  const sizeOf = (entry) => sizes.get(entry.path) ?? done.get(entry.path)?.size ?? entry.size;
  const snapshotResume = () => ({
    uploadSessionId: sessionId,
    hashes: new Map(hashes),
    done: new Map(done),
    sizes: new Map(sizes),
    sniffer
  });
  const checkItem = (entry) => ({
    filename: entry.path,
    hash: hashes.get(entry.path),
    size: sizeOf(entry),
    contentType: UPLOAD_CONTENT_TYPE
  });
  const payload = (entry, location) => ({
    filename: entry.path,
    hash: hashes.get(entry.path),
    size: sizeOf(entry),
    required: true,
    ...location
  });
  let totalBytes = 0;
  let readDone = 0;
  const toHash = [];
  for (const e of entries) {
    totalBytes += sizeOf(e);
    if (hashes.has(e.path)) readDone += sizeOf(e);
    else toHash.push(e);
  }
  let sniffer = resume ? resume.sniffer ?? null : (deps.sniffer ?? createPrereqSniffer)();
  const reading = /* @__PURE__ */ new Map();
  const publishRead = () => {
    let inFlight = 0;
    for (const bytes of reading.values()) inFlight += bytes;
    progress.update({ totalBytes, readBytes: readDone + inFlight });
  };
  progress.update({
    step: "reading",
    totalFiles: entries.length,
    totalBytes,
    readBytes: readDone,
    alreadyUploadedFiles: 0,
    alreadyUploadedBytes: 0,
    uploadedBytes: 0,
    active: [],
    failed: []
  });
  progress.flush();
  await mapWithConcurrency(
    toHash,
    Math.max(1, deps.hashConcurrency),
    async (entry) => {
      let size;
      try {
        const blob = await entry.open();
        if (entry.size > 0 && blob.size !== entry.size) throw new Error(t("it changed while it was being read"));
        if (blob.size > MAX_BUILD_FILE_BYTES) {
          throw new Error(t("it is larger than 5 GB, the limit for a single file"));
        }
        size = blob.size;
        totalBytes += size - entry.size;
        sizes.set(entry.path, size);
        if (sniffer) {
          try {
            await sniffer.sniffFile(entry.path, blob);
          } catch (e) {
            sniffer = null;
            console.warn("prerequisite sniffing failed", e);
          }
        }
        const hash = await deps.hash(
          blob,
          (bytes) => {
            reading.set(entry.path, bytes);
            publishRead();
          },
          signal
        );
        hashes.set(entry.path, hash);
      } catch (err) {
        if (isAbortError(err) || err instanceof ArchiveError) throw err;
        throw new UploadError(
          t("Couldn’t read {file}: {reason}", { file: entry.path, reason: err instanceof Error ? err.message : String(err) }),
          snapshotResume()
        );
      } finally {
        reading.delete(entry.path);
      }
      readDone += size;
      publishRead();
    },
    signal
  );
  deps.onHashed?.(new Map(hashes), new Map(sizes));
  let alreadyUploadedFiles = 0;
  let alreadyUploadedBytes = 0;
  let uploadedBytes = 0;
  for (const e of entries) {
    const p = done.get(e.path);
    if (!p) continue;
    if (p.s3Key) {
      alreadyUploadedFiles++;
      alreadyUploadedBytes += sizeOf(e);
    } else {
      uploadedBytes += sizeOf(e);
    }
  }
  const active = /* @__PURE__ */ new Map();
  const failed = /* @__PURE__ */ new Map();
  let failedList = [];
  const setFailed = (path, fp) => {
    if (fp) failed.set(path, fp);
    else if (!failed.delete(path)) return;
    failedList = [...failed.values()];
  };
  let overallHigh = 0;
  const publishUpload = () => {
    let inFlight = 0;
    const activeList = [];
    for (const a of active.values()) {
      inFlight += a.loaded;
      activeList.push({ ...a });
    }
    overallHigh = Math.max(overallHigh, alreadyUploadedBytes + uploadedBytes + inFlight);
    progress.update({
      alreadyUploadedFiles,
      alreadyUploadedBytes,
      uploadedBytes: overallHigh - alreadyUploadedBytes,
      active: activeList,
      failed: failedList
    });
  };
  const markAlreadyUploaded = (entry, s3Key) => {
    alreadyUploadedFiles++;
    alreadyUploadedBytes += sizeOf(entry);
    done.set(entry.path, payload(entry, { s3Key }));
  };
  const sessionExpired = () => {
    sessionId = null;
    for (const [path, p] of done) if (p.tmpKey) done.delete(path);
    return new UploadError(t("The upload session expired. Press “Try again” to upload the remaining files."), snapshotResume());
  };
  const requestCheck = async (request) => {
    try {
      const response = await deps.api.checkFiles(
        { ...sessionId ? { uploadSessionId: sessionId } : {}, ...request },
        signal
      );
      sessionId = response.uploadSessionId;
      return response;
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (deps.errorCode(err) === "UPLOAD_SESSION_INVALID") throw sessionExpired();
      throw new UploadError(deps.describeError(err, t("Couldn’t check the files with the server")), snapshotResume(), err);
    }
  };
  const uploadOne = async (entry, first) => {
    let current = first;
    const size = sizeOf(entry);
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw abortError();
      const fp = { path: entry.path, size, loaded: 0 };
      setFailed(entry.path, null);
      active.set(entry.path, fp);
      publishUpload();
      try {
        if (!current.uploadUrl || !current.tmpKey || !current.checksumSha256B64) {
          throw new UploadHttpError(null, t("The server did not return an upload URL"));
        }
        const blob = await entry.open();
        if (blob.size !== size) throw new Error(t("it changed after it was read"));
        await deps.api.put(
          current.uploadUrl,
          blob,
          current.checksumSha256B64,
          (loaded) => {
            fp.loaded = Math.min(loaded, size);
            publishUpload();
          },
          signal
        );
        active.delete(entry.path);
        uploadedBytes += size;
        done.set(entry.path, payload(entry, { tmpKey: current.tmpKey }));
        publishUpload();
        return;
      } catch (err) {
        active.delete(entry.path);
        if (isAbortError(err) || err instanceof ArchiveError) throw err;
        if (attempt >= UPLOAD_RETRIES) {
          setFailed(entry.path, { ...fp, loaded: 0, error: err instanceof Error ? err.message : String(err) });
          publishUpload();
          return;
        }
        publishUpload();
        await deps.sleep(RETRY_BASE_DELAY_MS * 2 ** attempt, signal);
        if (isExpired(err) && sessionId) {
          try {
            const fresh = await deps.api.checkFiles({ uploadSessionId: sessionId, files: [checkItem(entry)] }, signal);
            const again = fresh.files[0];
            if (again?.exists && again.s3Key) {
              markAlreadyUploaded(entry, again.s3Key);
              publishUpload();
              return;
            }
            if (again) current = again;
          } catch (presignErr) {
            if (isAbortError(presignErr)) throw presignErr;
          }
        }
      }
    }
  };
  const uploadPack = async (files) => {
    const size = files.reduce((sum, f) => sum + sizeOf(f.entry), 0);
    const path = files.length > 1 ? t("{names} and {count} more", { names: files[0].entry.path, count: files.length - 1 }) : files[0].entry.path;
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw abortError();
      const fp = { path, size, loaded: 0 };
      for (const f of files) setFailed(f.entry.path, null);
      active.set(path, fp);
      publishUpload();
      try {
        const offsets = /* @__PURE__ */ new Map();
        const parts = [];
        let bytes = 0;
        for (const { entry } of files) {
          const fileHash = hashes.get(entry.path);
          if (offsets.has(fileHash)) continue;
          const blob = await entry.open();
          if (blob.size !== sizeOf(entry)) throw new Error(t("{file} changed after it was read", { file: entry.path }));
          offsets.set(fileHash, bytes);
          parts.push(blob);
          bytes += blob.size;
        }
        const body = new Blob(parts);
        const pack = await deps.hash(body, () => void 0, signal);
        const url = (await requestCheck({ files: [], packs: [{ hash: pack, size: bytes }] })).packs?.[0];
        if (!url) throw new UploadHttpError(null, t("The server did not return an upload URL"));
        await deps.api.put(
          url.uploadUrl,
          body,
          url.checksumSha256B64,
          (loaded) => {
            fp.loaded = Math.min(loaded, size);
            publishUpload();
          },
          signal
        );
        active.delete(path);
        uploadedBytes += size;
        for (const { entry, result } of files) {
          done.set(entry.path, payload(entry, { tmpKey: result.tmpKey, pack, packOffset: offsets.get(hashes.get(entry.path)) }));
        }
        publishUpload();
        return;
      } catch (err) {
        active.delete(path);
        if (isAbortError(err) || err instanceof ArchiveError) throw err;
        if (err instanceof UploadError && (!sessionId || attempt >= UPLOAD_RETRIES)) throw err;
        if (attempt >= UPLOAD_RETRIES) {
          const error = err instanceof Error ? err.message : String(err);
          for (const { entry } of files) setFailed(entry.path, { path: entry.path, size: sizeOf(entry), loaded: 0, error });
          publishUpload();
          return;
        }
        publishUpload();
        await deps.sleep(RETRY_BASE_DELAY_MS * 2 ** attempt, signal);
      }
    }
  };
  progress.update({ step: "checking" });
  publishUpload();
  progress.flush();
  for (const batch of chunk(entries.filter((e) => !done.has(e.path)), CHECK_CHUNK_SIZE)) {
    if (signal.aborted) throw abortError();
    progress.update({ step: "checking" });
    const response = await requestCheck({ files: batch.map(checkItem) });
    const byPath = new Map(response.files.map((f) => [f.filename, f]));
    const uploads = [];
    for (const entry of batch) {
      const result = byPath.get(entry.path);
      if (!result) throw new UploadError(t("The server did not answer for {file}", { file: entry.path }), snapshotResume());
      if (result.exists && result.s3Key) markAlreadyUploaded(entry, result.s3Key);
      else uploads.push({ entry, result });
    }
    progress.update({ step: "uploading" });
    publishUpload();
    progress.flush();
    const packMax = response.packMaxBytes ?? 0;
    const packable = packMax ? uploads.filter((u) => sizeOf(u.entry) <= Math.min(PACK_FILE_BYTES, packMax)) : [];
    const packed = new Set(packable.length > 1 ? packable : []);
    await mapWithConcurrency(intoPacks([...packed], packMax, sizeOf), UPLOAD_CONCURRENCY, (files) => uploadPack(files), signal);
    const single = uploads.filter((u) => !packed.has(u));
    const isSmall = (u) => sizeOf(u.entry) <= SMALL_FILE_BYTES;
    for (const [group, parallel] of [
      [single.filter(isSmall), SMALL_UPLOAD_CONCURRENCY],
      [single.filter((u) => !isSmall(u)), UPLOAD_CONCURRENCY]
    ]) {
      await mapWithConcurrency(group, parallel, ({ entry, result }) => uploadOne(entry, result), signal);
    }
  }
  if (failed.size > 0) {
    progress.update({ alreadyUploadedFiles, alreadyUploadedBytes, uploadedBytes, active: [], failed: failedList });
    progress.flush();
    return { status: "incomplete", failed: [...failed.values()], resume: snapshotResume() };
  }
  if (!sessionId) throw new UploadError(t("No upload session — start the upload again."), null);
  let detected;
  if (sniffer) {
    try {
      detected = sniffer.finish(entries.map((e) => e.path));
    } catch (e) {
      console.warn("prerequisite sniffing failed", e);
    }
  }
  progress.update({ step: "creating", active: [] });
  progress.flush();
  let created;
  try {
    created = await deps.api.createBuild(
      {
        ...input.baseVersion ? { baseVersion: input.baseVersion } : {},
        ...input.force ? { force: true } : {},
        releaseNotes: input.releaseNotes,
        uploadSessionId: sessionId,
        files: entries.map((e) => done.get(e.path)),
        ...detected ? { detected } : {}
      },
      signal
    );
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (deps.errorCode(err) === "UPLOAD_SESSION_INVALID") throw sessionExpired();
    if (deps.errorCode(err) === "FILE_NOT_OWNED" && !options.fileNotOwnedRetried) {
      for (const [path, p] of done) if (p.s3Key) done.delete(path);
      return runUpload(input, deps, signal, snapshotResume(), { fileNotOwnedRetried: true });
    }
    throw new UploadError(deps.describeError(err, t("Couldn’t create the build")), snapshotResume(), err);
  }
  if (created.identical) {
    progress.update({ step: "processing" });
    progress.flush();
    return { status: "created", buildId: created.id, identical: true, buildNumber: created.buildNumber };
  }
  progress.update({ step: "processing" });
  progress.flush();
  return { status: "created", buildId: created.id };
}

// ../../web/frontend/lib/upload/version.ts
var BASE_VERSION_RE = /^(?=.{1,64}$)v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]{1,64})?$/;

// ../../web/frontend/lib/utils/file-hash.ts
function formatBytes(bytes) {
  if (bytes < 1024) return t("{size} B", { size: bytes });
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < 3) {
    v /= 1024;
    i++;
  }
  const size = num(v, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  return [t("{size} KB", { size }), t("{size} MB", { size }), t("{size} GB", { size }), t("{size} TB", { size })][i];
}

// ../../web/frontend/lib/upload/progress.ts
var EMPTY_PROGRESS = {
  step: null,
  totalFiles: 0,
  totalBytes: 0,
  readBytes: 0,
  alreadyUploadedFiles: 0,
  alreadyUploadedBytes: 0,
  uploadedBytes: 0,
  active: [],
  failed: []
};
var PROGRESS_INTERVAL_MS = 250;
function createProgressStore(opts = {}) {
  const intervalMs = opts.intervalMs ?? PROGRESS_INTERVAL_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((handle) => clearTimeout(handle));
  const listeners = /* @__PURE__ */ new Set();
  let published = EMPTY_PROGRESS;
  let pending = EMPTY_PROGRESS;
  let timer = null;
  const publish = () => {
    timer = null;
    if (published === pending) return;
    published = pending;
    listeners.forEach((listener) => listener());
  };
  const cancelTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  return {
    getSnapshot: () => published,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(patch) {
      pending = { ...pending, ...patch };
      if (timer === null) timer = setTimer(publish, intervalMs);
    },
    flush() {
      cancelTimer();
      publish();
    },
    reset() {
      cancelTimer();
      pending = EMPTY_PROGRESS;
      publish();
    }
  };
}

// src/api.ts
var API_RETRIES = 4;
var API_RETRY_BASE_MS = 1e3;
var RETRY_AFTER_CAP_MS = 3e4;
var API_TIMEOUT_MS = 6e4;
var putTimeoutMs = (bytes) => 12e4 + Math.ceil(bytes / (256 * 1024)) * 1e3;
var USER_AGENT = "omnihorn-upload-build/1";
var CiApiError = class extends Error {
  constructor(status, code, message, limit) {
    super(message);
    this.status = status;
    this.code = code;
    this.limit = limit;
    this.name = "CiApiError";
  }
  status;
  code;
  limit;
};
function withDeadline(signal, ms) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  return {
    signal: AbortSignal.any([signal, controller.signal]),
    timedOut: () => timedOut,
    done: () => clearTimeout(timer)
  };
}
var NEVER = new AbortController().signal;
function backoff(attempt) {
  return API_RETRY_BASE_MS * 2 ** attempt;
}
function retryDelay(res, payload, attempt) {
  const header = Number(res.headers.get("retry-after"));
  const body = Number(payload?.retryAfterSeconds);
  const seconds = Number.isFinite(header) && header > 0 ? header : body;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1e3, RETRY_AFTER_CAP_MS) : backoff(attempt);
}
function networkReason(err) {
  const code = err?.cause?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.message : String(err);
}
function toApiError(status, payload) {
  const p = payload && typeof payload === "object" ? payload : {};
  const code = typeof p.code === "string" ? p.code : void 0;
  const serverMessage = Array.isArray(p.message) ? p.message.join(", ") : typeof p.message === "string" ? p.message : "";
  if (status === 401) {
    return new CiApiError(
      401,
      code ?? "INVALID_API_KEY",
      "The API key was refused (missing, unknown or revoked). Check the OMNIHORN_API_KEY secret; if the key was revoked, create a new one on the app’s CI/CD tab."
    );
  }
  if (status === 403 && serverMessage === "workspace_suspended") {
    return new CiApiError(403, "workspace_suspended", "This Omnihorn workspace is suspended. Contact Omnihorn support.");
  }
  const text = serverMessage || `HTTP ${status}`;
  return new CiApiError(status, code, code ? `${text} (${code})` : text, typeof p.limit === "string" ? p.limit : void 0);
}
function putFailureMessage(status, detail) {
  const withDetail = (text, inner) => inner ? `${text} (${inner})` : text;
  if (status === 403) return withDetail("The upload link expired", detail);
  if (status >= 500) return withDetail(`The storage server answered ${status}`, detail);
  return withDetail("The storage server refused the upload", detail ? `${status}: ${detail}` : String(status));
}
function createCiClient(opts) {
  const { request, put } = createTransport(opts);
  return {
    whoami: (signal) => request("GET", "/ci/v1/whoami", void 0, signal),
    checkFiles: (req, signal) => request("POST", "/ci/v1/builds/check-files", req, signal),
    createBuild: (body, signal) => request("POST", "/ci/v1/builds", body, signal),
    getBuild: (id, signal) => request("GET", `/ci/v1/builds/${encodeURIComponent(id)}`, void 0, signal),
    put
  };
}
function createTransport(opts) {
  const base = opts.apiUrl.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? sleepWithSignal;
  const retries = opts.retries ?? API_RETRIES;
  const apiTimeout = opts.apiTimeoutMs ?? API_TIMEOUT_MS;
  const putTimeout = opts.putTimeoutMs ?? putTimeoutMs;
  async function request(method, path, body, signal = NEVER) {
    for (let attempt = 0; ; attempt++) {
      const deadline = withDeadline(signal, apiTimeout);
      let res;
      let payload;
      try {
        res = await doFetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${opts.apiKey}`,
            Accept: "application/json",
            "User-Agent": USER_AGENT,
            ...body === void 0 ? {} : { "Content-Type": "application/json" }
          },
          body: body === void 0 ? void 0 : JSON.stringify(body),
          // The API never redirects; following one could hand the key to another host.
          redirect: "error",
          signal: deadline.signal
        });
        payload = res.ok ? await res.json() : await res.json().catch(() => null);
      } catch (err) {
        if (signal.aborted || isAbortError(err) && !deadline.timedOut()) throw err;
        const reason = deadline.timedOut() ? `no answer within ${Math.round(apiTimeout / 1e3)} s` : networkReason(err);
        if (attempt >= retries) throw new CiApiError(null, void 0, `Could not reach ${base}: ${reason}`);
        await sleep(backoff(attempt), signal);
        continue;
      } finally {
        deadline.done();
      }
      if (res.ok) return payload;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(retryDelay(res, payload, attempt), signal);
        continue;
      }
      throw toApiError(res.status, payload);
    }
  }
  async function put(url, blob, checksum, onProgress, signal) {
    const deadline = withDeadline(signal, putTimeout(blob.size));
    let res;
    try {
      res = await doFetch(url, {
        method: "PUT",
        body: blob,
        headers: { "Content-Type": UPLOAD_CONTENT_TYPE, "x-amz-checksum-sha256": checksum },
        signal: deadline.signal
      });
    } catch (err) {
      if (signal.aborted || isAbortError(err) && !deadline.timedOut()) throw err;
      throw new UploadHttpError(null, deadline.timedOut() ? "The storage server did not answer in time" : "Could not reach the storage server");
    } finally {
      deadline.done();
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const detail = /<Message>([^<]*)<\/Message>/.exec(text)?.[1];
      throw new UploadHttpError(res.status, putFailureMessage(res.status, detail));
    }
    onProgress(blob.size);
  }
  return { request, put };
}

// src/files.ts
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");
var IGNORED_DIRECTORIES = /* @__PURE__ */ new Set([".git"]);
async function walkDirectory(root, open = (p) => (0, import_node_fs.openAsBlob)(p)) {
  const rootStat = await (0, import_promises.lstat)(root).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) throw new Error(`"${root}" is not a directory`);
  const out = [];
  async function visit(dir) {
    const items = await (0, import_promises.readdir)(dir, { withFileTypes: true });
    items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const item of items) {
      const absolute = (0, import_node_path.join)(dir, item.name);
      const path = (0, import_node_path.relative)(root, absolute).split(import_node_path.sep).join("/");
      if (item.isSymbolicLink()) {
        out.push({ path, size: 0, kind: "symlink", open: () => Promise.reject(new Error("symbolic links are not uploaded")) });
      } else if (item.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(item.name)) await visit(absolute);
      } else if (item.isFile()) {
        const { size } = await (0, import_promises.lstat)(absolute);
        out.push({ path, size, kind: "file", open: () => open(absolute) });
      }
    }
  }
  await visit(root);
  return out;
}

// src/github.ts
var import_node_fs2 = require("node:fs");
var SOURCE_REF_MAX = 200;
var COMMIT_MESSAGE_MAX = 500;
var ACTOR_MAX = 100;
var RUN_URL_MAX = 500;
var RUN_NUMBER_MAX = 20;
var RUN_NUMBER_PATTERN = /^[A-Za-z0-9._-]+$/;
function clip(value, max) {
  const points = Array.from(value);
  return points.length <= max ? value : `${points.slice(0, max - 1).join("")}…`;
}
function cleanSource(raw) {
  const warnings = [];
  const source = { provider: raw.provider };
  for (const field of ["branch", "tag"]) {
    const value = raw[field]?.trim();
    if (!value) continue;
    if (value.length > SOURCE_REF_MAX) {
      warnings.push(`The ${field} name is longer than ${SOURCE_REF_MAX} characters, so it is not sent with the build.`);
    } else {
      source[field] = value;
    }
  }
  if (source.tag) delete source.branch;
  const commit = raw.commit?.trim().toLowerCase();
  if (commit) {
    if (/^[0-9a-f]{7,64}$/.test(commit)) source.commit = commit;
    else warnings.push(`"${clip(raw.commit.trim(), 80)}" is not a commit SHA, so it is not sent with the build.`);
  }
  const message = raw.commitMessage?.trim();
  if (message) source.commitMessage = clip(message, COMMIT_MESSAGE_MAX);
  const actor = raw.actor?.trim();
  if (actor) source.actor = clip(actor, ACTOR_MAX);
  const runUrl = raw.runUrl?.trim();
  if (runUrl) {
    if (/^https?:\/\//.test(runUrl) && runUrl.length <= RUN_URL_MAX) source.runUrl = runUrl;
    else warnings.push(`The CI run URL is not an http(s) URL of at most ${RUN_URL_MAX} characters, so it is not sent.`);
  }
  const runNumber = raw.runNumber?.trim();
  if (runNumber) {
    if (runNumber.length <= RUN_NUMBER_MAX && RUN_NUMBER_PATTERN.test(runNumber)) source.runNumber = runNumber;
    else warnings.push(`The CI run number must be at most ${RUN_NUMBER_MAX} letters, digits, dots or hyphens, so it is not sent.`);
  }
  return { source, warnings };
}
function githubRunNumber(env) {
  const run = env.GITHUB_RUN_NUMBER?.trim();
  if (!run) return void 0;
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  return Number.isInteger(attempt) && attempt > 1 ? `${run}.${attempt}` : run;
}
var str = (v) => typeof v === "string" ? v : void 0;
function readGithubContext(env, event) {
  const ev = event && typeof event === "object" ? event : {};
  const isPullRequest = env.GITHUB_EVENT_NAME === "pull_request" || env.GITHUB_EVENT_NAME === "pull_request_target";
  const pr = isPullRequest ? ev.pull_request : void 0;
  const isTag = env.GITHUB_REF_TYPE === "tag";
  const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : void 0;
  const headRepo = str(pr?.head?.repo?.full_name);
  const baseRepo = str(pr?.base?.repo?.full_name);
  const isForkPullRequest = !!pr && (pr.head?.repo?.fork === true || !!headRepo && !!baseRepo && headRepo !== baseRepo);
  const { source, warnings } = cleanSource({
    provider: "github",
    tag: isTag ? env.GITHUB_REF_NAME : void 0,
    branch: isTag ? void 0 : (isPullRequest ? env.GITHUB_HEAD_REF : env.GITHUB_REF_NAME) || void 0,
    commit: str(pr?.head?.sha) ?? env.GITHUB_SHA,
    commitMessage: isPullRequest ? str(pr?.title) : str(ev.head_commit?.message),
    actor: env.GITHUB_ACTOR,
    runUrl,
    runNumber: githubRunNumber(env)
  });
  if (isForkPullRequest && source.branch) {
    delete source.branch;
    warnings.push(
      "This pull request comes from a fork, so its branch name is not trusted and is not sent — no branch channel will follow it. Use the `channel` input to target a channel explicitly."
    );
  }
  return { source, warnings, isPullRequest, isForkPullRequest, isPullRequestEvent: env.GITHUB_EVENT_NAME === "pull_request" };
}
function readEventFile(path, read = (p) => (0, import_node_fs2.readFileSync)(p, "utf8")) {
  if (!path) return {};
  try {
    return JSON.parse(read(path));
  } catch {
    return {};
  }
}
function decideOnApiKey(apiKey, ctx) {
  if (apiKey) return { kind: "upload" };
  if (ctx.isForkPullRequest || ctx.isPullRequestEvent) {
    return {
      kind: "skip",
      notice: "This pull request has no access to repository secrets (a fork, Dependabot, or a restricted token) — no build was uploaded."
    };
  }
  return {
    kind: "fail",
    message: "api-key is empty. Create a key on the app’s CI/CD tab in Omnihorn, store it as the repository secret OMNIHORN_API_KEY and pass it as api-key: ${{ secrets.OMNIHORN_API_KEY }}."
  };
}
function escapeCommandData(s) {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function workflowCommand(kind, message) {
  return `::${kind}::${escapeCommandData(message)}`;
}

// src/hash.ts
var import_node_crypto = require("node:crypto");
async function hashBlob(blob, onBytes, signal) {
  const hash = (0, import_node_crypto.createHash)("sha256");
  const reader = blob.stream().getReader();
  let read = 0;
  try {
    for (; ; ) {
      if (signal.aborted) {
        await reader.cancel().catch(() => void 0);
        throw abortError();
      }
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      read += value.byteLength;
      onBytes(read);
    }
  } finally {
    reader.releaseLock();
  }
  return hash.digest("hex");
}

// src/inputs.ts
var DEFAULT_API_URL = "https://api.omnihorn.com";
var CHANNEL_MAX = 100;
var RELEASE_NOTES_MAX = 1e4;
var CHANNEL_PATTERN = /^[a-z0-9-]+$/;
var InputError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
};
function actionInput(env, name) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}
function parseBoolean(value, name, fallback) {
  if (value === "") return fallback;
  const v = value.toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  throw new InputError(`${name} must be true or false, got "${value}"`);
}
function checked(o) {
  if (!o.path) throw new InputError("path is required: the folder whose files make up the build, e.g. ./dist");
  if (o.version && !BASE_VERSION_RE.test(o.version)) {
    throw new InputError(`version must be numbers like 1.4.0 or 2.1, optionally with -beta.1 (max 64 characters, no +), got "${o.version}"`);
  }
  if (o.channel && !CHANNEL_PATTERN.test(o.channel)) {
    throw new InputError(`channel must be a channel name (lowercase letters, numbers and hyphens), got "${o.channel}"`);
  }
  if (o.channel && o.channel.length > CHANNEL_MAX) throw new InputError(`channel must be at most ${CHANNEL_MAX} characters`);
  if (o.releaseNotes.length > RELEASE_NOTES_MAX) {
    throw new InputError(`release-notes must be at most ${RELEASE_NOTES_MAX} characters, got ${o.releaseNotes.length}`);
  }
  if (!/^https?:\/\//.test(o.apiUrl)) throw new InputError(`api-url must be an http(s) URL, got "${o.apiUrl}"`);
  return o;
}
function readActionInputs(env) {
  const input = (name) => actionInput(env, name);
  return checked({
    apiUrl: (input("api-url") || DEFAULT_API_URL).replace(/\/+$/, ""),
    apiKey: input("api-key"),
    path: input("path"),
    version: input("version") || void 0,
    releaseNotes: input("release-notes"),
    channel: input("channel") || void 0,
    createBranchChannel: parseBoolean(input("create-branch-channel"), "create-branch-channel", void 0),
    wait: parseBoolean(input("wait"), "wait", true),
    force: parseBoolean(input("force"), "force", false)
  });
}
var CLI_USAGE = `Usage: node dist/cli.js --path <folder> [options]

Uploads a build to Omnihorn. The API key is read from the OMNIHORN_API_KEY
environment variable (never from a flag, so it stays out of process lists).

  --path <folder>              the folder whose files make up the build (required)
  --version <1.2.3>            your version (1-4 numbers, optional -beta.1); omitted -> the latest build's is reused
  --release-notes <text>
  --channel <name>             also assign the build to this existing channel
  --create-branch-channel      create a channel for a branch nobody follows (default: the app's setting)
  --no-create-branch-channel   never create a channel for a new branch
  --no-wait                    do not wait until the build is active
  --force                      upload a new build even if the files equal the latest active build
  --api-url <url>              default: $OMNIHORN_API_URL or ${DEFAULT_API_URL}
  --provider <github|gitlab|other>
  --branch <name>  --tag <name>  --commit <sha>  --commit-message <text>
  --run-number <n>             the CI run/pipeline number shown as "Run #n" (max 20 characters)
  --help

On GitLab CI (GITLAB_CI=true) the branch, tag, commit, title, user, pipeline
URL and pipeline number are read from the predefined CI_* variables unless given as flags.`;

// src/report.ts
var import_node_crypto2 = require("node:crypto");
function buildLabel(b) {
  const [base, meta] = b.version.split("+");
  const n = b.buildNumber ?? (meta?.startsWith("build.") ? Number(meta.slice(6)) : void 0);
  const shown = b.baseVersion ?? base;
  return n !== void 0 && Number.isFinite(n) ? `${shown} · #${n}` : shown;
}
var CHANNEL_NOTES = {
  plan_limit: "No branch channel was created: the plan’s channel limit is reached. Upgrade, delete a channel, or make an existing channel follow this branch.",
  live_installer_cap: "A following channel kept its build: assigning this one would put more installer designs live than the plan allows.",
  channel_not_found: "The channel named in the `channel` input does not exist in this app.",
  name_conflict: "No branch channel was created: its name is already taken.",
  hook_failed: "Channels were not updated because of a server error. Assign the build on the dashboard."
};
var REASONS = {
  already_current: "already on this build",
  newer_build: "a newer build is already there",
  live_installer_cap: "the plan’s live installer limit",
  channel_deleted: "the channel was deleted",
  build_deleted: "the build was deleted before it reached the channel",
  approval_requested: "the release waits for approval in the dashboard",
  push_not_allowed: "pushes do not release on this channel: release the build with Make a release in the dashboard",
  engine_update_required: "a critical Omnihorn engine update was released and engine updates are paused on this channel — turn them on in the dashboard"
};
var FAILURE_HINTS = {
  FILE_RECLAIMED: "A file this build reused from an earlier upload was removed from storage — run the job again to upload it."
};
function failureText(reason) {
  const hint = FAILURE_HINTS[reason.split(":", 1)[0].trim()];
  return hint ? `${reason}. ${hint}` : reason;
}
function statusText(r, joiner) {
  return r.deleted ? `${r.status}${joiner}deleted` : r.status;
}
function channelNoteText(note) {
  if (!note) return null;
  return CHANNEL_NOTES[note] ?? `Channel note: ${note}`;
}
function channelLine(o) {
  const reason = o.reason ? REASONS[o.reason] ?? o.reason : null;
  if (o.action === "created") {
    return reason ? `created channel "${o.name}" (not assigned: ${reason})` : `created channel "${o.name}" and assigned the build`;
  }
  if (o.action === "assigned") return `assigned to channel "${o.name}"`;
  return `channel "${o.name}" unchanged${reason ? ` (${reason})` : ""}`;
}
function exitCodeOf(r) {
  return r.status === "failed" || r.deleted || r.channelNote === "channel_not_found" ? 1 : 0;
}
function outputsOf(r) {
  return { "build-id": r.buildId, version: r.version, status: r.status, channels: JSON.stringify(r.channels) };
}
function formatOutputs(outputs, delimiter = `OMNIHORN_EOF_${(0, import_node_crypto2.randomBytes)(8).toString("hex")}`) {
  return Object.entries(outputs).map(([name, value]) => `${name}<<${delimiter}
${value}
${delimiter}
`).join("");
}
var cell = (s) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
function channelLines(r) {
  if (r.deleted) return ["none (the build was deleted)"];
  if (!r.waited) return ["not waited for (`wait: false`) — see the Builds tab in Omnihorn"];
  if (r.status !== "active") return ["none (the build is not active)"];
  if (!r.channelsSettled) return ["not settled yet — see the Channels tab in Omnihorn"];
  if (r.channels.length === 0) return ["none"];
  return r.channels.map(channelLine);
}
function summaryMarkdown(r) {
  const rows = [
    ["App", cell(r.appName)],
    ["Status", r.status === "failed" && r.failureReason ? `failed — ${cell(failureText(r.failureReason))}` : statusText(r, " — ")]
  ];
  if (r.source?.tag) rows.push(["Tag", `\`${cell(r.source.tag)}\``]);
  if (r.source?.branch) rows.push(["Branch", `\`${cell(r.source.branch)}\``]);
  if (r.source?.commit) rows.push(["Commit", `\`${r.source.commit.slice(0, 7)}\``]);
  rows.push(["Files", `${r.fileCount} (${formatBytes(r.totalBytes)}) — ${r.alreadyUploadedFiles} already uploaded`]);
  const lines = [
    `### Omnihorn build ${buildLabel(r)}`,
    "",
    "| | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "**Channels**",
    "",
    ...channelLines(r).map((l) => `- ${cell(l)}`)
  ];
  const note = channelNoteText(r.channelNote);
  if (note) lines.push("", `> ${note}`);
  return `${lines.join("\n")}
`;
}

// src/upload.ts
var HASH_CONCURRENCY = 4;
var POLL_INTERVAL_MS = 5e3;
var WAIT_TIMEOUT_MS = 15 * 6e4;
var SETTLE_TIMEOUT_MS = 6e4;
var PROGRESS_LOG_INTERVAL_MS = 5e3;
var UploadFailure = class extends Error {
  constructor(message) {
    super(message);
    this.name = "UploadFailure";
  }
};
function progressLine(s) {
  switch (s.step) {
    case "reading":
      return `Hashing: ${formatBytes(s.readBytes)} of ${formatBytes(s.totalBytes)}`;
    case "checking":
    case "uploading":
      return `Uploading: ${formatBytes(s.alreadyUploadedBytes + s.uploadedBytes)} of ${formatBytes(s.totalBytes)} (${s.alreadyUploadedFiles} of ${s.totalFiles} files already uploaded)`;
    case "creating":
      return "Creating the build…";
    default:
      return null;
  }
}
function uploadApi(client, options) {
  return {
    checkFiles: (request, signal) => client.checkFiles(request, signal),
    put: (url, blob, checksum, onProgress, signal) => client.put(url, blob, checksum, onProgress, signal),
    createBuild: (payload, signal) => client.createBuild(
      {
        ...payload,
        ...options.source ? { source: options.source } : {},
        options: {
          // Sent only when asked: absent = the app's "Create a channel per branch".
          ...options.createBranchChannel !== void 0 ? { createBranchChannel: options.createBranchChannel } : {},
          ...options.channel ? { channel: options.channel } : {}
        }
      },
      signal
    )
  };
}
var PLATFORM_MAX_BUILD_FILES = 1e5;
async function upload(options, rt) {
  const me = await rt.client.whoami(rt.signal);
  rt.log(`Uploading to "${me.app.name}" with the key "${me.key.name}" (nk_${me.key.prefix}…)`);
  const raw = await rt.walk(options.path);
  const { entries, notes, problems } = normalizeEntries(raw, { stripCommonRoot: false, maxFiles: PLATFORM_MAX_BUILD_FILES });
  for (const note of notes) rt.log(note);
  if (problems.length > 0) {
    throw new UploadFailure(["The build folder cannot be uploaded:", ...describeProblems(problems)].join("\n"));
  }
  const progress = createProgressStore({ intervalMs: rt.progressIntervalMs ?? PROGRESS_LOG_INTERVAL_MS });
  let lastLine = "";
  const unsubscribe = progress.subscribe(() => {
    const line = progressLine(progress.getSnapshot());
    if (line && line !== lastLine) {
      lastLine = line;
      rt.log(line);
    }
  });
  const deps = {
    api: uploadApi(rt.client, options),
    hash: rt.hash,
    hashConcurrency: HASH_CONCURRENCY,
    sleep: rt.sleep,
    progress,
    describeError: (err, fallback) => err instanceof Error && err.message ? err.message : fallback,
    errorCode: (err) => err instanceof CiApiError ? err.code : void 0
  };
  const input = {
    entries,
    releaseNotes: options.releaseNotes,
    ...options.version ? { baseVersion: options.version } : {},
    ...options.force ? { force: true } : {}
  };
  let result;
  try {
    result = await runUpload(input, deps, rt.signal);
    if (result.status === "incomplete") {
      rt.log(`${result.failed.length} file(s) failed after 3 retries — trying them once more`);
      result = await runUpload(input, deps, rt.signal, result.resume);
    }
  } catch (err) {
    if (err instanceof UploadError) throw new UploadFailure(err.message);
    throw err;
  } finally {
    progress.flush();
    unsubscribe();
  }
  if (result.status === "incomplete") {
    throw new UploadFailure(
      [
        `${result.failed.length} file(s) could not be uploaded:`,
        ...result.failed.map((f) => `  ${f.path}: ${f.error ?? "unknown error"}`)
      ].join("\n")
    );
  }
  const snapshot = progress.getSnapshot();
  let build = await rt.client.getBuild(result.buildId, rt.signal);
  if (result.identical) {
    rt.log(`Identical to build ${buildLabel(build)} — nothing uploaded (use force to upload anyway)`);
  } else {
    rt.log(`Build ${buildLabel(build)} created (${build.id})`);
    if (options.wait) build = await waitForBuild(rt, build);
  }
  return {
    appName: me.app.name,
    buildId: build.id,
    version: build.version,
    baseVersion: build.baseVersion,
    buildNumber: build.buildNumber,
    status: build.status,
    failureReason: build.failureReason,
    fileCount: snapshot.totalFiles,
    totalBytes: snapshot.totalBytes,
    alreadyUploadedFiles: snapshot.alreadyUploadedFiles,
    ...options.source ? { source: options.source } : {},
    channels: build.channels,
    ...build.channelNote ? { channelNote: build.channelNote } : {},
    waited: options.wait,
    ...result.identical ? { identical: true } : {},
    channelsSettled: build.channelsSettled,
    ...build.deletedAt ? { deleted: true } : {}
  };
}
async function waitForBuild(rt, first) {
  const poll = rt.pollIntervalMs ?? POLL_INTERVAL_MS;
  const timeout = rt.waitTimeoutMs ?? WAIT_TIMEOUT_MS;
  const deadline = rt.now() + timeout;
  let build = first;
  if (build.status === "processing") rt.log("Waiting for the build to be verified and signed…");
  while (build.status === "processing" && !build.deletedAt) {
    if (rt.now() >= deadline) {
      throw new UploadFailure(
        `Build ${buildLabel(build)} is still processing after ${Math.round(timeout / 6e4)} minutes. It may still finish — see the Builds tab in Omnihorn.`
      );
    }
    await rt.sleep(poll, rt.signal);
    build = await rt.client.getBuild(build.id, rt.signal);
  }
  const settleBy = rt.now() + (rt.settleTimeoutMs ?? SETTLE_TIMEOUT_MS);
  while (build.status === "active" && !build.channelsSettled && !build.deletedAt && rt.now() < settleBy) {
    await rt.sleep(Math.min(poll, 2e3), rt.signal);
    build = await rt.client.getBuild(build.id, rt.signal);
  }
  if (build.deletedAt) rt.log(`Build ${buildLabel(build)} was deleted (${build.deletedAt}) — it will not be served. See the Builds tab in Omnihorn.`);
  return build;
}

// src/action.ts
var messageOf = (err) => err instanceof Error ? err.message : String(err);
async function runAction(env, io = { log: (line) => console.log(line) }, readEvent = readEventFile) {
  const say = (kind, message) => io.log(workflowCommand(kind, message));
  let inputs;
  try {
    inputs = readActionInputs(env);
  } catch (err) {
    say("error", messageOf(err));
    return 1;
  }
  const ctx = readGithubContext(env, readEvent(env.GITHUB_EVENT_PATH));
  const decision = decideOnApiKey(inputs.apiKey, ctx);
  if (decision.kind === "skip") {
    say("notice", decision.notice);
    return 0;
  }
  if (decision.kind === "fail") {
    say("error", decision.message);
    return 1;
  }
  for (const warning of ctx.warnings) say("warning", warning);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    const report = await upload(
      { ...inputs, source: ctx.source },
      {
        client: createCiClient({ apiUrl: inputs.apiUrl, apiKey: inputs.apiKey }),
        walk: (root) => walkDirectory(root),
        hash: hashBlob,
        log: io.log,
        sleep: sleepWithSignal,
        now: () => Date.now(),
        signal: controller.signal
      }
    );
    if (env.GITHUB_OUTPUT) (0, import_node_fs3.appendFileSync)(env.GITHUB_OUTPUT, formatOutputs(outputsOf(report)));
    if (env.GITHUB_STEP_SUMMARY) (0, import_node_fs3.appendFileSync)(env.GITHUB_STEP_SUMMARY, summaryMarkdown(report));
    const note = channelNoteText(report.channelNote);
    if (note) say("warning", note);
    if (report.status === "failed") say("error", `Build ${buildLabel(report)} failed: ${report.failureReason ?? "unknown reason"}`);
    else io.log(`Build ${buildLabel(report)} is ${report.status}.`);
    return exitCodeOf(report);
  } catch (err) {
    say("error", messageOf(err));
    return 1;
  }
}

// src/index.ts
void runAction(process.env).then((code) => {
  process.exitCode = code;
});
