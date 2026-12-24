/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          950: "#0b0d12",
          900: "#11141c",
          850: "#161a24",
          800: "#1d2230",
          700: "#272e40",
        },
        accent: {
          500: "#6366f1",
          400: "#818cf8",
        },
      },
    },
  },
  plugins: [],
};
