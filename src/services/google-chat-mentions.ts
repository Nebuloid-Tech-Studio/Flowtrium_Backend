export interface ChatMention {
  startIndex: number;
  length: number;
  memberName: string;
  displayName?: string;
}

/** Resolve explicit selections by position, never by a person's display name. */
export function mentionText(text: string, selections: unknown): string {
  if (!Array.isArray(selections)) throw new Error('Invalid mentions');
  let end = 0;
  let result = '';
  for (const mention of selections) {
    if (!mention || !Number.isInteger(mention.startIndex) || !Number.isInteger(mention.length)
      || mention.startIndex < end || mention.length < 1
      || mention.startIndex + mention.length > text.length
      || text[mention.startIndex] !== '@'
      || typeof mention.memberName !== 'string' || !/^users\/\d+$/.test(mention.memberName)) {
      throw new Error('Invalid mentions');
    }
    result += text.slice(end, mention.startIndex) + `<${mention.memberName}>`;
    end = mention.startIndex + mention.length;
  }
  return result + text.slice(end);
}

/** Raw/pasted Chat syntax must pass the same membership check as picker selections. */
export function mentionedMembers(text: string): string[] {
  return [...text.matchAll(/<users\/([^>]*)>/g)].map((match) => `users/${match[1]}`);
}
