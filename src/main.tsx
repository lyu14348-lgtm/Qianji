import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

const root = createRoot(document.getElementById("root")!);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
import.meta.hot?.dispose(() => root.unmount());

import "./settings.css";

import "./themes.css";

if (import.meta.env.MODE === "android") {
  document.documentElement.classList.add("android");
  void import("./android/mobile");
}
