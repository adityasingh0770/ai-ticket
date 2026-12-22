const { inngest } = require('../client');
const { logTriaged } = require('../../services/triagePipeline');

/**
 * Demonstrates decoupled fan-out: this function has nothing to do with AI or
 * assignment logic, it just reacts to "ticket/triaged" independently (e.g. to
 * notify a moderator, ping Slack, start an SLA timer). Add as many
 * subscribers as you like without touching the triage pipeline itself.
 */
const notifyOnTriage = inngest.createFunction(
  { id: 'notify-on-ticket-triaged', retries: 2 },
  { event: 'ticket/triaged' },
  async ({ event, step }) => {
    await step.run('log-notification', async () => {
      const { ticketId, priority, assignment } = event.data;
      logTriaged({ ticketId, triage: { priority }, assignment });
    });
    return { notified: true };
  }
);

module.exports = { notifyOnTriage };
