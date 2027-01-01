module.exports = {
  content: ["content/**/*.md", "templates/**/*.html"],
  theme: {
    extend: {
      colors: {
        accent: "tomato",
      },
      screens: {
        short: { raw: "(max-height: 32rem)" },
      },
    },
  },
  plugins: [require("@tailwindcss/typography")],
};
