/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        emerald: {
          300: "#5ef5ea",
          400: "#22e6d8",
          500: "#06d6c7",
          600: "#05b5a8",
        },
        sky: {
          300: "#7ec4ff",
          400: "#4db0ff",
          500: "#2997ff",
          600: "#167ce0",
        },
        sg: {
          bg: "#070d17",
          sidebar: "#0a1322",
          surface: "#0e192b",
          card: "#111f35",
          elevated: "#152540",
          input: "#08101d",
          border: "rgba(148, 184, 224, 0.14)",
          cyan: "#06d6c7",
          electric: "#2997ff",
          emerald: "#06d6c7",
          sky: "#2997ff",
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
