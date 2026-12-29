/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          950: "#09090a",
          900: "#111113",
          850: "#171719",
          800: "#1e1e21",
          700: "#2b2b2f",
          600: "#38383c",
        },
        slate: {
          50: "#fafafa",
          100: "#f5f5f7",
          200: "#e7e7ea",
          300: "#ceced3",
          400: "#b5b5bd",
          500: "#99999f",
          600: "#8b8b94",
          700: "#49494f",
          800: "#303033",
          900: "#1c1c1e",
          950: "#09090a",
        },
        // Tonal values for older utility-based forms. Keep white text legible
        // on the mid-range solid button fills.
        indigo: {
          100: "#fafafa",
          200: "#f3f3f4",
          300: "#eaeaec",
          400: "#d1d1d6",
          500: "#616167",
          600: "#48484f",
          700: "#3b3b42",
          800: "#2e2e33",
          900: "#26262a",
          950: "#17171a",
        },
        accent: { 400: "#f5f5f6", 500: "#ededee", 600: "#57575f" },
        rose: { 300: "#ffada7", 400: "#ff847b", 500: "#ff6e65", 600: "#cb362e", 700: "#ac2e28" },
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          '"Inter"',
          '"PingFang SC"',
          '"Microsoft YaHei"',
          '"Noto Sans CJK SC"',
          "sans-serif",
        ],
        mono: ['"SFMono-Regular"', "ui-monospace", "Menlo", "Consolas", "monospace"],
      },
      fontSize: {
        xs: ["12px", "17px"],
        sm: ["13px", "19px"],
        base: ["15px", "21px"],
        lg: ["18px", "24px"],
      },
    },
  },
  plugins: [],
};
