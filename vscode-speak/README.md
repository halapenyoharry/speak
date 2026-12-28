# Speak for VS Code & Antigravity IDE (`speak-vscode`)

Play selected editor text aloud through `speak` directly from the right-click context menu, the status bar, or the Command Palette, automatically picking up each project's `speak_voice` from `.project-bible.json` with one-click overrides.

## Controls

### Editor Right-Click Context Menu
- **Speak: Play Selection** appears at the top of the right-click menu whenever text is selected.
- **Speak: Stop Playback** appears at the top of the right-click menu while audio is playing.
- **Speak: Voice & Playback Settings…** opens the voice, override, and engine options menu.

### Paired Status Bar Controls
VS Code and OpenVSX workbenches reserve right-click anywhere on the status bar for the built-in *Hide Status Bar Item* menu and do not forward right-click events to extensions. To keep playback and settings one click apart on the status bar, `speak-vscode` places two adjacent pills together on the right side of the status bar:

1. **`▶ Speak` / `■ Stop (<voice>)`**: Click to play the current editor selection immediately, or click while playing to stop playback cleanly. Clicking `▶ Speak` with no text selected opens the Speak options menu (including **Play Clipboard**).
2. **`<glyph> <voice>`**: Shows the active voice persona (and `(override)` when overridden). Click to open **Speak: Voice & Playback Settings…** to switch or clear voice overrides, save a project voice to `.project-bible.json`, audition the active voice, or switch engines and Markdown-cleaning options.

## Voice Resolution Order

1. **Window Override** (temporary in-memory override for the current window, set from the status bar menu)
2. **Saved Settings Override** (`speak.voicePolicy = "override"` with `speak.voiceOverride`)
3. **Nearest `.project-bible.json`** (`"speak_voice"`, walking upward from the active file or workspace root, unless `speak.voicePolicy = "defaultOnly"`)
4. **Fallback Voice Setting** (`speak.fallbackVoice`)
5. **`speak` CLI Configuration & Default** (`~/.config/speak/config` `persona`, then `voices.yaml` `default_persona`)

## Verification

```sh
npm run check
```
