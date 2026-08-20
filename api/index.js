// Vercel serverless entry point. The whole Express app (API + static SPA
// from client/dist) runs as a single function; vercel.json routes all
// traffic here. On Vercel, index.js skips app.listen and just exports.
module.exports = require('../server/src/index');