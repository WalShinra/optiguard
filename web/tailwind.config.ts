import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/app/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
    "./src/lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        canvas: "#FFFFFF",
        surface: "#F8FAFC",
        gridline: "#F1F5F9",
        rule: "#CBD5E1",
        "rule-heavy": "#0F1115",
        ink: "#0F1115",
        slate: "#475569",
        accent: "#0052CC",
        "accent-dark": "#003E99",
        pass: "#15803D",
        warn: "#B45309",
        fail: "#B91C1C",
      },
      fontFamily: {
        serif: ["var(--font-newsreader)", "Georgia", "serif"],
        sans: ["var(--font-ibm-plex-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "ui-monospace", "monospace"],
      },
      borderRadius: {
        none: "0px",
        sm: "2px",
        DEFAULT: "2px",
        md: "2px",
        lg: "2px",
        full: "9999px",
      },
    },
  },
  plugins: [],
};

export default config;
