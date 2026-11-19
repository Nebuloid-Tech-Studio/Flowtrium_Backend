/**
 * Suggests Flowtrium ↔ WorkZen employee links from email addresses. Pure: no database access.
 *
 * Only verified emails can produce an automatic suggestion. Anything missing, unverified, shared or
 * ambiguous is marked NEEDS_REVIEW (or UNMATCHED when no WorkZen employee has that address), so an
 * administrator decides. Nothing here merges accounts, changes emails, roles or permissions.
 */

export interface FlowtriumPerson {
  userId: number;
  email: string | null;
  /** Flowtrium does not store email verification yet, so callers must pass false until it does. */
  emailVerified: boolean;
}

export interface WorkzenPerson {
  workzenEmployeeId: string;
  email: string | null;
  emailVerified: boolean;
}

export type SuggestedStatus = 'SUGGESTED' | 'NEEDS_REVIEW' | 'UNMATCHED';

export interface SuggestedMatch {
  userId: number;
  workzenEmployeeId: string | null;
  status: SuggestedStatus;
  method: 'VERIFIED_EMAIL' | null;
}

function normalise(email: string | null): string | null {
  const value = email?.trim().toLowerCase() ?? '';
  return value.length > 0 ? value : null;
}

export function suggestMatches(people: FlowtriumPerson[], workzen: WorkzenPerson[]): SuggestedMatch[] {
  // Count Flowtrium people per email. Two Flowtrium accounts with one address are ambiguous.
  const flowtriumCount = new Map<string, number>();
  for (const person of people) {
    const email = normalise(person.email);
    if (email && person.emailVerified) flowtriumCount.set(email, (flowtriumCount.get(email) ?? 0) + 1);
  }

  const verifiedWorkzenByEmail = new Map<string, WorkzenPerson[]>();
  const unverifiedWorkzenEmails = new Set<string>();
  for (const employee of workzen) {
    const email = normalise(employee.email);
    if (!email) continue;
    if (!employee.emailVerified) {
      unverifiedWorkzenEmails.add(email);
      continue;
    }
    const list = verifiedWorkzenByEmail.get(email) ?? [];
    list.push(employee);
    verifiedWorkzenByEmail.set(email, list);
  }

  return people.map<SuggestedMatch>((person) => {
    const email = normalise(person.email);
    const needsReview = (): SuggestedMatch => ({
      userId: person.userId,
      workzenEmployeeId: null,
      status: 'NEEDS_REVIEW',
      method: null,
    });

    if (!email || !person.emailVerified) return needsReview();
    if (unverifiedWorkzenEmails.has(email) && !verifiedWorkzenByEmail.has(email)) return needsReview();
    if ((flowtriumCount.get(email) ?? 0) > 1) return needsReview();

    const candidates = verifiedWorkzenByEmail.get(email) ?? [];
    if (candidates.length === 0) {
      return { userId: person.userId, workzenEmployeeId: null, status: 'UNMATCHED', method: null };
    }
    if (candidates.length > 1) return needsReview();

    return {
      userId: person.userId,
      workzenEmployeeId: candidates[0].workzenEmployeeId,
      status: 'SUGGESTED',
      method: 'VERIFIED_EMAIL',
    };
  });
}
