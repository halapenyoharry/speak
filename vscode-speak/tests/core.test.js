const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const {
  parseVoicesYaml,
  parseEnginesYaml,
  loadSpeakCatalog,
  toggleUserFavoriteVoice,
  readSpeakConfig,
  findProjectBible,
  writeProjectBibleVoice,
  resolveEffectiveVoice,
  cleanSelectionForSpeech,
  buildSpeakInvocation,
  buildSpeakEnv
} = require('../src/core');
const { packVsix } = require('../scripts/pack-vsix');
const { execFileSync } = require('node:child_process');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'speak-vscode-test-'));
}

test('parseVoicesYaml reads default_persona, glyphs, styles, and engine realizations', () => {
  const sample = `
default_persona: puck

personas:
  puck:
    intent: Upbeat narration.
    style: Upbeat
    glyph: "◆"
    default: true
    realizations:
      gemini:
        voice: Puck
      kokoro:
        voice: am_puck
  river:
    intent: Smooth American female narration.
    style: Relaxed
    glyph: "≈"
    realizations:
      kokoro:
        voice: af_river
  autonoe:
    intent: Sunny delivery.
    style: Bright
    glyph: "◊"
    realizations:
      gemini:
        voice: Autonoe
`;
  const parsed = parseVoicesYaml(sample);
  assert.equal(parsed.defaultPersona, 'puck');
  assert.equal(parsed.voices.length, 3);
  const river = parsed.voices.find((v) => v.id === 'river');
  assert.deepEqual(river.engines, ['kokoro']);
  assert.equal(river.glyph, '≈');
  const autonoe = parsed.voices.find((v) => v.id === 'autonoe');
  assert.deepEqual(autonoe.engines, ['gemini']);
});

test('readSpeakConfig extracts engine, persona, kokoro_url, and wait_for_key', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cfgPath = path.join(tmp, 'config');
  fs.writeFileSync(
    cfgPath,
    '# comment\nengine=kokoro\npersona=river\nkokoro_url=http://127.0.0.1:2480\nwait_for_key=true\n',
    'utf8'
  );
  const cfg = readSpeakConfig({ configPath: cfgPath });
  assert.equal(cfg.engine, 'kokoro');
  assert.equal(cfg.persona, 'river');
  assert.equal(cfg.kokoroUrl, 'http://127.0.0.1:2480');
  assert.equal(cfg.waitForKey, true);
});

test('findProjectBible walks upward to nearest speak_voice and records nearest bible path', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const outer = path.join(tmp, 'outer');
  const inner = path.join(outer, 'packages', 'sub');
  const srcDir = path.join(inner, 'src');
  fs.mkdirSync(srcDir, { recursive: true });

  fs.writeFileSync(
    path.join(outer, '.project-bible.json'),
    JSON.stringify({ name: 'outer-proj', speak_voice: 'river' }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(inner, '.project-bible.json'),
    JSON.stringify({ name: 'sub-pkg', speak_voice: null }, null, 2),
    'utf8'
  );

  const fileInSrc = path.join(srcDir, 'index.js');
  fs.writeFileSync(fileInSrc, 'console.log(1);\n', 'utf8');

  const found = findProjectBible(fileInSrc, { stopDir: tmp });
  assert.equal(found.speakVoice, 'river');
  assert.equal(found.voiceBiblePath, path.join(outer, '.project-bible.json'));
  assert.equal(found.nearestBiblePath, path.join(inner, '.project-bible.json'));
  assert.equal(found.projectName, 'outer-proj');
});

test('writeProjectBibleVoice preserves existing fields and writes or clears speak_voice', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const biblePath = path.join(tmp, '.project-bible.json');
  fs.writeFileSync(
    biblePath,
    JSON.stringify({ name: 'demo', main_port: 3100, speak_voice: null }, null, 2) + '\n',
    'utf8'
  );

  const res1 = writeProjectBibleVoice(tmp, 'Heart');
  assert.equal(res1.speakVoice, 'heart');
  const afterSet = JSON.parse(fs.readFileSync(biblePath, 'utf8'));
  assert.equal(afterSet.name, 'demo');
  assert.equal(afterSet.main_port, 3100);
  assert.equal(afterSet.speak_voice, 'heart');

  const res2 = writeProjectBibleVoice(biblePath, null);
  assert.equal(res2.speakVoice, null);
  const afterClear = JSON.parse(fs.readFileSync(biblePath, 'utf8'));
  assert.equal(afterClear.name, 'demo');
  assert.equal(afterClear.speak_voice, null);
});

