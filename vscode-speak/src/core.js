const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE_EXT_PATTERN = (
  'md|markdown|txt|json|jsonl|ya?ml|toml|py|js|mjs|cjs|jsx|tsx?|css|html?|sh|zsh|sql|csv|' +
  'pdf|docx|png|jpe?g|svg|wav|mp3|zip|plist|code-workspace'
);
const FILE_EXT_RE = new RegExp(`\\.(?:${FILE_EXT_PATTERN})$`, 'i');
const PATH_WITH_EXT_RE = new RegExp(`\\.(?:${FILE_EXT_PATTERN})(?::\\d+(?:-\\d+)?)?$`, 'i');
const INLINE_FILENAME_RE = new RegExp(
  `(?<![\\w/.])(?!(?:Node|Next|Vue|Three)\\.js\\b)[\\w.-]*\\w\\.(?:${FILE_EXT_PATTERN})\\b(?::\\d+(?:-\\d+)?)?`,
  'gi'
);

function resolveSpeakBin(options = {}) {
  if (options.binaryPath && typeof options.binaryPath === 'string' && options.binaryPath.trim()) {
    const custom = options.binaryPath.trim().replace(/^~(?=$|\/)/, options.homeDir || os.homedir());
    if (fs.existsSync(custom)) return custom;
  }
  const home = options.homeDir || os.homedir();
  const repoCandidate = path.resolve(__dirname, '..', '..', 'speak');
  const candidates = [
    path.join(home, '.local', 'bin', 'speak'),
    '/opt/homebrew/bin/speak',
    '/usr/local/bin/speak',
    repoCandidate,
    path.join(home, 'Projects', 'speak', 'speak')
  ];
  for (const binPath of candidates) {
    try {
      if (fs.existsSync(binPath)) return binPath;
    } catch {
      // continue checking candidates
    }
  }
  return null;
}

function hasCatalogFiles(dirPath) {
  if (!dirPath) return false;
  return (
    fs.existsSync(path.join(dirPath, 'engines.yaml')) ||
    fs.existsSync(path.join(dirPath, 'voices.yaml'))
  );
}

function resolveSpeakRoot(options = {}) {
  if (options.speakRoot && hasCatalogFiles(options.speakRoot)) {
    return options.speakRoot;
  }
  const repoRoot = path.resolve(__dirname, '..', '..');
  if (hasCatalogFiles(repoRoot)) {
    return repoRoot;
  }
  const binPath = resolveSpeakBin(options);
  if (binPath) {
    try {
      const real = fs.realpathSync(binPath);
      const dir = path.dirname(real);
      if (hasCatalogFiles(dir)) {
        return dir;
      }
    } catch {
      // fall through
    }
  }
  const home = options.homeDir || os.homedir();
  const direct = path.join(home, 'Projects', 'speak');
  if (hasCatalogFiles(direct)) {
    return direct;
  }
  return null;
}

function readSpeakConfig(options = {}) {
  const home = options.homeDir || os.homedir();
  const configPath = options.configPath || path.join(home, '.config', 'speak', 'config');
  const config = {
    engine: 'kokoro',
    persona: null,
    voice: null,
    perEngineVoices: {},
    ttsUrl: null,
    kokoroUrl: null,
    waitForKey: true
  };
  if (!fs.existsSync(configPath)) return config;
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (key === 'engine' && val) config.engine = val;
      else if (key === 'voice' && val) {
        config.voice = val;
        if (!config.persona) config.persona = val;
      } else if (key === 'persona' && val) {
        config.persona = val;
        if (!config.voice) config.voice = val;
      } else if (key.startsWith('voice.') && val) {
        config.perEngineVoices[key.slice('voice.'.length)] = val;
      } else if (key === 'tts_url') {
        config.ttsUrl = val || null;
        if (!config.kokoroUrl) config.kokoroUrl = val || null;
      } else if (key === 'kokoro_url') {
        config.kokoroUrl = val || null;
        if (!config.ttsUrl) config.ttsUrl = val || null;
      } else if (key === 'wait_for_key' && val) {
        config.waitForKey = ['true', 'yes', 'on', '1'].includes(val.toLowerCase());
      }
    }
  } catch {
    // keep defaults
  }
  return config;
}

