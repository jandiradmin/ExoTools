import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { applySettings, loadSettings } from "./lib/settings";

applySettings(loadSettings());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Screenshot build (scripts/shots.py): invented data, tools open by themselves.
if (import.meta.env.VITE_SHOTS) import("./shots/driver");