test('resolveEffectiveVoice follows override > project-bible > fallback > config > default', () => {
  const voices = [
    { id: 'puck', glyph: '◆', style: 'Upbeat', engines: ['kokoro', 'gemini'] },
    { id: 'river', glyph: '≈', style: 'Relaxed', engines: ['kokoro'] },
    { id: 'heart', glyph: '♥', style: 'Warm', engines: ['kokoro'] },
    { id: 'autonoe', glyph: '◊', style: 'Bright', engines: ['gemini'] }
  ];

  // 1. Project bible wins by default
  const fromBible = resolveEffectiveVoice({
    voicePolicy: 'projectBible',
    bibleVoice: 'river',
    fallbackVoice: 'puck',
    voices,
    activeEngine: 'kokoro'
  });
  assert.equal(fromBible.voice, 'river');
  assert.equal(fromBible.source, 'project-bible');
  assert.equal(fromBible.isOverride, false);

  // 2. Settings override beats project bible
  const fromSettingsOverride = resolveEffectiveVoice({
    voicePolicy: 'override',
    voiceOverride: 'heart',
    bibleVoice: 'river',
    voices,
    activeEngine: 'kokoro'
  });
  assert.equal(fromSettingsOverride.voice, 'heart');
  assert.equal(fromSettingsOverride.source, 'settings-override');
  assert.equal(fromSettingsOverride.isOverride, true);

  // 3. Session override beats everything
  const fromSession = resolveEffectiveVoice({
    sessionOverride: 'puck',
    voicePolicy: 'override',
    voiceOverride: 'heart',
    bibleVoice: 'river',
    voices,
    activeEngine: 'kokoro'
  });
  assert.equal(fromSession.voice, 'puck');
  assert.equal(fromSession.source, 'session-override');

  // 4. defaultOnly ignores project bible
  const ignoredBible = resolveEffectiveVoice({
    voicePolicy: 'defaultOnly',
    bibleVoice: 'river',
    fallbackVoice: 'heart',
    voices,
    activeEngine: 'kokoro'
  });
  assert.equal(ignoredBible.voice, 'heart');
  assert.equal(ignoredBible.bibleIgnored, true);

  // 5. Flags unsupported voice on active engine
  const unsupported = resolveEffectiveVoice({
    voicePolicy: 'projectBible',
    bibleVoice: 'autonoe',
    voices,
    activeEngine: 'kokoro'
  });
  assert.equal(unsupported.supportedOnEngine, false);
  assert.deepEqual(unsupported.availableEngines, ['gemini']);
});

test('cleanSelectionForSpeech humanizes markdown prose while still unwrapping direct code selections', () => {
  const md = [
    '## Architecture Overview',
    '',
    'We updated **speak_reply.py** in `/Users/example/project/my-story-notes.md` and [the guide](https://example.com/docs).',
    '',
    '```python',
    'x = 42',
    '```',
    '',
    '- First point',
    '- Second point'
  ].join('\n');

  const cleaned = cleanSelectionForSpeech(md, { cleanMarkdown: true });
  assert.match(cleaned, /Architecture Overview\./);
  assert.match(cleaned, /speak reply/);
  assert.match(cleaned, /my story notes/);
  assert.match(cleaned, /the guide/);
  assert.doesNotMatch(cleaned, /https:\/\/example\.com/);
  assert.doesNotMatch(cleaned, /x = 42/);
  assert.match(cleaned, /First point\./);

  // Direct fenced code selection is unwrapped instead of muted into empty string
  const codeOnly = '```js\nconst greeting = "hello world";\n```';
  const cleanedCode = cleanSelectionForSpeech(codeOnly, { cleanMarkdown: true });
  assert.match(cleanedCode, /const greeting = "hello world";/);

  // cleanMarkdown: false keeps raw text
  assert.equal(cleanSelectionForSpeech('**raw** `/a/b.py`', { cleanMarkdown: false }), '**raw** `/a/b.py`');
});

