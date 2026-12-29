/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          950: "#101012",
          900: "#1e1e21",
          850: "#242426",
          800: "#29292d",
          700: "#353539",
          600: "#45454a",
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
          950: "#101012",
        },
        // Shared tint scale for controls still expressed as utility classes.
        indigo: {
          100: "#d8edff",
          200: "#afd9ff",
          300: "#87c5ff",
          400: "#60b2ff",
          500: "#0874e6",
          600: "#0068d8",
          700: "#0058b7",
          800: "#074781",
          900: "#09345d",
          950: "#07233e",
        },
        accent: { 400: "#60b2ff", 500: "#0a84ff", 600: "#0068d8" },
        rose: { 300: "#ffada7", 400: "#ff847b", 500: "#ff6e65", 600: "#cb362e", 700: "#ac2e28" },
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "system-ui",
          '"PingFang SC"',
          '"Microsoft YaHei"',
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
