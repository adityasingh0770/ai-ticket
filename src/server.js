require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const { serve } = require('inngest/express');

const { inngest } = require('./inngest/client');
const { triageAndAssign } = require('./inngest/functions/triageTicket');
const { notifyOnTriage } = require('./inngest/functions/notifyOnTriage');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const ticketRoutes = require('./routes/tickets');
const { seedDemo } = require('./utils/seed');

function assertEnv() {
  if (!process.env.JWT_SECRET) {
    console.warn('[warn] JWT_SECRET is not set — using an insecure default for local dev only.');
    process.env.JWT_SECRET = 'dev-only-insecure-secret-change-me';
  }
  if (!process.env.GEMINI_API_KEY) {
    console.warn('[warn] GEMINI_API_KEY not set — AI triage will use the heuristic fallback classifier.');
  }
}
assertEnv();

const app = express();
app.use(cors());
app.use(express.json());
app.use(morgan('dev'));

app.get('/health', (req, res) => res.json({ ok: true, service: 'ai-ticket-system' }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/tickets', ticketRoutes);

// Inngest serves its own endpoint that the Inngest Dev Server / Cloud calls
// to discover and invoke functions. Run `npx inngest-cli dev` alongside
// `npm run dev` locally to see the pipeline execute step-by-step.
app.use('/api/inngest', serve({ client: inngest, functions: [triageAndAssign, notifyOnTriage] }));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const start = async () => {
    if (process.env.SEED_DEMO === '1' || process.env.SEED_DEMO === 'true') await seedDemo();
    app.listen(PORT, () => {
      console.log(`AI Ticket System listening on http://localhost:${PORT}`);
      console.log(`Inngest endpoint:            http://localhost:${PORT}/api/inngest`);
      console.log(`Triage mode:                 ${process.env.TRIAGE_MODE === 'inline' ? 'inline' : 'inngest (inline fallback)'}`);
    });
  };
  start();
}

module.exports = app;
