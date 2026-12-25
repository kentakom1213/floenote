import { Profiler, StrictMode } from "react";
import { isEditorPerformanceEnabled, recordEditorPerformance } from "@floe-note/domain";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import { PwaUpdatePrompt } from "./PwaUpdatePrompt.js";
import "./styles.css";
import "./global-search.css";

const previewPrNumber = import.meta.env.VITE_PREVIEW_PR_NUMBER;
if (previewPrNumber) {
  document.title = `Floe Note (#${previewPrNumber})`;
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    {isEditorPerformanceEnabled() ? (
      <Profiler
        id="App"
        onRender={(_id, _phase, actualDuration) =>
          recordEditorPerformance("react.App", actualDuration)
        }
      >
        <App />
      </Profiler>
    ) : (
      <App />
    )}
    <PwaUpdatePrompt />
  </StrictMode>,
);
