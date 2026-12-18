// API requests go through the frontend's own origin so the auth cookie stays first-party.
// Production: rewritten to the backend by vercel.json. Development: proxied by vite.config.js.
export const BASE_URL = "/api";
