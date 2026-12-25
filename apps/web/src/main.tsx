/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

import { setTheme } from "./Appearance";
try {
  setTheme(
    localStorage.getItem("notemora.theme") === "dark" ? "dark" : "light",
  );
} catch {
  setTheme("light");
}
if ("serviceWorker" in navigator && import.meta.env.PROD)
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
