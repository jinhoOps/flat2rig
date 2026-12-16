import React from "react";
import ReactDOM from "react-dom/client";
import Root from "./Root";
import PetStage from "./engine-live/PetStage";
import "./style.css";
import "./design.css";
import "./workspace/workspace.css";

const mode =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("mode") : null;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {mode === "pet" ? <PetStage /> : <Root />}
  </React.StrictMode>,
);
