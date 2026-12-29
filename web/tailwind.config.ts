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
        paper: "#F6F3EC",
        "paper-bright": "#FAF8F4",
        ink: "#151412",
        graphite: "#5C5852",
        cobalt: "#1D4ED8",
        "cobalt-dark": "#1E40AF",
        forest: "#15803D",
        ochre: "#B45309",
        vermilion: "#B91C1C",
      },
      fontFamily: {
        serif: ["var(--font-newsreader)", "Georgia", "serif"],
        sans: ["var(--font-plus-jakarta)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "ui-monospace", "monospace"],
      },
      borderRadius: {
        none: "0px",
        sm: "0px",
        DEFAULT: "0px",
        md: "0px",
        lg: "0px",
        full: "9999px",
      },
    },
  },
  plugins: [],
};

export default config;