function readUserVoices(options = {}) {
  const home = options.homeDir || os.homedir();
  const uvPath = options.userVoicesPath || path.join(home, '.config', 'speak', 'user_voices.json');
  const empty = { favorites: {}, custom_voices: {} };
  if (!fs.existsSync(uvPath)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(uvPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      favorites: parsed.favorites && typeof parsed.favorites === 'object' ? parsed.favorites : {},
      custom_voices: parsed.custom_voices && typeof parsed.custom_voices === 'object' ? parsed.custom_voices : {}
    };
  } catch {
    return empty;
  }
}

function toggleUserFavoriteVoice(engine, voiceId, options = {}) {
  const home = options.homeDir || os.homedir();
  const uvPath = options.userVoicesPath || path.join(home, '.config', 'speak', 'user_voices.json');
  const data = readUserVoices(options);
  const current = Array.isArray(data.favorites[engine]) ? [...data.favorites[engine]] : [];
  const idx = current.findIndex((x) => String(x).toLowerCase() === String(voiceId).toLowerCase());
  let nowFavorite = false;
  if (idx >= 0) {
    current.splice(idx, 1);
    nowFavorite = false;
  } else {
    current.unshift(voiceId);
    nowFavorite = true;
  }
  data.favorites[engine] = current;
  fs.mkdirSync(path.dirname(uvPath), { recursive: true });
  fs.writeFileSync(uvPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return { favorite: nowFavorite, favorites: current, path: uvPath };
}

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseVoicesYaml(yamlText) {
  let defaultPersona = 'puck';
  const voices = [];
  let inPersonas = false;
  let current = null;
  let inRealizations = false;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      inRealizations = false;
      if (trimmed.startsWith('default_persona:')) {
        defaultPersona = unquoteYamlScalar(trimmed.slice('default_persona:'.length));
        inPersonas = false;
      } else if (trimmed === 'personas:') {
        inPersonas = true;
      } else {
        inPersonas = false;
      }
      continue;
    }

    if (!inPersonas) continue;

    if (indent === 2 && trimmed.endsWith(':')) {
      current = {
        id: trimmed.slice(0, -1).trim(),
        intent: '',
        style: '',
        glyph: '',
        isDefault: false,
        engines: []
      };
      voices.push(current);
      inRealizations = false;
      continue;
    }

    if (!current) continue;

    if (indent === 4) {
      if (trimmed === 'realizations:') {
        inRealizations = true;
      } else {
        inRealizations = false;
        const colon = trimmed.indexOf(':');
        if (colon !== -1) {
          const k = trimmed.slice(0, colon).trim();
          const v = unquoteYamlScalar(trimmed.slice(colon + 1));
          if (k === 'intent') current.intent = v;
          else if (k === 'style') current.style = v;
          else if (k === 'glyph') current.glyph = v;
          else if (k === 'default' && v === 'true') current.isDefault = true;
        }
      }
      continue;
    }

    if (inRealizations && indent === 6 && trimmed.endsWith(':')) {
      const engineName = trimmed.slice(0, -1).trim();
      if (engineName && !current.engines.includes(engineName)) {
        current.engines.push(engineName);
      }
    }
  }

  for (const v of voices) {
    if (v.id === defaultPersona) v.isDefault = true;
  }

  return { defaultPersona, voices };
}

function parseInlineFlowMap(rawMap) {
  const inner = rawMap.trim().replace(/^\{|\}$/g, '').trim();
  const out = {};
  if (!inner) return out;
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === quote && inner[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  for (const part of parts) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const k = part.slice(0, colon).trim();
    const v = unquoteYamlScalar(part.slice(colon + 1));
    out[k] = v;
  }
  return out;
}

