import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import PetModeApp from "./pet/PetModeApp";
import "./style.css";
import "./design.css";
import "./workspace/workspace.css";

const mode =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("mode") : null;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {mode === "pet" || mode === "obs" ? <PetModeApp mode={mode} /> : <App />}
  </React.StrictMode>,
);
