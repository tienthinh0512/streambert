import React from "react";
import ReactDOM from "react-dom/client";
import "./i18n";
import App from "./App";
import "./styles/global.css";
import { storage } from "./utils/storage";

// 18+ is session-only: start locked on every app launch so the adult section
// never shows up on its own after a restart (unlock again to view it).
storage.set("adultMode", 0);

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
