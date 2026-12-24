import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The development and preview servers share the origin the API allows by default.
const localServer = { host: "localhost", port: 5173, strictPort: true };

export default defineConfig({
  clearScreen: false,
  envDir: "../..",
  plugins: [react(), tailwindcss()],
  preview: localServer,
  server: localServer,
});
