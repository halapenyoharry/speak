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

function resolveSpeakRoot(options = {}) {
  if (options.speakRoot && fs.existsSync(path.join(options.speakRoot, 'voices.yaml'))) {
    return options.speakRoot;
  }
  const repoRoot = path.resolve(__dirname, '..', '..');
  if (fs.existsSync(path.join(repoRoot, 'voices.yaml'))) {
    return repoRoot;
  }
  const binPath = resolveSpeakBin(options);
  if (binPath) {
    try {
      const real = fs.realpathSync(binPath);
      const dir = path.dirname(real);
      if (fs.existsSync(path.join(dir, 'voices.yaml'))) {
        return dir;
      }
    } catch {
      // fall through
    }
  }
  const home = options.homeDir || os.homedir();
  const direct = path.join(home, 'Projects', 'speak');
  if (fs.existsSync(path.join(direct, 'voices.yaml'))) {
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
      else if (key === 'persona' && val) config.persona = val;
      else if (key === 'kokoro_url') config.kokoroUrl = val || null;
      else if (key === 'wait_for_key' && val) {
        config.waitForKey = ['true', 'yes', 'on', '1'].includes(val.toLowerCase());
      }
    }
  } catch {
    // keep defaults
  }
  return config;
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

function normalizeEngineKey(engineSetting, configEngine) {
  const chosen = (engineSetting && engineSetting.trim()) ? engineSetting.trim() : (configEngine || 'kokoro');
  if (chosen === 'kokoro-local') return 'kokoro';
  return chosen;
}

function loadSpeakCatalog(options = {}) {
  const config = readSpeakConfig(options);
  const speakRoot = resolveSpeakRoot(options);
  const speakBin = resolveSpeakBin(options);
  const engineKey = normalizeEngineKey(options.engineSetting, config.engine);

  if (!speakRoot) {
    return {
      available: false,
      activeEngine: engineKey,
      configEngine: config.engine,
      configPersona: config.persona,
      kokoroUrl: config.kokoroUrl,
      defaultPersona: config.persona || 'puck',
      speakBin,
      speakRoot: null,
      sourcePath: null,
      voices: []
    };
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
      kokoroUrl: config.kokoroUrl,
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
      kokoroUrl: config.kokoroUrl,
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
  return typeof val === 'string' && val.trim() ? val.trim().toLowerCase() : null;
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

  let voice = cleanDefault;
  let source = 'default';
  let sourceLabel = 'speak default';

  if (cleanSession) {
    voice = cleanSession;
    source = 'session-override';
    sourceLabel = 'window override';
  } else if (voicePolicy === 'override' && cleanSettingsOverride) {
    voice = cleanSettingsOverride;
    source = 'settings-override';
    sourceLabel = 'settings override';
  } else if (voicePolicy !== 'defaultOnly' && cleanBible) {
    voice = cleanBible;
    source = 'project-bible';
    sourceLabel = '.project-bible.json';
  } else if (cleanFallback) {
    voice = cleanFallback;
    source = 'fallback-setting';
    sourceLabel = voicePolicy === 'defaultOnly' ? 'fallback (bible ignored)' : 'fallback setting';
  } else if (cleanConfig) {
    voice = cleanConfig;
    source = 'speak-config';
    sourceLabel = voicePolicy === 'defaultOnly' ? 'speak config (bible ignored)' : 'speak config';
  } else if (voicePolicy === 'defaultOnly') {
    source = 'default-only';
    sourceLabel = 'speak default (bible ignored)';
  }

  const entry = voices.find((v) => v.id.toLowerCase() === voice);
  const availableEngines = entry ? entry.engines : [];
  const supportedOnEngine = entry ? entry.engines.includes(activeEngine) : true;

  return {
    voice,
    source,
    sourceLabel,
    isOverride: source === 'session-override' || source === 'settings-override',
    bibleIgnored: voicePolicy === 'defaultOnly',
    bibleVoice: cleanBible,
    glyph: entry && entry.glyph ? entry.glyph : '',
    style: entry && entry.style ? entry.style : '',
    intent: entry && entry.intent ? entry.intent : '',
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
  parseVoicesYaml,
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
