import "./index.css";
import "./styles/controls.css";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ProjectSession } from "./components/ProjectSession";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ProjectSession>
      <App />
    </ProjectSession>
  </React.StrictMode>,
);
