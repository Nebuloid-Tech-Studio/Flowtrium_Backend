import { purgeOldNotifications } from '../services/notification.service';
import { sendDeadlineReminders } from '../services/task-notifications.service';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

async function runOnce(): Promise<void> {
  try {
    const sent = await sendDeadlineReminders();
    if (sent > 0) console.log(`Deadline reminders sent: ${sent}`);
    await purgeOldNotifications();
  } catch (err) {
    console.error('Deadline reminder job failed:', err);
  }
}

/** Reminds assignees about tasks that are due or overdue. Checks hourly; each task reminds once a day. */
export function startReminderJob(): void {
  void runOnce();
  setInterval(runOnce, CHECK_INTERVAL_MS).unref();
}