function parseEnginesYaml(yamlText) {
  const engines = {};
  let inEngines = false;
  let currentEngine = null;
  let inNativeVoices = false;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      inEngines = trimmed === 'engines:';
      currentEngine = null;
      inNativeVoices = false;
      continue;
    }
    if (!inEngines) continue;

    if (indent === 2 && trimmed.endsWith(':')) {
      const eid = trimmed.slice(0, -1).trim();
      currentEngine = {
        id: eid,
        label: eid,
        defaultVoice: '',
        voices: []
      };
      engines[eid] = currentEngine;
      inNativeVoices = false;
      continue;
    }
    if (!currentEngine) continue;

    if (indent === 4) {
      if (trimmed === 'native_voices:') {
        inNativeVoices = true;
      } else {
        inNativeVoices = false;
        const colon = trimmed.indexOf(':');
        if (colon !== -1) {
          const k = trimmed.slice(0, colon).trim();
          const v = unquoteYamlScalar(trimmed.slice(colon + 1));
          if (k === 'label') currentEngine.label = v;
          else if (k === 'default_voice') currentEngine.defaultVoice = v;
          else if (k === 'default_persona' && !currentEngine.defaultVoice) currentEngine.defaultVoice = v;
        }
      }
      continue;
    }

    if (inNativeVoices && indent === 6) {
      const colon = trimmed.indexOf(':');
      if (colon === -1) continue;
      const vid = trimmed.slice(0, colon).trim();
      const rest = trimmed.slice(colon + 1).trim();
      const meta = rest.startsWith('{') ? parseInlineFlowMap(rest) : {};
      currentEngine.voices.push({
        id: vid,
        name: meta.name || vid,
        style: meta.style || 'Native',
        intent: meta.description || '',
        languageCode: meta.language_code || 'en-us'
      });
    }
  }
  return engines;
}

function normalizeEngineKey(engineSetting, configEngine) {
  const chosen = (engineSetting && engineSetting.trim()) ? engineSetting.trim() : (configEngine || 'kokoro');
  if (chosen === 'kokoro-local') return 'kokoro';
  return chosen;
}

