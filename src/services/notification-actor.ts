/** The name a notification gives the person who acted: someone of the same organization, or "Someone". */
import { User } from '../models/user.model';
import { personName } from './notification-messages';

export async function actorName(organizationId: string, actorId: number): Promise<string> {
  try {
    const user = await User.findOne({ where: { id: actorId, organizationId }, attributes: ['name'] });
    return personName(user?.name);
  } catch (err) {
    // A missing name must not stop the notification.
    console.error('Failed to read the name for a notification:', err);
    return personName(null);
  }
}