test('buildSpeakInvocation passes -P -q, handles kokoro-local, and buildSpeakEnv prepends Homebrew', () => {
  const inv1 = buildSpeakInvocation({
    speakBin: '/usr/local/bin/speak',
    voice: 'river',
    engineSetting: '',
    configEngine: 'kokoro',
    rawMode: true
  });
  assert.deepEqual(inv1.args, ['-P', '-q', '-r', '-v', 'river']);

  const inv2 = buildSpeakInvocation({
    speakBin: '/usr/local/bin/speak',
    voice: 'puck',
    engineSetting: 'kokoro-local',
    rawMode: false
  });
  assert.deepEqual(inv2.args, ['-P', '-q', '-e', 'kokoro', '--kokoro-local', '-v', 'puck']);

  const env = buildSpeakEnv({ PATH: '/usr/bin:/bin' }, { homeDir: '/tmp/fakehome' });
  assert.equal(env.SPEAK_WAIT_FOR_KEY, 'false');
  assert.ok(env.PATH.startsWith('/tmp/fakehome/.local/bin:/opt/homebrew/bin:/usr/local/bin:'));
});

test('extension activates paired status bar controls, resolves .project-bible.json voice, plays selection, and stops cleanly', async () => {
  const ROOT = path.resolve(__dirname, '..');
  const tmpDir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(tmpDir, '.project-bible.json'),
      JSON.stringify({ name: 'novel', speak_voice: 'river' }, null, 2) + '\n',
      'utf8'
    );

    const argsOut = path.join(tmpDir, 'args.txt');
    const stdinOut = path.join(tmpDir, 'stdin.txt');
    const fakeSpeakBin = path.join(tmpDir, 'fake-speak');
    fs.writeFileSync(
      fakeSpeakBin,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsOut}"\ncat > "${stdinOut}"\nsleep 4\n`,
      { mode: 0o755 }
    );

    const settingsMap = {
      voicePolicy: 'projectBible',
      voiceOverride: '',
      fallbackVoice: '',
      engine: 'kokoro',
      cleanMarkdown: true,
      rawMode: true,
      binaryPath: fakeSpeakBin
    };

    const statusBarItems = [];
    const registeredCommands = new Map();
    const contexts = {};
    let quickPickQueue = [];

    const activeEditor = {
      document: {
        uri: { scheme: 'file', fsPath: path.join(tmpDir, 'chapter.md') },
        getText: () => '## Chapter One\n\nRead **carefully** from [notes](https://example.com).'
      },
      selection: {
        isEmpty: false,
        start: { compareTo: () => 0 }
      },
      selections: [
        {
          isEmpty: false,
          start: { compareTo: () => 0 }
        }
      ]
    };

    const vscodeMock = {
      StatusBarAlignment: { Left: 1, Right: 2 },
      QuickPickItemKind: { Separator: -1 },
      ConfigurationTarget: { Global: 1, Workspace: 2 },
      ThemeColor: class ThemeColor {
        constructor(id) { this.id = id; }
      },
      env: {
        clipboard: { readText: async () => 'Clipboard test sentence.' }
      },
      workspace: {
        workspaceFolders: [{ uri: { fsPath: tmpDir } }],
        getWorkspaceFolder: () => ({ uri: { fsPath: tmpDir } }),
        getConfiguration: () => ({
          get: (k, def) => (k in settingsMap ? settingsMap[k] : def),
          inspect: (k) => ({ workspaceValue: settingsMap[k], globalValue: settingsMap[k] }),
          update: async (k, val) => {
            if (val === undefined) delete settingsMap[k];
            else settingsMap[k] = val;
          }
        }),
        onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
        onDidChangeConfiguration: () => ({ dispose() {} }),
        createFileSystemWatcher: () => ({
          onDidChange: () => {},
          onDidCreate: () => {},
          onDidDelete: () => {},
          dispose: () => {}
        })
      },
      window: {
        activeTextEditor: activeEditor,
        createStatusBarItem: (alignment, priority) => {
          const item = {
            alignment,
            priority,
            text: '',
            tooltip: '',
            command: '',
            shown: false,
            show() { this.shown = true; },
            dispose() {}
          };
          statusBarItems.push(item);
          return item;
        },
        onDidChangeActiveTextEditor: () => ({ dispose() {} }),
        onDidChangeTextEditorSelection: () => ({ dispose() {} }),
        showQuickPick: async (items) => {
          const nextPicker = quickPickQueue.shift();
          return nextPicker ? nextPicker(items) : undefined;
        },
        showInformationMessage: () => {},
        showWarningMessage: async () => undefined,
        showErrorMessage: (msg) => { throw new Error(`Unexpected error message: ${msg}`); }
      },
      commands: {
        registerCommand: (id, fn) => {
          registeredCommands.set(id, fn);
          return { dispose() {} };
        },
        executeCommand: async (id, key, val) => {
          if (id === 'setContext') contexts[key] = val;
        }
      }
    };

    const origLoad = Module._load;
    Module._load = function (request) {
      if (request === 'vscode') return vscodeMock;
      return origLoad.apply(this, arguments);
    };

    let ext;
    try {
      delete require.cache[require.resolve(path.join(ROOT, 'extension.js'))];
      ext = require(path.join(ROOT, 'extension.js'));
    } finally {
      Module._load = origLoad;
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const ctx = { subscriptions: [] };
    ext.activate(ctx);

    for (const cmd of pkg.contributes.commands) {
      assert.ok(registeredCommands.has(cmd.command), `missing command handler for ${cmd.command}`);
    }

    assert.equal(statusBarItems.length, 2);
    const [playItem, voiceItem] = statusBarItems;
    assert.equal(playItem.text, '$(play) Speak');
    assert.match(voiceItem.text, /^[●★] af_river$/);
    assert.equal(voiceItem.command, 'speak.openMenu');

    // Play selection and verify status bar switches to Stop and passes .project-bible.json voice
    await registeredCommands.get('speak.playSelection')();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(contexts['speak.isPlaying'], true);
    assert.equal(playItem.text, '$(debug-stop) Stop (af_river)');
    const passedArgs = fs.readFileSync(argsOut, 'utf8').trim().split('\n');
    assert.deepEqual(passedArgs, ['-P', '-q', '-r', '-e', 'kokoro', '-v', 'af_river']);
    const passedStdin = fs.readFileSync(stdinOut, 'utf8');
    assert.match(passedStdin, /Chapter One\./);
    assert.match(passedStdin, /Read carefully from notes\./);

    // Stop playback and verify status bar resets
    registeredCommands.get('speak.stop')();
    assert.equal(contexts['speak.isPlaying'], false);
    assert.equal(playItem.text, '$(play) Speak');

    // Test temporary window voice override via QuickPick, then clearing back to .project-bible.json
    quickPickQueue = [
      (items) => items.find((i) => i.value === 'session'),
      (items) => items.find((i) => i.voiceId === 'af_heart')
    ];
    await registeredCommands.get('speak.chooseVoiceOverride')();
    assert.match(voiceItem.text, /^[●★] af_heart \(override\)$/);

    await registeredCommands.get('speak.clearVoiceOverride')();
    assert.match(voiceItem.text, /^[●★] af_river$/);

    ext.deactivate();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('packVsix builds a valid .vsix archive with manifest and extension assets', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const vsixPath = packVsix(path.join(tmpDir, 'speak-vscode-0.1.0.vsix'));
  assert.ok(fs.existsSync(vsixPath));

  const listingJson = execFileSync(
    'python3',
    ['-c', 'import json, sys, zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps(z.namelist()))', vsixPath],
    { encoding: 'utf8' }
  );
  const names = JSON.parse(listingJson);
    for (const expected of [
    '[Content_Types].xml',
    'extension.vsixmanifest',
    'extension/package.json',
    'extension/extension.js',
    'extension/icon.png',
    'extension/src/core.js',
    'extension/README.md'
  ]) {
    assert.ok(names.includes(expected), `missing ${expected} in VSIX`);
  }
});

