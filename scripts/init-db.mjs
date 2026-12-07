// ClipFlow's SQLite schema is created automatically the first time the app
// touches the database (see lib/db.ts). This script exists so deployment
// pipelines have an explicit, idempotent entry point.
console.log(
  "ClipFlow creates data/clipflow.db with its full schema on first start.\n" +
    "Run `npm run dev` to initialise it locally.",
);
