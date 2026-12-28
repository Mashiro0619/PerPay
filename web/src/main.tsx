import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./api/client";
import { App } from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <QueryClientProvider client={queryClient}>
        <span id="admin-rem" className="pointer-events-none invisible fixed top-0 left-0 size-[1rem]" aria-hidden="true" />
        <App />
      </QueryClientProvider>
    </CSPProvider>
  </StrictMode>,
);
