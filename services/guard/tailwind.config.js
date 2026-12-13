/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Urbanist", "Inter", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "monospace"],
        serif: ["Source Serif 4", "Georgia", "serif"],
      },
      colors: {
        // ISUFST blue — the same palette as the admin console and the kiosk.
        primary: {
          50: "#eef4ff",
          100: "#dce7fb",
          200: "#c2d6f7",
          300: "#94b4ef",
          400: "#5d8ee3",
          500: "#2f6fd4",
          600: "#1a56c4",
          700: "#14459f",
          800: "#123a82",
          900: "#122f66",
          950: "#0b2a5b",
        },
        surface: {
          50: "#f8fafc",
          100: "#f1f5f9",
          200: "#e2e8f0",
          300: "#cbd5e1",
          400: "#94a3b8",
          500: "#64748b",
          600: "#475569",
          700: "#334155",
          800: "#1e293b",
          900: "#0f172a",
          950: "#020617",
        },
        success: {
          50: "#f0fdf4",
          100: "#dcfce7",
          200: "#bbf7d0",
          300: "#86efac",
          400: "#4ade80",
          500: "#22c55e",
          600: "#16a34a",
          700: "#15803d",
        },
      },
    },
  },
  plugins: [],
};
