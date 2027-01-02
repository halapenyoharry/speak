const vscode = require('vscode');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  loadSpeakCatalog,
  toggleUserFavoriteVoice,
  findProjectBible,
  writeProjectBibleVoice,
  resolveEffectiveVoice,
  cleanSelectionForSpeech,
  buildSpeakInvocation,
  buildSpeakEnv
} = require('./src/core');

let activePlayback = null;

function killPlaybackProcess(proc) {
  if (!proc || proc.killed) return;
  try {
    if (process.platform !== 'win32' && typeof proc.pid === 'number') {
      process.kill(-proc.pid, 'SIGTERM');
      return;
    }
  } catch {
    // fall back to direct child kill
  }
  try {
    proc.kill('SIGTERM');
  } catch {
    // already exited
  }
}

function getWorkspaceContext() {
  const editor = vscode.window.activeTextEditor;
  const folders = vscode.workspace.workspaceFolders || [];
  let workspaceRoot = folders.length > 0 ? folders[0].uri.fsPath : null;
  let startPath = workspaceRoot;

  if (editor && editor.document && editor.document.uri && editor.document.uri.scheme === 'file') {
    startPath = editor.document.uri.fsPath;
    const owningFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (owningFolder) {
      workspaceRoot = owningFolder.uri.fsPath;
    }
  }

  return { editor, startPath, workspaceRoot };
}

function extractSelectedText(editor) {
  if (!editor || !editor.document) return '';
  const selections = (editor.selections && editor.selections.length > 0)
    ? editor.selections
    : (editor.selection ? [editor.selection] : []);

  const ordered = [...selections]
    .filter((sel) => sel && !sel.isEmpty)
    .sort((a, b) => a.start.compareTo(b.start));

  const chunks = ordered
    .map((sel) => editor.document.getText(sel))
    .filter((chunk) => chunk && chunk.trim());

  return chunks.join('\n\n');
}

function countWords(text) {
  if (!text || !text.trim()) return 0;
  return text.trim().split(/\s+/).length;
}

function formatEngineSummary(engineSetting, catalog) {
  if (engineSetting === 'kokoro-local') {
    return 'kokoro (local CPU)';
  }
  const active = engineSetting || catalog.configEngine || 'kokoro';
  if (['kokoro', 'phonon', 's2-pro', 'drama-3'].includes(active) && catalog.kokoroUrl) {
    return `${active} (${catalog.kokoroUrl})`;
  }
  return active;
}