function loadSpeakCatalog(options = {}) {
  const config = readSpeakConfig(options);
  const userVoices = readUserVoices(options);
  const speakRoot = resolveSpeakRoot(options);
  const speakBin = resolveSpeakBin(options);
  const engineKey = normalizeEngineKey(options.engineSetting, config.engine);

  if (!speakRoot) {
    return {
      available: false,
      activeEngine: engineKey,
      configEngine: config.engine,
      configPersona: config.perEngineVoices[engineKey] || config.voice || config.persona,
      perEngineVoices: config.perEngineVoices,
      kokoroUrl: config.ttsUrl || config.kokoroUrl,
      defaultPersona: config.voice || config.persona || 'af_river',
      speakBin,
      speakRoot: null,
      sourcePath: null,
      voices: []
    };
  }

  const enginesPath = path.join(speakRoot, 'engines.yaml');
  if (fs.existsSync(enginesPath)) {
    try {
      const parsedEngines = parseEnginesYaml(fs.readFileSync(enginesPath, 'utf8'));
      const engObj = parsedEngines[engineKey];
      if (engObj && engObj.voices.length > 0) {
        const favSet = new Set(
          ((userVoices.favorites && userVoices.favorites[engineKey]) || []).map((x) => String(x).toLowerCase())
        );
        const voices = [];

        for (const [slug, cmeta] of Object.entries(userVoices.custom_voices || {})) {
          if (!cmeta || typeof cmeta !== 'object') continue;
          if (String(cmeta.engine || '').toLowerCase() !== engineKey.toLowerCase()) continue;
          const isFav = favSet.has(slug.toLowerCase());
          voices.push({
            id: slug,
            name: cmeta.name || slug,
            intent: cmeta.description || 'Modified custom voice',
            style: 'Modified Voice',
            glyph: isFav ? '★' : '✦',
            isFavorite: isFav,
            isCustom: true,
            isDefault: slug.toLowerCase() === String(engObj.defaultVoice || '').toLowerCase(),
            engines: [engineKey],
            supportedOnEngine: true
          });
        }

        for (const nv of engObj.voices) {
          const isFav = favSet.has(nv.id.toLowerCase());
          voices.push({
            id: nv.id,
            name: nv.name || nv.id,
            intent: nv.intent || '',
            style: nv.style || 'Native',
            glyph: isFav ? '★' : '●',
            isFavorite: isFav,
            isCustom: false,
            isDefault: nv.id.toLowerCase() === String(engObj.defaultVoice || '').toLowerCase(),
            engines: [engineKey],
            supportedOnEngine: true
          });
        }

        voices.sort((a, b) => {
          if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
          if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
          if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
          return a.id.localeCompare(b.id);
        });

        const firstFav = voices.find((v) => v.isFavorite);
        const defaultVoice =
          config.perEngineVoices[engineKey] ||
          (firstFav ? firstFav.id : '') ||
          engObj.defaultVoice ||
          voices[0].id;

        return {
          available: true,
          activeEngine: engineKey,
          configEngine: config.engine,
          configPersona: config.perEngineVoices[engineKey] || config.voice || config.persona,
          perEngineVoices: config.perEngineVoices,
          kokoroUrl: config.ttsUrl || config.kokoroUrl,
          defaultPersona: defaultVoice,
          speakBin,
          speakRoot,
          sourcePath: enginesPath,
          voices
        };
      }
    } catch {
      // fall back to voices.yaml below
    }
  }

  const voicesPath = path.join(speakRoot, 'voices.yaml');
  try {
    const raw = fs.readFileSync(voicesPath, 'utf8');
    const parsed = parseVoicesYaml(raw);
    const voices = parsed.voices.map((v) => ({
      ...v,
      supportedOnEngine: v.engines.includes(engineKey)
    }));
    return {
      available: true,
      activeEngine: engineKey,
      configEngine: config.engine,
      configPersona: config.persona,
      perEngineVoices: config.perEngineVoices,
      kokoroUrl: config.ttsUrl || config.kokoroUrl,
      defaultPersona: parsed.defaultPersona || 'puck',
      speakBin,
      speakRoot,
      sourcePath: voicesPath,
      voices
    };
  } catch {
    return {
      available: false,
      activeEngine: engineKey,
      configEngine: config.engine,
      configPersona: config.persona,
      perEngineVoices: config.perEngineVoices,
      kokoroUrl: config.ttsUrl || config.kokoroUrl,
      defaultPersona: config.persona || 'puck',
      speakBin,
      speakRoot,
      sourcePath: voicesPath,
      voices: []
    };
  }
}

function normalizeStartDirectory(startPath) {
  if (!startPath || typeof startPath !== 'string') return null;
  const resolved = path.resolve(startPath);
  try {
    const stat = fs.statSync(resolved);
    return stat.isDirectory() ? resolved : path.dirname(resolved);
  } catch {
    return path.dirname(resolved);
  }
}

function findProjectBible(startPath, options = {}) {
  const startDir = normalizeStartDirectory(startPath);
  if (!startDir) {
    return {
      nearestBiblePath: null,
      nearestFolder: null,
      voiceBiblePath: null,
      projectName: null,
      speakVoice: null
    };
  }

  const stopDir = options.stopDir ? path.resolve(options.stopDir) : path.resolve(os.homedir());
  let dir = startDir;
  let nearestBiblePath = null;
  let nearestFolder = null;
  let nearestName = null;
  let voiceBiblePath = null;
  let voiceProjectName = null;
  let speakVoice = null;

  while (true) {
    const candidate = path.join(dir, '.project-bible.json');
    if (fs.existsSync(candidate)) {
      try {
        const data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (data && typeof data === 'object') {
          if (!nearestBiblePath) {
            nearestBiblePath = candidate;
            nearestFolder = dir;
            nearestName = typeof data.name === 'string' && data.name.trim()
              ? data.name.trim()
              : path.basename(dir);
          }
          if (!speakVoice && typeof data.speak_voice === 'string' && data.speak_voice.trim()) {
            speakVoice = data.speak_voice.trim();
            voiceBiblePath = candidate;
            voiceProjectName = typeof data.name === 'string' && data.name.trim()
              ? data.name.trim()
              : path.basename(dir);
          }
        }
      } catch {
        if (!nearestBiblePath) {
          nearestBiblePath = candidate;
          nearestFolder = dir;
          nearestName = path.basename(dir);
        }
      }
    }

    if (speakVoice) break;
    const parent = path.dirname(dir);
    if (dir === stopDir || parent === dir) break;
    dir = parent;
  }

  const fallbackFolder = options.workspaceRoot ? path.resolve(options.workspaceRoot) : startDir;
  return {
    nearestBiblePath,
    nearestFolder: nearestFolder || fallbackFolder,
    voiceBiblePath,
    projectName: voiceProjectName || nearestName || path.basename(fallbackFolder),
    speakVoice
  };
}

