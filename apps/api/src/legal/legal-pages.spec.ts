import { CONTACT_EMAIL } from './contact';
import { deleteAccountPage, joinPage, privacyPage, termsPage } from './legal-pages';

describe('the pages the Play Store links to', () => {
  it('show only the current support mailbox on every legal page', () => {
    expect(CONTACT_EMAIL).toBe('support@feelmii.com');
    for (const page of [privacyPage(), deleteAccountPage(), termsPage()]) {
      const addresses = page.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi);
      expect(new Set(addresses)).toEqual(new Set([CONTACT_EMAIL]));
    }
  });

  it('promise the same dates as the app', () => {
    for (const page of [privacyPage(), deleteAccountPage()]) {
      expect(page).toContain('24 hours');
      expect(page).toContain('7 days');
      expect(page).toContain('Delete account');
      expect(page).not.toMatch(/\*\*|\n- |## |\[[a-z ]+\]/i);
    }
  });
});

describe('the privacy policy', () => {
  // SIGN_IN_PLACES, PRODUCT_METRICS and the pages of the team wait for these words.
  it.each([
    'Where you use the app from',
    'your IP address, the make and model of your phone',
    '90 days after you last used the app from that phone and network',
    'Feedback',
    'Messages from our team',
    'Notes of our team',
    'Counts about new pairs',
    'how many people had the app open in each hour',
    'Their pages do not show your chat, moods, drawings, age or city',
    'our notes about you',
  ])('says: %s', (words) => {
    expect(privacyPage()).toContain(words);
  });
});

describe('the page an invite link opens', () => {
  it('hands the secret behind the # to the app, and only that', () => {
    const page = joinPage();
    const script = page.match(/<script>([\s\S]*)<\/script>/)![1]!;
    const run = (hash: string) => {
      const link = { href: '' };
      const location = { hash, replace: jest.fn() };
      new Function('location', 'document', script)(location, { getElementById: () => link });
      return location.replace.mock.calls;
    };
    const token = 'a'.repeat(43);
    expect(run(`#t=${token}`)).toEqual([[`twohearts://pairing?t=${token}`]]);
    expect(run('#t="><script>')).toEqual([]);
    expect(run('')).toEqual([]);
  });
});
