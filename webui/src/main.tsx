import "dockview-react/dist/styles/dockview.css";
import "exoskeleton/shell.css";
import "./speak-shell.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SpeakProvider } from "./store";
import App from "./App";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root mount element");

createRoot(rootEl).render(
  <StrictMode>
    <SpeakProvider>
      <App />
    </SpeakProvider>
  </StrictMode>,
);
