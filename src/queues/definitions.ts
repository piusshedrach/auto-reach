import { Queue } from 'bullmq';
import { QUEUE_NAMES, type QueueName } from '../config/queues.js';
import { bullConnectionOptions } from './connection.js';

export type Queues = Record<QueueName, Queue>;

/**
 * Construct all six queues. The plan requires separate queue definitions so each
 * worker can be scaled, paused, and inspected independently.
 */
export function createQueues(): Queues {
  const connection = bullConnectionOptions();

  const queues = {} as Record<QueueName, Queue>;
  for (const name of QUEUE_NAMES) {
    queues[name] = new Queue(name, { connection });
  }
  return queues;
}

export async function closeQueues(queues: Queues): Promise<void> {
  await Promise.all(Object.values(queues).map((q) => q.close()));
}