test('parseEnginesYaml, favorites pinning, and cross-engine fallback work cleanly', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const uvPath = path.join(tmpDir, 'user_voices.json');

  const favRes = toggleUserFavoriteVoice('phonon', 'juniper', { userVoicesPath: uvPath });
  assert.equal(favRes.favorite, true);
  assert.deepEqual(favRes.favorites, ['juniper']);

  const catPhonon = loadSpeakCatalog({
    engineSetting: 'phonon',
    userVoicesPath: uvPath
  });
  assert.equal(catPhonon.activeEngine, 'phonon');
  assert.ok(catPhonon.voices.length >= 40);
  assert.equal(catPhonon.voices[0].id, 'juniper');
  assert.equal(catPhonon.voices[0].isFavorite, true);

  // When .project-bible.json specifies Kokoro's af_river while engine is switched to phonon,
  // effectivePlaybackVoice falls back seamlessly to phonon's favorite/default voice.
  const eff = resolveEffectiveVoice({
    voicePolicy: 'projectBible',
    bibleVoice: 'af_river',
    catalogDefault: catPhonon.defaultPersona,
    activeEngine: 'phonon',
    voices: catPhonon.voices
  });
  assert.equal(eff.supportedOnEngine, false);
  assert.equal(eff.effectivePlaybackVoice, 'juniper');
});



