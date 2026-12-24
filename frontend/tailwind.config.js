/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        sg: {
          bg: "#090e17",
          surface: "#0f172a",
          card: "#111b2d",
          input: "#0b1220",
          border: "rgba(148, 163, 184, 0.16)",
          emerald: "#10b981",
          sky: "#38bdf8",
          amber: "#f59e0b",
          rose: "#f43f5e",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
        mono: ["JetBrains Mono", "Cascadia Code", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
