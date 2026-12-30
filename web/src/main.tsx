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
        {/* Media queries use the browser's initial font. Container queries follow the page's rem. */}
        <span
          id="admin-rem"
          className="pointer-events-none invisible fixed top-0 left-0 h-[1rem] w-[1em] [font-size:initial]"
          aria-hidden="true"
        />
        <App />
      </QueryClientProvider>
    </CSPProvider>
  </StrictMode>,
);