function writeProjectBibleVoice(targetFolderOrBiblePath, voiceName) {
  if (!targetFolderOrBiblePath || typeof targetFolderOrBiblePath !== 'string') {
    throw new Error('A workspace folder or .project-bible.json path is required.');
  }
  const resolved = path.resolve(targetFolderOrBiblePath);
  const biblePath = path.basename(resolved) === '.project-bible.json'
    ? resolved
    : path.join(resolved, '.project-bible.json');

  let data = {};
  if (fs.existsSync(biblePath)) {
    const raw = fs.readFileSync(biblePath, 'utf8');
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${biblePath} does not contain a JSON object.`);
      }
      data = parsed;
    }
  }

  const clean = typeof voiceName === 'string' && voiceName.trim() ? voiceName.trim().toLowerCase() : null;
  data.speak_voice = clean;
  fs.mkdirSync(path.dirname(biblePath), { recursive: true });
  fs.writeFileSync(biblePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return {
    biblePath,
    speakVoice: clean
  };
}

function cleanTrimmedVoice(val) {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function matchCatalogVoice(voices, activeEngine, rawWant) {
  if (!rawWant) return null;
  const want = rawWant.trim().toLowerCase();
  const exact = voices.find((v) => v.id.toLowerCase() === want);
  if (exact) return exact;
  if (activeEngine === 'kokoro') {
    for (const pfx of ['af_', 'am_', 'bf_', 'bm_', 'ef_', 'em_', 'ff_', 'hf_', 'hm_', 'if_', 'im_', 'jf_', 'jm_', 'pf_', 'pm_', 'zf_', 'zm_']) {
      const hit = voices.find((v) => v.id.toLowerCase() === `${pfx}${want}`);
      if (hit) return hit;
    }
  }
  if (activeEngine === 'gcloud') {
    const hit = voices.find((v) => v.id.toLowerCase() === `en-us-chirp3-hd-${want}`);
    if (hit) return hit;
  }
  return null;
}

function resolveEffectiveVoice(params = {}) {
  const {
    sessionOverride,
    voicePolicy = 'projectBible',
    voiceOverride,
    bibleVoice,
    fallbackVoice,
    configPersona,
    catalogDefault = 'puck',
    activeEngine = 'kokoro',
    voices = []
  } = params;

  const cleanSession = cleanTrimmedVoice(sessionOverride);
  const cleanSettingsOverride = cleanTrimmedVoice(voiceOverride);
  const cleanBible = cleanTrimmedVoice(bibleVoice);
  const cleanFallback = cleanTrimmedVoice(fallbackVoice);
  const cleanConfig = cleanTrimmedVoice(configPersona);
  const cleanDefault = cleanTrimmedVoice(catalogDefault) || 'puck';

  const defaultEntry = matchCatalogVoice(voices, activeEngine, cleanDefault) ||
    voices.find((v) => !v.engines || v.engines.includes(activeEngine)) ||
    null;
  const engineDefaultId = defaultEntry ? defaultEntry.id : cleanDefault;

  let rawChosen = engineDefaultId;
  let source = 'default';
  let sourceLabel = 'speak default';

  if (cleanSession) {
    rawChosen = cleanSession;
    source = 'session-override';
    sourceLabel = 'window override';
  } else if (voicePolicy === 'override' && cleanSettingsOverride) {
    rawChosen = cleanSettingsOverride;
    source = 'settings-override';
    sourceLabel = 'settings override';
  } else if (voicePolicy !== 'defaultOnly' && cleanBible) {
    rawChosen = cleanBible;
    source = 'project-bible';
    sourceLabel = '.project-bible.json';
  } else if (cleanFallback) {
    rawChosen = cleanFallback;
    source = 'fallback-setting';
    sourceLabel = voicePolicy === 'defaultOnly' ? 'fallback (bible ignored)' : 'fallback setting';
  } else if (cleanConfig) {
    // If config voice belongs to another engine and we have voices for activeEngine, fall back seamlessly!
    const cfgHit = matchCatalogVoice(voices, activeEngine, cleanConfig);
    if (cfgHit || voices.length === 0) {
      rawChosen = cfgHit ? cfgHit.id : cleanConfig;
      source = 'speak-config';
      sourceLabel = voicePolicy === 'defaultOnly' ? 'speak config (bible ignored)' : 'speak config';
    } else {
      rawChosen = engineDefaultId;
      source = 'default';
      sourceLabel = `${activeEngine} default`;
    }
  } else if (voicePolicy === 'defaultOnly') {
    source = 'default-only';
    sourceLabel = 'speak default (bible ignored)';
  }

  const entry = matchCatalogVoice(voices, activeEngine, rawChosen);
  const voice = entry ? entry.id : rawChosen.toLowerCase();
  const availableEngines = entry && Array.isArray(entry.engines) ? entry.engines : [];
  const supportedOnEngine = entry
    ? (!entry.engines || entry.engines.includes(activeEngine))
    : (voices.length === 0 || voices.every((v) => v.engines && v.engines.length === 1 && v.engines[0] === activeEngine)
      ? false
      : true);

  const effectivePlaybackVoice = supportedOnEngine ? voice : engineDefaultId;

  return {
    voice,
    effectivePlaybackVoice,
    source,
    sourceLabel,
    isOverride: source === 'session-override' || source === 'settings-override',
    bibleIgnored: voicePolicy === 'defaultOnly',
    bibleVoice: cleanBible ? cleanBible.toLowerCase() : null,
    glyph: entry && entry.glyph ? entry.glyph : '',
    style: entry && entry.style ? entry.style : '',
    intent: entry && entry.intent ? entry.intent : '',
    isFavorite: Boolean(entry && entry.isFavorite),
    isCustom: Boolean(entry && entry.isCustom),
    supportedOnEngine,
    availableEngines
  };
}

function humanizeFileName(rawPath) {
  let name = rawPath.replace(/\/+$/, '').split('/').pop() || rawPath;
  name = name.replace(/%20/g, ' ');
  name = name.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, '');
  name = name.replace(FILE_EXT_RE, '');
  return name.replace(/[-_]+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
}

function looksLikePath(s) {
  const trimmed = s.trim();
  if (/^(?:~|\.{1,2})?\/[^\s/]/.test(trimmed)) return true;
  return PATH_WITH_EXT_RE.test(trimmed);
}

function cleanInlineMarkdown(line) {
  let s = line;
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  s = s.replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, (_, label) => (
    looksLikePath(label) ? humanizeFileName(label) : label
  ));
  s = s.replace(/`([^`]+)`/g, (_, code) => (
    looksLikePath(code) ? humanizeFileName(code) : code
  ));
  s = s.replace(/<?https?:\/\/[^\s>)]+>?/g, 'a link');
  s = s.replace(/(?<![\w/])(?:~|\.{1,2})?\/(?:[\w.%-]+\/)*[\w.%-]*\w/g, (m) => humanizeFileName(m));
  s = s.replace(INLINE_FILENAME_RE, (m) => humanizeFileName(m));
  s = s.replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => a || b);
  s = s.replace(/(?<!\w)[*_](\S(?:.*?\S)?)[*_](?!\w)/g, '$1');
  s = s.replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200D]/gu, '');
  return s.replace(/[ \t]{2,}/g, ' ').trim();
}

