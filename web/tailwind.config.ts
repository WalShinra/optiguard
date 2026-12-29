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
        canvas: "#EFEEEA",
        panel: "#F8F7F4",
        chart: "#FFFFFF",
        rule: "#CFCDC6",
        "rule-strong": "#A9A69D",
        ink: "#18191B",
        muted: "#5C5F66",
        signal: "#E05A1E",
        "signal-dark": "#C24912",
        pass: "#166534",
        warn: "#B45309",
        fail: "#B91C1C",
      },
      fontFamily: {
        sans: ["var(--font-ibm-plex-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "ui-monospace", "monospace"],
      },
      borderRadius: {
        none: "0px",
        sm: "2px",
        DEFAULT: "2px",
        md: "3px",
        lg: "4px",
        full: "9999px",
      },
    },
  },
  plugins: [],
};

export default config;
