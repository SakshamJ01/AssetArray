import React from "react";
import { createRoot } from "react-dom/client";
import "./styles/desk.css";
import { App } from "./app/App";

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Non-fatal if SW registration is blocked by browser privacy mode
    });
  });
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