function isOnlyPointerLine(rawLine) {
  const stripped = rawLine.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim();
  if (!stripped) return false;
  if (/^(?:\[[^\]]+\]\((?:[^()]|\([^)]*\))*\)[.,]?|<?https?:\/\/\S+>?)$/.test(stripped)) {
    return true;
  }
  if (!stripped.includes(' ') && /^`?(?:~|\.{1,2})?\/[^`]+`?$/.test(stripped)) {
    return true;
  }
  return false;
}

function cleanLines(bodyText) {
  const out = [];
  for (const rawLine of bodyText.split(/\r?\n/)) {
    let s = rawLine.trim();
    if (isOnlyPointerLine(rawLine)) {
      continue;
    }
    if (/^(?:[-*_ ]{3,}|\|?[\s:|-]+\|[\s:|-]*)$/.test(s)) {
      continue;
    }
    const wasTable = s.startsWith('|');
    if (wasTable) {
      s = s
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(', ');
    }
    const itemMatch = s.match(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/);
    if (itemMatch) {
      s = s.slice(itemMatch[0].length);
    }
    s = s.replace(/^(?:>\s*)+/, '');
    s = cleanInlineMarkdown(s);
    if (s && (itemMatch || wasTable) && !/[.!?:;,]$/.test(s)) {
      s += '.';
    }
    out.push(s);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function cleanSelectionForSpeech(text, options = {}) {
  if (typeof text !== 'string') return '';
  if (options.cleanMarkdown === false) {
    return text.trim();
  }
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const withoutFencedBlocks = withoutComments.replace(
    /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm,
    ''
  );
  const proseCleaned = cleanLines(withoutFencedBlocks);
  if (proseCleaned) {
    return proseCleaned;
  }

  // If the user explicitly selected inside or around a fenced code block (or a single
  // file link/path), unwrap code fences rather than returning empty silence.
  const unwrapped = withoutComments
    .replace(/^[ \t]*(?:```|~~~)[^\r\n]*$/gm, '')
    .trim();
  const fallback = cleanInlineMarkdown(unwrapped);
  return fallback || unwrapped;
}

