import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { ToastHost } from "./components";
import "./styles/tokens.css";
import "./styles/app.css";

const host = document.getElementById("root");
if (!host) throw new Error("Missing #root");

createRoot(host).render(
    <StrictMode>
        <ToastHost>
            <App />
        </ToastHost>
    </StrictMode>,
);
