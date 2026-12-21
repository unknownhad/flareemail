import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { initializeTheme, ThemeProvider } from "./theme";
import "./styles.css";
import "./mail-layout.css";
import "./themes.css";
import "./calendar/calendar.css";
import "./platform/workspace.css";
import "./platform/services.css";

initializeTheme();
createRoot(document.getElementById("root")!).render(<React.StrictMode><ThemeProvider><App /></ThemeProvider></React.StrictMode>);