function activate(context) {
  let sessionVoiceOverride = null;

  const playItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101);
  playItem.name = 'Speak: Play Selection';
  const voiceItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  voiceItem.name = 'Speak: Voice & Settings';

  context.subscriptions.push(playItem, voiceItem);

  function getSettings() {
    const cfg = vscode.workspace.getConfiguration('speak');
    return {
      voicePolicy: cfg.get('voicePolicy', 'projectBible'),
      voiceOverride: cfg.get('voiceOverride', ''),
      fallbackVoice: cfg.get('fallbackVoice', ''),
      engineSetting: cfg.get('engine', ''),
      cleanMarkdown: cfg.get('cleanMarkdown', true),
      rawMode: cfg.get('rawMode', true),
      binaryPath: cfg.get('binaryPath', '')
    };
  }

  function resolveCurrentState() {
    const settings = getSettings();
    const { editor, startPath, workspaceRoot } = getWorkspaceContext();
    const catalog = loadSpeakCatalog({
      binaryPath: settings.binaryPath,
      engineSetting: settings.engineSetting
    });
    const bible = findProjectBible(startPath, { workspaceRoot });
    const voiceInfo = resolveEffectiveVoice({
      sessionOverride: sessionVoiceOverride,
      voicePolicy: settings.voicePolicy,
      voiceOverride: settings.voiceOverride,
      bibleVoice: bible.speakVoice,
      fallbackVoice: settings.fallbackVoice,
      configPersona: catalog.configPersona,
      catalogDefault: catalog.defaultPersona,
      activeEngine: catalog.activeEngine,
      voices: catalog.voices
    });
    return {
      settings,
      editor,
      startPath,
      workspaceRoot,
      catalog,
      bible,
      voiceInfo
    };
  }

  function updateStatusBar() {
    const { settings, editor, catalog, bible, voiceInfo } = resolveCurrentState();
    const selectionText = extractSelectedText(editor);
    const hasSelection = Boolean(selectionText.trim());
    const engineSummary = formatEngineSummary(settings.engineSetting, catalog);

    if (activePlayback) {
      playItem.text = `$(debug-stop) Stop (${activePlayback.voice})`;
      playItem.command = 'speak.stop';
      playItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      playItem.tooltip = `Speaking "${activePlayback.preview}" with ${activePlayback.voice} — click to stop`;
    } else {
      playItem.text = '$(play) Speak';
      playItem.command = 'speak.playOrMenu';
      playItem.backgroundColor = undefined;
      playItem.tooltip = hasSelection
        ? `Play selected text (${countWords(selectionText)} words) with ${voiceInfo.voice}`
        : 'Select text and click to speak, or click now to open Speak settings & clipboard playback';
    }

    const displayVoice = voiceInfo.supportedOnEngine
      ? voiceInfo.voice
      : (voiceInfo.effectivePlaybackVoice || catalog.defaultPersona);
    const prefix = voiceInfo.glyph ? `${voiceInfo.glyph} ` : '$(unmute) ';
    let suffix = '';
    if (voiceInfo.isOverride) {
      suffix = ' (override)';
    } else if (voiceInfo.bibleIgnored) {
      suffix = ' (default)';
    }
    voiceItem.text = `${prefix}${displayVoice}${suffix}`;
    voiceItem.command = 'speak.openMenu';
    voiceItem.backgroundColor = undefined;

    const bibleLine = bible.speakVoice
      ? `.project-bible.json voice: ${bible.speakVoice} (${bible.voiceBiblePath})`
      : (bible.nearestBiblePath
        ? `.project-bible.json: speak_voice not set (${bible.nearestBiblePath})`
        : '.project-bible.json: none in current path');

    const tipLines = [
      `Active voice: ${voiceInfo.voice} (${voiceInfo.sourceLabel})`,
      bibleLine,
      `Engine: ${engineSummary}`,
      `Markdown cleaning: ${settings.cleanMarkdown ? 'On' : 'Off'} · Raw mode: ${settings.rawMode ? 'On' : 'Off'}`,
      'Click to change voice override, save .project-bible.json voice, or adjust settings'
    ];
    if (!voiceInfo.supportedOnEngine && voiceInfo.availableEngines.length > 0) {
      tipLines.splice(
        1,
        0,
        `Note: ${voiceInfo.voice} requires engine ${voiceInfo.availableEngines.join(' or ')}`
      );
    }
    voiceItem.tooltip = tipLines.join('\n');

    playItem.show();
    voiceItem.show();
  }

  function setPlayingContext(isPlaying) {
    vscode.commands.executeCommand('setContext', 'speak.isPlaying', Boolean(isPlaying));
  }

  function stopPlayback() {
    if (!activePlayback) return false;
    const current = activePlayback;
    activePlayback = null;
    current.stoppedByUser = true;
    killPlaybackProcess(current.process);
    setPlayingContext(false);
    updateStatusBar();
    return true;
  }

  async function speakText(rawText, options = {}) {
    const state = resolveCurrentState();
    const { settings, catalog, voiceInfo } = state;

    if (!catalog.speakBin) {
      vscode.window.showErrorMessage(
        'Speak executable not found. Set speak.binaryPath or install speak in ~/.local/bin/speak.'
      );
      return;
    }

    const chosenVoice = options.voice ||
      (voiceInfo.supportedOnEngine
        ? voiceInfo.voice
        : (voiceInfo.effectivePlaybackVoice || catalog.defaultPersona));

    const cleaned = options.skipCleaning
      ? (rawText || '').trim()
      : cleanSelectionForSpeech(rawText, { cleanMarkdown: settings.cleanMarkdown });

    if (!cleaned) {
      vscode.window.showInformationMessage('Nothing speakable in the current selection.');
      return;
    }

    stopPlayback();

    const invocation = buildSpeakInvocation({
      speakBin: catalog.speakBin,
      voice: chosenVoice,
      engineSetting: settings.engineSetting,
      configEngine: catalog.configEngine,
      rawMode: settings.rawMode
    });

    const child = spawn(invocation.command, invocation.args, {
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'ignore', 'pipe'],
      env: buildSpeakEnv(process.env)
    });

    let stderrBuf = '';
    const preview = cleaned.replace(/\s+/g, ' ').slice(0, 48);
    const playbackRecord = {
      process: child,
      voice: chosenVoice,
      preview,
      stoppedByUser: false
    };
    activePlayback = playbackRecord;
    setPlayingContext(true);
    updateStatusBar();

    child.stderr.on('data', (chunk) => {
      if (stderrBuf.length < 4096) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (activePlayback === playbackRecord) {
        activePlayback = null;
        setPlayingContext(false);
        updateStatusBar();
      }
      vscode.window.showErrorMessage(`Speak failed to start: ${err.message}`);
    });

    child.on('close', (code) => {
      const wasActive = activePlayback === playbackRecord;
      if (wasActive) {
        activePlayback = null;
        setPlayingContext(false);
        updateStatusBar();
      }
      if (!playbackRecord.stoppedByUser && code && code !== 0) {
        const cleanErr = stderrBuf.replace(/\x1b\[[0-9;]*[A-Za-z]|\r/g, '').trim();
        vscode.window.showErrorMessage(
          cleanErr ? `Speak exited (${code}): ${cleanErr}` : `Speak exited with code ${code}.`
        );
      }
    });

    child.stdin.on('error', () => {
      // ignore EPIPE if stopped immediately
    });
    child.stdin.end(cleaned, 'utf8');
  }

  async function playSelection() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage('Open a file and select text to play with Speak.');
      return;
    }
    const raw = extractSelectedText(editor);
    if (!raw.trim()) {
      vscode.window.showInformationMessage('Select text in the editor first, or use Speak: Play Clipboard.');
      return;
    }
    await speakText(raw);
  }

  async function playClipboard() {
    const clip = await vscode.env.clipboard.readText();
    if (!clip || !clip.trim()) {
      vscode.window.showInformationMessage('Clipboard is empty.');
      return;
    }
    await speakText(clip);
  }

  async function testActiveVoice() {
    const { bible, voiceInfo } = resolveCurrentState();
    const label = bible.projectName ? ` for ${bible.projectName}` : '';
    await speakText(`Speaking with ${voiceInfo.voice}${label}.`, { skipCleaning: true });
  }

  function buildVoiceQuickPickItems(catalog, currentVoiceId, bibleVoice) {
    const supported = [];
    const otherEngines = [];

    for (const v of catalog.voices) {
      const glyph = v.glyph ? `${v.glyph} ` : '';
      const badges = [];
      if (v.id === currentVoiceId) badges.push('active');
      if (bibleVoice && v.id === bibleVoice) badges.push('.project-bible.json');
      if (v.isDefault) badges.push('default');

      const item = {
        label: `${glyph}${v.id}`,
        description: [v.style, badges.length ? `(${badges.join(', ')})` : ''].filter(Boolean).join(' '),
        detail: v.supportedOnEngine
          ? v.intent
          : `${v.intent} — requires ${v.engines.join(' or ')}`,
        voiceId: v.id,
        supportedOnEngine: v.supportedOnEngine
      };
      if (v.supportedOnEngine) supported.push(item);
      else otherEngines.push(item);
    }

    const items = [];
    if (supported.length > 0) {
      items.push({
        label: `Supported on ${catalog.activeEngine}`,
        kind: vscode.QuickPickItemKind.Separator
      });
      items.push(...supported);
    }
    if (otherEngines.length > 0) {
      items.push({
        label: 'Other Engines',
        kind: vscode.QuickPickItemKind.Separator
      });
      items.push(...otherEngines);
    }
    return items;
  }

  async function chooseVoiceOverride(scope = 'ask') {
    const { catalog, bible, voiceInfo } = resolveCurrentState();
    if (!catalog.voices.length) {
      vscode.window.showWarningMessage('Could not load voices.yaml from speak installation.');
      return;
    }

    let targetScope = scope;
    if (targetScope === 'ask') {
      const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
      const scopePick = await vscode.window.showQuickPick(
        [
          {
            label: '$(window) Override for This Window Session',
            description: 'Temporary until window reload; leaves .project-bible.json and settings untouched',
            value: 'session'
          },
          ...(hasWorkspace
            ? [{
              label: '$(pin) Save Override in Workspace Settings',
              description: 'Persists speak.voicePolicy = "override" for this workspace',
              value: 'workspace'
            }]
            : []),
          {
            label: '$(globe) Save Override in User Settings',
            description: 'Persists speak.voicePolicy = "override" across windows',
            value: 'global'
          }
        ],
        {
          title: 'Speak: Choose Override Scope',
          placeHolder: 'How long should this voice override apply?'
        }
      );
      if (!scopePick) return;
      targetScope = scopePick.value;
    }

    const items = buildVoiceQuickPickItems(catalog, voiceInfo.voice, bible.speakVoice);
    const picked = await vscode.window.showQuickPick(items, {
      title: targetScope === 'session'
        ? 'Speak: Choose Window Voice Override'
        : 'Speak: Choose Saved Voice Override',
      placeHolder: `Current voice: ${voiceInfo.voice} (${voiceInfo.sourceLabel})`,
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (!picked || !picked.voiceId) return;

    if (targetScope === 'session') {
      sessionVoiceOverride = picked.voiceId;
    } else {
      sessionVoiceOverride = null;
      const cfg = vscode.workspace.getConfiguration('speak');
      const cfgTarget = targetScope === 'workspace'
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
      await cfg.update('voiceOverride', picked.voiceId, cfgTarget);
      await cfg.update('voicePolicy', 'override', cfgTarget);
    }
    updateStatusBar();
  }

  async function clearVoiceOverride() {
    sessionVoiceOverride = null;
    const cfg = vscode.workspace.getConfiguration('speak');
    const inspectedPolicy = cfg.inspect('voicePolicy');
    if (inspectedPolicy && inspectedPolicy.workspaceValue !== undefined) {
      await cfg.update('voicePolicy', undefined, vscode.ConfigurationTarget.Workspace);
    }
    if (inspectedPolicy && inspectedPolicy.globalValue !== undefined && inspectedPolicy.globalValue !== 'projectBible') {
      await cfg.update('voicePolicy', 'projectBible', vscode.ConfigurationTarget.Global);
    }
    const inspectedVoice = cfg.inspect('voiceOverride');
    if (inspectedVoice && inspectedVoice.workspaceValue !== undefined) {
      await cfg.update('voiceOverride', undefined, vscode.ConfigurationTarget.Workspace);
    }
    updateStatusBar();
  }

  async function saveProjectBibleVoice() {
    const { catalog, bible, workspaceRoot, voiceInfo } = resolveCurrentState();
    const targetPath = bible.voiceBiblePath || bible.nearestBiblePath || workspaceRoot;
    if (!targetPath) {
      vscode.window.showWarningMessage('Open a project folder first to save .project-bible.json.');
      return;
    }
    const displayBiblePath = path.basename(targetPath) === '.project-bible.json'
      ? targetPath
      : path.join(targetPath, '.project-bible.json');

    const items = [
      {
        label: '$(clear-all) Clear speak_voice in .project-bible.json',
        description: 'Set speak_voice to null so this project uses speak default',
        clearBibleVoice: true
      },
      ...buildVoiceQuickPickItems(catalog, voiceInfo.voice, bible.speakVoice)
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: `Save Project Voice (${displayBiblePath})`,
      placeHolder: bible.speakVoice
        ? `Current .project-bible.json voice: ${bible.speakVoice}`
        : 'No speak_voice currently set in .project-bible.json',
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (!picked) return;

    try {
      const nextVoice = picked.clearBibleVoice ? null : picked.voiceId;
      const saved = writeProjectBibleVoice(targetPath, nextVoice);
      sessionVoiceOverride = null;
      const cfg = vscode.workspace.getConfiguration('speak');
      if (cfg.get('voicePolicy') !== 'projectBible') {
        const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
        await cfg.update(
          'voicePolicy',
          'projectBible',
          hasWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global
        );
      }
      updateStatusBar();
      vscode.window.showInformationMessage(
        saved.speakVoice
          ? `Saved speak_voice "${saved.speakVoice}" to ${saved.biblePath}`
          : `Cleared speak_voice in ${saved.biblePath}`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Could not update .project-bible.json: ${err.message}`);
    }
  }

  async function chooseEngine() {
    const { settings, catalog } = resolveCurrentState();
    const configSummary = catalog.configEngine === 'kokoro' && catalog.kokoroUrl
      ? `kokoro (${catalog.kokoroUrl})`
      : (catalog.configEngine || 'kokoro');

    const options = [
      {
        label: 'Follow ~/.config/speak/config',
        description: `Currently ${configSummary}`,
        value: ''
      },
      {
        label: 'kokoro',
        description: catalog.kokoroUrl
          ? `Kokoro v1.0 via ${catalog.kokoroUrl} (automatic local fallback)`
          : 'Kokoro v1.0 TTS',
        value: 'kokoro'
      },
      {
        label: 'kokoro-local',
        description: 'Force local CPU Kokoro (--kokoro-local)',
        value: 'kokoro-local'
      },
      {
        label: 'phonon',
        description: 'Gradium Phonon 31M English (43 voices via unified TTS server)',
        value: 'phonon'
      },
      {
        label: 's2-pro',
        description: 'Fish Audio S2 Pro 4B 44.1 kHz (prosody tags & cloning)',
        value: 's2-pro'
      },
      {
        label: 'drama-3',
        description: 'Fish Audio Drama 3 35B MoE 44.1 kHz (16 character speakers)',
        value: 'drama-3'
      },
      {
        label: 'gemini',
        description: 'Gemini Cloud TTS',
        value: 'gemini'
      },
      {
        label: 'gcloud',
        description: 'Google Cloud Chirp 3 HD',
        value: 'gcloud'
      },
      {
        label: 'bark',
        description: 'Suno Bark (local)',
        value: 'bark'
      }
    ].map((opt) => ({
      ...opt,
      label: `${opt.value === settings.engineSetting ? '$(check) ' : ''}${opt.label}`
    }));

    const picked = await vscode.window.showQuickPick(options, {
      title: 'Speak: Select TTS Engine',
      placeHolder: 'Choose engine for this workspace or user settings'
    });
    if (!picked) return;

    const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
    const target = hasWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await vscode.workspace.getConfiguration('speak').update('engine', picked.value, target);
    updateStatusBar();
  }

  async function toggleFavoriteActiveVoice() {
    const { catalog, voiceInfo } = resolveCurrentState();
    const activeVoice = voiceInfo.supportedOnEngine
      ? voiceInfo.voice
      : (voiceInfo.effectivePlaybackVoice || catalog.defaultPersona);
    const res = toggleUserFavoriteVoice(catalog.activeEngine, activeVoice);
    updateStatusBar();
    vscode.window.showInformationMessage(
      res.favorite
        ? `★ Marked "${activeVoice}" (${catalog.activeEngine}) as a favorite voice.`
        : `☆ Removed "${activeVoice}" (${catalog.activeEngine}) from favorites.`
    );
  }

  async function toggleBooleanSetting(key) {
    const cfg = vscode.workspace.getConfiguration('speak');
    const current = cfg.get(key, true);
    const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
    const target = hasWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await cfg.update(key, !current, target);
    updateStatusBar();
  }

  async function toggleIgnoreBible() {
    const cfg = vscode.workspace.getConfiguration('speak');
    const current = cfg.get('voicePolicy', 'projectBible');
    const next = current === 'defaultOnly' ? 'projectBible' : 'defaultOnly';
    sessionVoiceOverride = null;
    const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
    const target = hasWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await cfg.update('voicePolicy', next, target);
    updateStatusBar();
  }

  async function openMenu() {
    const { settings, editor, catalog, bible, voiceInfo, workspaceRoot } = resolveCurrentState();
    const selectionText = extractSelectedText(editor);
    const words = countWords(selectionText);
    const engineSummary = formatEngineSummary(settings.engineSetting, catalog);

    const items = [
      { label: 'Playback', kind: vscode.QuickPickItemKind.Separator }
    ];

    if (activePlayback) {
      items.push({
        label: `$(debug-stop) Stop Playback (${activePlayback.voice})`,
        description: activePlayback.preview,
        action: 'stop'
      });
    }
    if (words > 0) {
      items.push({
        label: '$(play) Play Selected Text',
        description: `${words} word${words === 1 ? '' : 's'} · ${voiceInfo.voice} (${voiceInfo.sourceLabel})`,
        action: 'playSelection'
      });
    }
    items.push(
      {
        label: '$(clippy) Play Clipboard',
        description: `Speak clipboard text with ${voiceInfo.voice}`,
        action: 'playClipboard'
      },
      {
        label: `$(unmute) Test Active Voice (${voiceInfo.effectivePlaybackVoice || voiceInfo.voice})`,
        description: voiceInfo.sourceLabel,
        action: 'testVoice'
      },
      {
        label: voiceInfo.isFavorite
          ? `$(star-full) Unstar Favorite Voice (${voiceInfo.effectivePlaybackVoice || voiceInfo.voice})`
          : `$(star-empty) Mark Voice as Favorite ★ (${voiceInfo.effectivePlaybackVoice || voiceInfo.voice})`,
        description: 'Saved in ~/.config/speak/user_voices.json and pinned to top of voice lists',
        action: 'toggleFavorite'
      },
      { label: 'Voice & .project-bible.json', kind: vscode.QuickPickItemKind.Separator }
    );

    if (voiceInfo.isOverride || voiceInfo.bibleIgnored) {
      items.push({
        label: '$(discard) Use .project-bible.json Voice',
        description: bible.speakVoice
          ? `Restore "${bible.speakVoice}" from .project-bible.json`
          : `Clear override (no speak_voice in .project-bible.json → ${catalog.defaultPersona})`,
        action: 'clearOverride'
      });
    }

    items.push(
      {
        label: '$(window) Override Voice for This Window…',
        description: sessionVoiceOverride
          ? `Currently overridden to "${sessionVoiceOverride}"`
          : 'Temporary override without changing .project-bible.json',
        action: 'overrideSession'
      },
      {
        label: '$(pin) Save Voice Override in Settings…',
        description: settings.voicePolicy === 'override' && settings.voiceOverride
          ? `Saved override: "${settings.voiceOverride}"`
          : 'Persist an override for this workspace or user settings',
        action: 'overrideSaved'
      }
    );

    if (bible.voiceBiblePath || bible.nearestBiblePath || workspaceRoot) {
      items.push({
        label: '$(book) Set Project Voice in .project-bible.json…',
        description: bible.speakVoice
          ? `Currently "${bible.speakVoice}"`
          : 'Currently unset (writes speak_voice to .project-bible.json)',
        action: 'saveBible'
      });
    }

    items.push(
      {
        label: settings.voicePolicy === 'defaultOnly'
          ? '$(check) Ignore .project-bible.json Voice: On'
          : '$(circle-slash) Ignore .project-bible.json Voice: Off',
        description: settings.voicePolicy === 'defaultOnly'
          ? 'Click to resume using .project-bible.json speak_voice'
          : 'Click to always use fallback/default voice instead of .project-bible.json',
        action: 'toggleIgnoreBible'
      },
      { label: 'Engine & Text Processing', kind: vscode.QuickPickItemKind.Separator },
      {
        label: `$(server-process) Engine: ${engineSummary}`,
        description: 'Switch between remote GPU Kokoro, local Kokoro, Gemini, Chirp 3 HD, or Bark',
        action: 'chooseEngine'
      },
      {
        label: `$(markdown) Clean Markdown & File Paths: ${settings.cleanMarkdown ? 'On' : 'Off'}`,
        description: 'Humanize links, code fences, and long file paths before speaking',
        action: 'toggleCleanMarkdown'
      },
      {
        label: `$(zap) Fast Raw Mode (-r): ${settings.rawMode ? 'On' : 'Off'}`,
        description: 'Skip LLM narration-tag pass for instant playback',
        action: 'toggleRawMode'
      },
      {
        label: '$(gear) Open VS Code Settings for Speak…',
        description: '@ext:halapenyoharry.speak-vscode',
        action: 'openSettings'
      }
    );

    const picked = await vscode.window.showQuickPick(items, {
      title: `Speak — ${voiceInfo.voice} (${voiceInfo.sourceLabel})`,
      placeHolder: bible.speakVoice
        ? `.project-bible.json voice: ${bible.speakVoice} · Engine: ${engineSummary}`
        : `No .project-bible.json speak_voice set · Engine: ${engineSummary}`
    });
    if (!picked || !picked.action) return;

    switch (picked.action) {
      case 'stop':
        stopPlayback();
        break;
      case 'playSelection':
        await playSelection();
        break;
      case 'playClipboard':
        await playClipboard();
        break;
      case 'testVoice':
        await testActiveVoice();
        break;
      case 'toggleFavorite':
        await toggleFavoriteActiveVoice();
        break;
      case 'clearOverride':
        await clearVoiceOverride();
        break;
      case 'overrideSession':
        await chooseVoiceOverride('session');
        break;
      case 'overrideSaved':
        await chooseVoiceOverride('ask');
        break;
      case 'saveBible':
        await saveProjectBibleVoice();
        break;
      case 'toggleIgnoreBible':
        await toggleIgnoreBible();
        break;
      case 'chooseEngine':
        await chooseEngine();
        break;
      case 'toggleCleanMarkdown':
        await toggleBooleanSetting('cleanMarkdown');
        break;
      case 'toggleRawMode':
        await toggleBooleanSetting('rawMode');
        break;
      case 'openSettings':
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:halapenyoharry.speak-vscode'
        );
        break;
      default:
        break;
    }
  }

  async function playOrMenu() {
    const editor = vscode.window.activeTextEditor;
    const raw = extractSelectedText(editor);
    if (raw.trim()) {
      await speakText(raw);
    } else {
      await openMenu();
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('speak.playSelection', playSelection),
    vscode.commands.registerCommand('speak.playOrMenu', playOrMenu),
    vscode.commands.registerCommand('speak.stop', () => { stopPlayback(); }),
    vscode.commands.registerCommand('speak.playClipboard', playClipboard),
    vscode.commands.registerCommand('speak.openMenu', openMenu),
    vscode.commands.registerCommand('speak.chooseVoiceOverride', () => chooseVoiceOverride('ask')),
    vscode.commands.registerCommand('speak.clearVoiceOverride', clearVoiceOverride),
    vscode.commands.registerCommand('speak.saveProjectBibleVoice', saveProjectBibleVoice),
    vscode.commands.registerCommand('speak.toggleFavoriteVoice', toggleFavoriteActiveVoice),
    vscode.commands.registerCommand('speak.testVoice', testActiveVoice),
    vscode.window.onDidChangeActiveTextEditor(() => updateStatusBar()),
    vscode.window.onDidChangeTextEditorSelection(() => updateStatusBar()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => updateStatusBar()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('speak')) {
        updateStatusBar();
      }
    })
  );

  const bibleWatcher = vscode.workspace.createFileSystemWatcher('**/.project-bible.json');
  bibleWatcher.onDidChange(() => updateStatusBar());
  bibleWatcher.onDidCreate(() => updateStatusBar());
  bibleWatcher.onDidDelete(() => updateStatusBar());
  context.subscriptions.push(bibleWatcher);

  setPlayingContext(false);
  updateStatusBar();
}

function deactivate() {
  if (activePlayback) {
    activePlayback.stoppedByUser = true;
    killPlaybackProcess(activePlayback.process);
    activePlayback = null;
  }
}

module.exports = {
  activate,
  deactivate
};
