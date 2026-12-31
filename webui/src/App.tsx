import {
  ExoskeletonShell,
  type LayoutPreset,
  type ShellPanelDefinition,
} from "exoskeleton/shell";
import { SynthesizePanel } from "./panels/SynthesizePanel";
import { PlayerPanel } from "./panels/PlayerPanel";
import { QueuePanel } from "./panels/QueuePanel";
import { ConsolePanel } from "./panels/ConsolePanel";

const SPEAK_PANELS: ShellPanelDefinition[] = [
  {
    id: "synthesize",
    component: SynthesizePanel,
    title: "synthesize",
    description: "Select engine and persona, enter text, and synthesize speech into the queue or Mac speaker.",
    accent: "#00f5d4",
    glyph: "◈",
    params: { target: "browser", raw: true, clipboard: false, controlsVisible: false },
    panes: [
      {
        id: "synth-options",
        kind: "pane",
        icon: "⚙",
        label: "Options",
        body: {
          layout: "stack",
          cells: [
            {
              type: "segmented",
              param: "target",
              label: "Target",
              options: [
                { value: "browser", label: "Queue Player" },
                { value: "host", label: "Mac Speaker" },
              ],
            },
            {
              type: "toggle",
              param: "raw",
              label: "Raw (-r)",
            },
            {
              type: "toggle",
              param: "clipboard",
              label: "Clipboard (-c)",
            },
          ],
        },
      },
    ],
  },
  {
    id: "player",
    component: PlayerPanel,
    title: "player",
    description: "Transport controls and live word-by-word syllable-timed closed-caption teleprompter.",
    accent: "#38d9a9",
    glyph: "▶",
    params: { view: "scroll", emphasis: "bold", controlsVisible: false },
    panes: [
      {
        id: "player-display",
        kind: "pane",
        icon: "☷",
        label: "Captions",
        body: {
          layout: "stack",
          cells: [
            {
              type: "segmented",
              param: "view",
              label: "View",
              options: [
                { value: "scroll", label: "Scroll" },
                { value: "window", label: "3-Line" },
              ],
            },
            {
              type: "segmented",
              param: "emphasis",
              label: "Emphasis",
              options: [
                { value: "bold", label: "Bold" },
                { value: "underline", label: "Line" },
                { value: "both", label: "Both" },
                { value: "inverse", label: "Inverse" },
              ],
            },
          ],
        },
      },
    ],
  },
  {
    id: "queue",
    component: QueuePanel,
    title: "queue",
    description: "Persistent CLI playback queue with unplayed/played filters and remembered playback positions.",
    accent: "#4dabf7",
    glyph: "☰",
    params: { filter: "all", controlsVisible: false },
    panes: [
      {
        id: "queue-filter",
        kind: "pane",
        icon: "⫧",
        label: "Filter",
        body: {
          layout: "stack",
          cells: [
            {
              type: "segmented",
              param: "filter",
              label: "Show",
              options: [
                { value: "all", label: "All" },
                { value: "unplayed", label: "Unplayed" },
                { value: "played", label: "Played" },
              ],
            },
          ],
        },
      },
    ],
  },
  {
    id: "console",
    component: ConsolePanel,
    title: "console",
    description: "Real-time speak CLI stdout/stderr stream and quick subcommand runner.",
    accent: "#b197fc",
    glyph: ">",
    params: { controlsVisible: false },
  },
];

const SPEAK_PRESETS: LayoutPreset[] = [
  {
    id: "blank",
    name: "Blank Canvas",
    description: "An empty grid ready for any panels you summon.",
    panelIds: [],
  },
  {
    id: "studio",
    name: "Speak Studio",
    description: "Three-column Synthesize, Player, and Queue workspace with live CLI Console docked below.",
    panelIds: ["synthesize", "player", "queue", "console"],
    layouts: {
      desktop: [
        { id: "synthesize", direction: "right" },
        { id: "player", reference: "synthesize", direction: "right" },
        { id: "queue", reference: "player", direction: "right" },
        { id: "console", reference: "player", direction: "below", size: 190 },
      ],
      phone: "tabs",
    },
  },
  {
    id: "reader",
    name: "Teleprompter Focus",
    description: "Wide live teleprompter Player beside tabbed Queue and Synthesize panes.",
    panelIds: ["player", "queue", "synthesize", "console"],
    layouts: {
      desktop: [
        { id: "player", direction: "right" },
        { id: "queue", reference: "player", direction: "right" },
        { id: "synthesize", reference: "queue", direction: "within" },
        { id: "console", reference: "queue", direction: "within" },
      ],
      phone: "tabs",
    },
  },
];

export default function App() {
  return (
    <ExoskeletonShell
      appInfo={{
        name: "speak",
        version: "1.2.0",
        repoUrl: "https://github.com/halapenyoharry/speak",
        menuTabTitle: "speak",
      }}
      storageKey="speak_webui_state_v8"
      documentTab={null}
      statusBarComponent={null}
      panels={SPEAK_PANELS}
      presets={SPEAK_PRESETS}
      defaultPresetId="blank"
      webDefaultPresetId="studio"
    />
  );
}
