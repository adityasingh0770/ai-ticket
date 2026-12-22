const { inngest } = require('../client');
const { runTriagePipeline } = require('../../services/triagePipeline');

/**
 * Event-driven triage pipeline.
 *
 * Triggered by "ticket/created" (emitted from the REST layer right after a
 * ticket is inserted, so the client gets an immediate 201 response without
 * waiting on the Gemini call). Each `step.run` inside runTriagePipeline is its
 * own retryable, independently-logged unit of work: if Gemini classification
 * fails, Inngest retries just that step.
 */
const triageAndAssign = inngest.createFunction(
  { id: 'triage-and-assign-ticket', retries: 3 },
  { event: 'ticket/created' },
  async ({ event, step }) => {
    const result = await runTriagePipeline(event.data.ticketId, step);

    // Emit a follow-up event other functions (notifications, SLA timers,
    // analytics) can subscribe to independently.
    await step.sendEvent('emit-triaged-event', {
      name: 'ticket/triaged',
      data: { ticketId: result.ticketId, priority: result.triage.priority, assignment: result.assignment },
    });

    return result;
  }
);

module.exports = { triageAndAssign };
