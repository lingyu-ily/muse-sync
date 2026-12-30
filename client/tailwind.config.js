/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        eorzea: {
          bg: '#090D16',
          surface: '#111726',
          elevated: '#182135',
          border: '#27324A',
          gold: '#C9A85C',
          goldBright: '#E7CB82',
          goldDim: '#7F6937',
          aether: '#5DD9E8',
          ivory: '#EDE7D9',
          muted: '#9AA5BC',
        },
      },
      fontFamily: {
        display: ['"Cinzel"', '"Noto Serif TC"', 'serif'],
        sans: ['"Noto Sans TC"', 'system-ui', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
