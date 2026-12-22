// Cross-platform `npm run demo`: seeded data + in-process triage, no Inngest server needed.
process.env.SEED_DEMO = process.env.SEED_DEMO || '1';
process.env.TRIAGE_MODE = process.env.TRIAGE_MODE || 'inline';
require('child_process').fork(require('path').join(__dirname, 'server.js'), { stdio: 'inherit' });
