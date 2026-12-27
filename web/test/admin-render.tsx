import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { queryClient } from "../src/api/client";

export function renderInRouter(
  ui: ReactElement,
  { client = queryClient, initialEntries }: { client?: QueryClient; initialEntries?: string[] } = {},
) {
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });
}
