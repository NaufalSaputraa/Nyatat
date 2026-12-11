import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        quickCapture: "quick-capture.html",
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          if (id.includes("katex")) {
            return "vendor-katex";
          }
          if (id.includes("lowlight") || id.includes("highlight.js")) {
            return "vendor-lowlight";
          }
          if (id.includes("@dnd-kit")) {
            return "vendor-dnd";
          }
          if (id.includes("lucide-react")) {
            return "vendor-icons";
          }
          if (id.includes("prosemirror")) {
            return "vendor-prosemirror";
          }
          if (id.includes("@tiptap/markdown") || id.includes("marked")) {
            return "vendor-markdown";
          }
          if (id.includes("@tiptap")) {
            return "vendor-tiptap";
          }
          if (id.includes("react-dom") || id.includes("react/")) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
});
