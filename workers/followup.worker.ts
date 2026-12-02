import { startServiceWorker } from './environment.js';

/** Timed follow-ups, including the post-deployment preview nudge. */
startServiceWorker('followup');