function buildSpeakInvocation(params = {}) {
  const {
    speakBin,
    voice,
    engineSetting = '',
    configEngine = 'kokoro',
    rawMode = true
  } = params;

  const args = ['-P', '-q'];
  if (rawMode !== false) {
    args.push('-r');
  }

  const trimmedEngine = typeof engineSetting === 'string' ? engineSetting.trim() : '';
  let effectiveEngine = configEngine || 'kokoro';

  if (trimmedEngine === 'kokoro-local') {
    args.push('-e', 'kokoro', '--kokoro-local');
    effectiveEngine = 'kokoro';
  } else if (trimmedEngine) {
    args.push('-e', trimmedEngine);
    effectiveEngine = trimmedEngine;
  }

  if (voice && typeof voice === 'string' && voice.trim()) {
    args.push('-v', voice.trim());
  }

  return {
    command: speakBin,
    args,
    effectiveEngine
  };
}

function buildSpeakEnv(baseEnv = process.env, options = {}) {
  const home = options.homeDir || os.homedir();
  const extraDirs = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ];
  const existing = (baseEnv.PATH || '/usr/bin:/bin').split(path.delimiter).filter(Boolean);
  const merged = [];
  for (const dir of [...extraDirs, ...existing]) {
    if (!merged.includes(dir)) merged.push(dir);
  }
  return {
    ...baseEnv,
    PATH: merged.join(path.delimiter),
    SPEAK_WAIT_FOR_KEY: 'false'
  };
}

module.exports = {
  resolveSpeakBin,
  resolveSpeakRoot,
  readSpeakConfig,
  readUserVoices,
  toggleUserFavoriteVoice,
  parseVoicesYaml,
  parseEnginesYaml,
  normalizeEngineKey,
  loadSpeakCatalog,
  findProjectBible,
  writeProjectBibleVoice,
  resolveEffectiveVoice,
  humanizeFileName,
  cleanSelectionForSpeech,
  buildSpeakInvocation,
  buildSpeakEnv
};
